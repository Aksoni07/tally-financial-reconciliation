import dotenv from 'dotenv';
import { pool, disconnect } from '../db/connection';
import { reconcileReport, ReconcileInputError } from '../validate/reconcile';
import { parseArgs } from './extract';

dotenv.config();

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    printUsage();
    process.exit(1);
  }

  const { company, period } = parsed;
  console.log(`Company : ${company}`);
  console.log(`Range   : ${period.fromDate} to ${period.toDate}`);
  console.log();

  let exitCode = 0;
  try {
    const r = await reconcileReport(pool, company, period.fromDate, period.toDate);
    console.log(`  P&L snapshot #${r.snapshotId} vs voucher extraction #${r.voucherExtractionId}`);
    console.log(`  Posting vouchers dated in the range: ${r.vouchersUsed}`);
    if (r.voucherPeriodCheck === 'WIDER_THAN_REQUESTED') {
      console.log('  (the selected voucher extraction contains out-of-range records; only in-range vouchers were used)');
    }
    console.log(
      `  Ledgers: ${r.matched} match, ${r.matchedEmpty} blank on both sides, ${r.mismatched} differ`,
    );
    for (const l of r.ledgers.filter((x) => x.result === 'MISMATCH')) {
      console.log(
        `    [DIFFERS] ${l.parents.join(' / ')} › ${l.ledger}: Tally ${l.tallyAmount ?? 'blank'}, ` +
        `vouchers ${l.voucherSum} (${l.entryCount} entries)`,
      );
    }
    const shared = r.ledgers.filter((l) => l.parents.length > 1);
    if (shared.length > 0) {
      console.log(`  Note: ${shared.map((l) => `"${l.ledger}"`).join(', ')} appears under more than one group and was compared as one.`);
    }
    if (r.unknownTypeInRange > 0) {
      console.log(`  WARNING: ${r.unknownTypeInRange} voucher(s) in the range have an unknown type and were not summed.`);
    }
    if (r.unbalancedInRange > 0) {
      console.log(`  WARNING: ${r.unbalancedInRange} posting voucher(s) in the range do not balance (still summed).`);
    }
    for (const d of r.parentDifferences) {
      console.log(
        `  Tally's own total for "${d.parent}" is ${d.parentAmount}, but its child lines add up to ${d.childSum} ` +
        `(difference ${d.difference}). Reported, not corrected.`,
      );
    }
    if (r.parentDifferences.length > 0 && r.nonPostingInRange.length > 0) {
      console.log(
        '  Non-posting vouchers in the range (never summed here): ' +
        r.nonPostingInRange.map((n) => `${n.voucherType} ${n.count}`).join(', ') +
        '. Tally can fold stock-only vouchers (verified: Rejections In) into a parent total with no ledger line.',
      );
    }
    console.log(`  Result: ${r.status}`);
    console.log(`  ${r.note}`);
    console.log(
      '  (Never "verified": a voucher missing from both sides would go unnoticed, and parent totals ' +
      'and blank lines are not covered.)',
    );
    if (r.status !== 'CORROBORATED') exitCode = 1;
  } catch (err) {
    exitCode = 1;
    if (err instanceof ReconcileInputError) console.log(`  Cannot reconcile: ${err.message}`);
    else console.log(`  ERROR — ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await disconnect();
  }
  process.exit(exitCode);
}

function printUsage(): void {
  console.log(`
Usage:
  npm run reconcile -- --company <name> --from YYYY-MM-DD --to YYYY-MM-DD

Compares the ledger lines of a stored P&L (extracted with detail) with the sum of
the posting vouchers dated inside the range (from a stored voucher extraction).
Nothing is sent to Tally.
`.trim());
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
