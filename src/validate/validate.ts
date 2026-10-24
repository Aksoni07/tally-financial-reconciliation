/**
 * Validation orchestrator — P&L only.
 *
 * Flow
 * ────
 *   1. Load the most recent OK snapshot for the given company + period.
 *      SnapshotNotFoundError propagates to the caller — no validation_runs
 *      row is written because there is nothing to validate against.
 *
 *   2. Load its stored lines from the database.
 *      A DB failure here also propagates without a validation_runs row;
 *      writing an ERROR row would require the same broken connection.
 *
 *   3. Fetch a fresh P&L from TallyPrime.
 *      On any error (TallyConnectionError, TallyResponseError, TallyParseError):
 *        → write validation_runs row with status='ERROR'
 *        → re-throw the original error
 *
 *   4. Empty live-report guard.
 *      If parseProfitAndLoss returns 0 lines but the stored snapshot has > 0
 *      lines, treat this as an error rather than silently marking every stored
 *      line as ONLY_IN_DB. TallyPrime does not return empty collections for
 *      valid P&L requests; 0 lines most likely indicates a misdirected or
 *      failed request.
 *      (In practice the current parser throws TallyParseError before returning
 *      an empty slice for any well-formed XML input. The guard is a defensive
 *      layer in case that behaviour ever changes.)
 *
 *   5. Compare stored lines against live lines (pure, cannot throw).
 *
 *   6. Write validation_runs row with PASS or FAIL status.
 *
 *   7. Return ValidationResult.
 *
 * Balance Sheet
 * ─────────────
 * Explicitly unsupported. The from_date semantics for Balance Sheet requests
 * have not been verified against a live Tally instance. Calling validateReport
 * with reportType='BALANCE_SHEET' throws UnsupportedReportTypeError immediately,
 * before any database or network I/O.
 */

import { Pool } from 'pg';
import { fetchRawReport, FetchReportOptions } from '../tally/client';
import { parseProfitAndLoss } from '../tally/parser';
import { TallyParseError } from '../tally/types';
import { REPORT_ID_PROFIT_AND_LOSS } from '../tally/requests';
import { ReportType } from '../extract/store';
import { Period } from '../extract/periods';
import { loadSnapshot, loadSnapshotLines } from './load';
import { compareLines, CompareResult, LineDetail } from './compare';
import { saveValidationRun } from './store';

export interface ValidateOptions {
  companyName:   string;
  period:        Period;
  pool:          Pool;
  fetchOptions?: FetchReportOptions;
}

export interface ValidationResult {
  validationRunId: number;
  snapshotId:      number;
  status:          'PASS' | 'FAIL' | 'ERROR';
  /** Lines where both stored and live amounts are non-null and equal. */
  matched:         number;
  /** Lines where both stored and live amounts are null (consistent absence). */
  nullMatches:     number;
  mismatches:      number;
  onlyInDb:        number;
  onlyInTally:     number;
  details:         LineDetail[];
}

export class UnsupportedReportTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedReportTypeError';
    Object.setPrototypeOf(this, UnsupportedReportTypeError.prototype);
  }
}

export async function validateReport(
  reportType: ReportType,
  opts: ValidateOptions,
): Promise<ValidationResult> {
  const { companyName, period, pool, fetchOptions } = opts;

  if (reportType !== 'PROFIT_AND_LOSS') {
    throw new UnsupportedReportTypeError(
      `Validation of ${reportType} is not yet supported. ` +
      'Balance Sheet date semantics have not been verified against a live ' +
      'Tally instance.',
    );
  }

  // Steps 1–2: load snapshot and stored lines.
  // Errors here propagate without a validation_runs row.
  const { snapshotId } = await loadSnapshot(
    pool, companyName, reportType, period.fromDate, period.toDate,
  );
  const storedLines = await loadSnapshotLines(pool, snapshotId);

  // Steps 3–6 are wrapped: any failure produces an ERROR validation_runs row.
  let compareResult: CompareResult | null = null;
  let caughtError:   unknown              = null;

  try {
    // Step 3: Fetch live P&L from Tally.
    const { rawResponse } = await fetchRawReport(
      REPORT_ID_PROFIT_AND_LOSS,
      period.fromDateTally,
      period.toDateTally,
      fetchOptions ?? {},
    );

    const liveLines = parseProfitAndLoss(rawResponse);

    // Step 4: Empty live-report guard.
    if (liveLines.length === 0 && storedLines.length > 0) {
      throw new TallyParseError(
        `Live P&L returned 0 lines but snapshot #${snapshotId} has ` +
        `${storedLines.length} stored line(s). ` +
        'This likely indicates a failed or misdirected request — treating ' +
        'as an error rather than marking all stored lines as ONLY_IN_DB.',
      );
    }

    // Step 5: Compare (pure, cannot throw).
    compareResult = compareLines(storedLines, liveLines);

  } catch (err) {
    caughtError = err;
  }

  // Step 6: Persist.
  const errorMessage = caughtError !== null
    ? (caughtError instanceof Error ? caughtError.message : String(caughtError))
    : null;

  const validationRunId = await saveValidationRun(
    pool, snapshotId, compareResult, errorMessage,
  );

  if (caughtError !== null) {
    throw caughtError; // preserve original error type for instanceof checks
  }

  return {
    validationRunId,
    snapshotId,
    status:      compareResult!.status,
    matched:     compareResult!.matched,
    nullMatches: compareResult!.nullMatches,
    mismatches:  compareResult!.mismatches,
    onlyInDb:    compareResult!.onlyInDb,
    onlyInTally: compareResult!.onlyInTally,
    details:     compareResult!.details,
  };
}
