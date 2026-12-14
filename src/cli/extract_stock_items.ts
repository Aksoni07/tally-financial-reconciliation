import dotenv from 'dotenv';
import { pool, disconnect } from '../db/connection';
import { extractStockItems } from '../extract/stock';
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
    process.stdout.write('  Extracting stock items (Opening/Closing Stock drill-down)... ');
    const r = await extractStockItems({
      companyName: company,
      balanceWindow: period,
      pool,
    });

    console.log(`${r.status} — ${r.itemCount} stock items (extraction #${r.extractionId})`);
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
  npm run extract-stock-items -- --company <name> --from YYYY-MM-DD --to YYYY-MM-DD
  npm run extract-stock-items -- --company <name> --period this-month | last-month

Flags:
  --company <name>  Required. TallyPrime company name (must be open in Tally).
  --period          this-month | last-month
  --from / --to     Explicit YYYY-MM-DD dates (use together; alternative to --period).

Fetches every Stock Item master record (flat, with GUID/MASTERID/ALTERID and its
stock-group name), plus each item's opening and closing quantity/value for the
given date window — used to drill into the P&L's "Opening Stock"/"Closing Stock"
lines. Stored as a new stock_extractions row; never overwrites a prior one.
`.trim());
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
