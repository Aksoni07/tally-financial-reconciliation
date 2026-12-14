import dotenv from 'dotenv';
import { pool, disconnect } from '../db/connection';
import { extractVouchers } from '../extract/vouchers';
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
  console.log(`Range   : ${period.fromDate} to ${period.toDate} (${period.label})`);
  console.log();
  console.log(
    'NOTE: TallyPrime does not return the active company name in responses.\n' +
    'Ensure the correct company is currently open in TallyPrime.',
  );
  console.log();
  let exitCode = 0;
  try {
    process.stdout.write('  Extracting vouchers... ');
    const r = await extractVouchers({ companyName: company, period, pool });

    if (r.status === 'NO_DATA') {
      console.log(`NO DATA — Tally returned no vouchers (extraction #${r.extractionId})`);
      exitCode = 1;
    } else {
      console.log(`OK — ${r.total} vouchers, ${r.entryCount} ledger entries (extraction #${r.extractionId})`);
    }
    console.log(
      `    Posting to the books : ${r.posting}\n` +
      `    Not posting          : ${r.nonPosting} (orders, delivery/receipt notes, stock vouchers; stored, never to be summed)\n` +
      `    Unknown voucher type : ${r.unknownType}`,
    );
    if (r.unbalanced > 0) {
      console.log(`    WARNING: ${r.unbalanced} voucher(s) whose ledger entries do not sum to zero (flagged entries_balance = false).`);
    }
    console.log(`    Voucher dates        : ${r.observedFrom ?? '-'} to ${r.observedTo ?? '-'}`);
    console.log(`    In requested range   : ${r.inRange} of ${r.total}`);
    console.log(`    Period check         : ${r.periodCheck} — ${r.periodNote}`);
    if (r.periodCheck === 'WIDER_THAN_REQUESTED') {
      console.log('    All returned vouchers were stored; select with in_requested_range or voucher_date.');
    }
  } catch (err) {
    exitCode = 1;
    console.log(`FAILED — ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await disconnect();
  }
  process.exit(exitCode);
}

function printUsage(): void {
  console.log(`
Usage:
  npm run extract-vouchers -- --company <name> --from YYYY-MM-DD --to YYYY-MM-DD
  npm run extract-vouchers -- --company <name> --period this-month | last-month

Flags:
  --company <name>  Required. TallyPrime company name (must be open in Tally).
  --period          this-month | last-month
  --from / --to     Explicit YYYY-MM-DD dates (use together; alternative to --period).

`.trim());
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
