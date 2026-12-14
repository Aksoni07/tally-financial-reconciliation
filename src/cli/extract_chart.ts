import dotenv from 'dotenv';
import { pool, disconnect } from '../db/connection';
import { extractChartOfAccounts } from '../extract/chart';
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
  console.log(`Company       : ${company}`);
  console.log(`Balance window: ${period.fromDate} to ${period.toDate} (${period.label})`);
  console.log();
  console.log(
    'NOTE: TallyPrime does not return the active company name in responses.\n' +
    'Ensure the correct company is currently open in TallyPrime.',
  );
  console.log();
  let exitCode = 0;
  try {
    process.stdout.write('  Extracting chart of accounts (Group + Ledger)... ');
    const r = await extractChartOfAccounts({
      companyName: company,
      balanceWindow: period,
      pool,
    });

    console.log(
      `${r.status} — ${r.groupCount} groups, ${r.ledgerCount} ledgers (extraction #${r.extractionId})`,
    );
    if (r.issueCount > 0) {
      console.log(`    Integrity issues: ${r.issueCount} (stored, not fatal — see chart_integrity_issues)`);
      for (const [type, count] of Object.entries(r.issuesByType)) {
        console.log(`      ${type}: ${count}`);
      }
    } else {
      console.log('    No integrity issues recorded.');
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
  npm run extract-chart -- --company <name> --from YYYY-MM-DD --to YYYY-MM-DD
  npm run extract-chart -- --company <name> --period this-month | last-month

Flags:
  --company <name>  Required. TallyPrime company name (must be open in Tally).
  --period          this-month | last-month
  --from / --to     Explicit YYYY-MM-DD dates (use together; alternative to --period).

Fetches every Group and Ledger master record (flat, with GUID/MASTERID/ALTERID
and resolved parent links), plus each ledger's opening/closing balance for the
given date window. Stored as a new chart_extractions row; never overwrites a
prior one.
`.trim());
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
