/**
 * CLI entry point for report extraction.
 *
 * Usage:
 *   npm run extract -- --company "My Company" --period this-month
 *   npm run extract -- --company "My Company" --period last-month
 *   npm run extract -- --company "My Company" --from 2024-04-01 --to 2025-03-31
 *   npm run extract -- --company "My Company" --period this-month --report pl
 *   npm run extract -- --company "My Company" --period this-month --report bs
 *
 * Flags:
 *   --company <name>         Required. The TallyPrime company name.
 *   --period  this-month     Mutually exclusive with --from / --to.
 *             last-month
 *   --from    YYYY-MM-DD     Both required together; start of reporting period.
 *   --to      YYYY-MM-DD     End of reporting period.
 *   --report  pl | bs | both Optional. Default: both.
 *
 * IMPORTANT — company verification:
 *   TallyPrime does not return the active company name in report XML responses.
 *   This tool cannot verify which company is currently open in Tally.
 *   Always ensure the correct company is open in TallyPrime before running.
 */

import dotenv from 'dotenv';
import { pool, disconnect } from '../db/connection';
import { extractReport } from '../extract/extract';
import { getThisMonth, getLastMonth, fromExplicitDates, Period } from '../extract/periods';
import { ReportType } from '../extract/store';

dotenv.config();

// ── Argument parsing ──────────────────────────────────────────────────────────

interface CliArgs {
  company: string;
  period: Period;
  report: 'pl' | 'bs' | 'both';
}

export function parseArgs(argv: string[]): CliArgs {
  const args: Record<string, string> = {};

  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) {
      throw new Error(`Unexpected argument "${key}": all flags must start with --`);
    }
    const name = key.slice(2);
    const val  = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Flag --${name} requires a value`);
    }
    args[name] = val;
    i++;
  }

  // ── --company ────────────────────────────────────────────────────────────
  const company = args['company'];
  if (!company || company.trim() === '') {
    throw new Error('--company is required and must not be empty');
  }

  // ── period resolution ────────────────────────────────────────────────────
  let period: Period;
  const periodFlag = args['period'];
  const fromFlag   = args['from'];
  const toFlag     = args['to'];

  if (periodFlag !== undefined && (fromFlag !== undefined || toFlag !== undefined)) {
    throw new Error('Use either --period or --from/--to, not both');
  }

  if (periodFlag !== undefined) {
    if (periodFlag === 'this-month') {
      period = getThisMonth();
    } else if (periodFlag === 'last-month') {
      period = getLastMonth();
    } else {
      throw new Error(
        `Unknown --period "${periodFlag}". Use: this-month, last-month, or --from/--to`,
      );
    }
  } else if (fromFlag !== undefined && toFlag !== undefined) {
    period = fromExplicitDates(fromFlag, toFlag);
  } else if (fromFlag !== undefined || toFlag !== undefined) {
    throw new Error('--from and --to must be used together');
  } else {
    throw new Error(
      'Specify a period with --period this-month, --period last-month, ' +
      'or --from YYYY-MM-DD --to YYYY-MM-DD',
    );
  }

  // ── --report ─────────────────────────────────────────────────────────────
  const reportFlag = (args['report'] ?? 'both') as string;
  if (reportFlag !== 'pl' && reportFlag !== 'bs' && reportFlag !== 'both') {
    throw new Error(`Unknown --report "${reportFlag}". Use: pl, bs, or both`);
  }

  return { company, period, report: reportFlag };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    printUsage();
    process.exit(1);
  }

  const { company, period, report } = args;

  console.log(`Company : ${company}`);
  console.log(`Period  : ${period.label}`);
  console.log(`Reports : ${report === 'both' ? 'P&L and Balance Sheet' : report.toUpperCase()}`);
  console.log();
  console.log(
    'NOTE: TallyPrime does not return the active company name in report ' +
    'responses.\nEnsure the correct company is currently open in TallyPrime.',
  );
  console.log();

  const reportTypes: ReportType[] = [];
  if (report === 'pl'   || report === 'both') reportTypes.push('PROFIT_AND_LOSS');
  if (report === 'bs'   || report === 'both') reportTypes.push('BALANCE_SHEET');

  let exitCode = 0;

  try {
    for (const reportType of reportTypes) {
      const label = reportType === 'PROFIT_AND_LOSS' ? 'P&L' : 'Balance Sheet';
      process.stdout.write(`  Extracting ${label}... `);

      try {
        const result = await extractReport(reportType, {
          companyName: company,
          period,
          pool,
        });
        console.log(
          `OK — ${result.lineCount} lines stored (snapshot #${result.snapshotId})`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`FAILED — ${msg}`);
        exitCode = 1;
      }
    }
  } finally {
    await disconnect();
  }

  process.exit(exitCode);
}

function printUsage(): void {
  console.log(`
Usage:
  npm run extract -- --company <name> --period this-month
  npm run extract -- --company <name> --period last-month
  npm run extract -- --company <name> --from YYYY-MM-DD --to YYYY-MM-DD
  npm run extract -- --company <name> --period this-month --report pl
  npm run extract -- --company <name> --period this-month --report bs

Flags:
  --company <name>  Required. TallyPrime company name (must be open in Tally).
  --period          this-month | last-month
  --from / --to     Explicit YYYY-MM-DD dates (use together; alternative to --period).
  --report          pl | bs | both  (default: both)
`.trim());
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
