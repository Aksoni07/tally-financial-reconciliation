/**
 * CLI entry point for report validation.
 *
 * Usage:
 *   npm run validate -- --company "My Company" --period this-month
 *   npm run validate -- --company "My Company" --period last-month
 *   npm run validate -- --company "My Company" --from 2024-04-01 --to 2025-03-31
 *   npm run validate -- --company "My Company" --period this-month --report pl
 *
 * Note: --report bs is currently unsupported (Balance Sheet date semantics
 * unverified against a live Tally instance). --report both validates P&L only
 * and prints a skip notice for Balance Sheet.
 *
 * IMPORTANT — company verification:
 *   TallyPrime does not return the active company name in report XML responses.
 *   This tool cannot verify which company is currently open in Tally.
 *   Always ensure the correct company is open in TallyPrime before running.
 */

import dotenv from 'dotenv';
import { pool, disconnect } from '../db/connection';
import { validateReport, UnsupportedReportTypeError } from '../validate/validate';
import { SnapshotNotFoundError } from '../validate/load';
import { getThisMonth, getLastMonth, fromExplicitDates, Period } from '../extract/periods';
import { ReportType } from '../extract/store';

dotenv.config();

// ── Argument parsing ──────────────────────────────────────────────────────────

interface CliArgs {
  company: string;
  period:  Period;
  report:  'pl' | 'bs' | 'both';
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
      console.log(`  Validating ${label}...`);

      try {
        const result = await validateReport(reportType, {
          companyName: company,
          period,
          pool,
        });

        console.log(`  Snapshot #${result.snapshotId} (validation run #${result.validationRunId})`);
        console.log(
          `  Lines: ${result.matched} matched, ` +
          `${result.nullMatches} null-to-null, ` +
          `${result.mismatches} mismatches, ` +
          `${result.onlyInDb} only-in-DB, ` +
          `${result.onlyInTally} only-in-Tally`,
        );
        console.log(`  Result: ${result.status}`);

        if (result.status === 'FAIL') {
          exitCode = 1;
          const failures = result.details.filter((d) => d.result !== 'MATCH');
          if (failures.length > 0) {
            console.log();
            console.log('  Differences:');
            for (const d of failures) {
              console.log(
                `    [${d.result}] #${d.lineOrder} "${d.lineLabel}"` +
                (d.result === 'MISMATCH'
                  ? ` — stored: ${d.storedAmount ?? 'null'}, live: ${d.liveAmount ?? 'null'}`
                  : d.result === 'ONLY_IN_DB'    ? ` — stored: ${d.storedAmount ?? 'null'}`
                  : d.result === 'ONLY_IN_TALLY' ? ` — live: ${d.liveAmount ?? 'null'}`
                  : ` — stored: "${d.lineLabel}" → live: "${d.liveLineLabel ?? '?'}", live amount: ${d.liveAmount ?? 'null'}`),
              );
            }
          }
        }

      } catch (err) {
        if (err instanceof UnsupportedReportTypeError) {
          // Not a hard failure — BS is explicitly deferred, not broken.
          console.log(`  Skipped: ${err.message}`);
        } else if (err instanceof SnapshotNotFoundError) {
          exitCode = 1;
          console.log(`  No stored snapshot found: ${err.message}`);
        } else {
          exitCode = 1;
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`  ERROR — ${msg}`);
        }
      }

      console.log();
    }
  } finally {
    await disconnect();
  }

  process.exit(exitCode);
}

function printUsage(): void {
  console.log(`
Usage:
  npm run validate -- --company <name> --period this-month
  npm run validate -- --company <name> --period last-month
  npm run validate -- --company <name> --from YYYY-MM-DD --to YYYY-MM-DD
  npm run validate -- --company <name> --period this-month --report pl

Flags:
  --company <name>  Required. TallyPrime company name (must be open in Tally).
  --period          this-month | last-month
  --from / --to     Explicit YYYY-MM-DD dates (use together; alternative to --period).
  --report          pl | bs | both  (default: both)

Note: Balance Sheet validation (--report bs) is not yet supported.
`.trim());
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
}
