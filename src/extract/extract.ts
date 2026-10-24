/**
 * Extraction orchestrator.
 *
 * Ties together the Tally HTTP client, the XML parsers, and the DB persistence
 * layer into a single, testable function per report type.
 *
 * Flow for each report
 * ────────────────────
 *   1. Build rawRequest (synchronous).
 *   2. INSERT a PENDING snapshot — auto-committed so it survives crashes.
 *   3. POST to Tally and parse the XML response.
 *   4a. Success → BEGIN / INSERT lines / UPDATE status=OK / COMMIT.
 *   4b. Failure → UPDATE status=ERROR with the error message and any partial
 *       raw_response that was received.
 *
 * Company name caveat (see store.ts for full explanation)
 * ───────────────────────────────────────────────────────
 * TallyPrime does not return the active company name inside report XML
 * responses. The company name comes from the caller and is stored on trust.
 * Ensure the correct company is open in TallyPrime before extracting.
 *
 * Balance Sheet date semantics caveat
 * ─────────────────────────────────────
 * For BALANCE_SHEET, to_date is the "as of" date and is the operative date.
 * Whether from_date affects the TallyPrime Balance Sheet response is
 * unverified. Both dates are sent and stored as-is until this is confirmed.
 */

import { Pool } from 'pg';
import { buildReportRequest, REPORT_ID_PROFIT_AND_LOSS, REPORT_ID_BALANCE_SHEET } from '../tally/requests';
import { fetchRawReport, FetchReportOptions } from '../tally/client';
import { parseProfitAndLoss, parseBalanceSheet } from '../tally/parser';
import { Period } from './periods';
import {
  ReportType,
  createPendingSnapshot,
  finalizeSnapshot,
  failSnapshot,
} from './store';

export interface ExtractOptions {
  /** Name of the TallyPrime company. Stored verbatim; see caveat above. */
  companyName: string;
  /** Reporting period dates. */
  period: Period;
  /** PostgreSQL connection pool (real or mock). */
  pool: Pool;
  /** Options forwarded to the Tally HTTP client (e.g. injectable fetchFn). */
  fetchOptions?: FetchReportOptions;
}

export interface ExtractionResult {
  snapshotId: number;
  reportType: ReportType;
  lineCount: number;
}

/**
 * Extract one report type and persist it to the database.
 *
 * Always creates a PENDING snapshot first. On any failure the snapshot is
 * updated to ERROR and the error is re-thrown so the caller can log it or
 * surface it to the user.
 *
 * @throws  Any error from the Tally client, XML parser, or database.
 *          The snapshot is always transitioned from PENDING to OK or ERROR
 *          before the error propagates, provided the database itself is
 *          reachable.
 */
export async function extractReport(
  reportType: ReportType,
  opts: ExtractOptions,
): Promise<ExtractionResult> {
  const { companyName, period, pool, fetchOptions } = opts;

  const reportId = reportType === 'PROFIT_AND_LOSS'
    ? REPORT_ID_PROFIT_AND_LOSS
    : REPORT_ID_BALANCE_SHEET;

  // Build the request XML synchronously before any I/O.
  // Stored in the PENDING snapshot so it is available for debugging even if
  // the Tally call never completes.
  const rawRequest = buildReportRequest(
    reportId,
    period.fromDateTally,
    period.toDateTally,
  );

  const snapshotId = await createPendingSnapshot(pool, {
    companyName,
    reportType,
    fromDate:    period.fromDate,
    toDate:      period.toDate,
    periodLabel: period.label,
    rawRequest,
  });

  // rawResponse is null until fetchRawReport returns. If the Tally call fails
  // outright, we store null in raw_response (no partial body available).
  let rawResponse: string | null = null;

  try {
    const raw = await fetchRawReport(
      reportId,
      period.fromDateTally,
      period.toDateTally,
      fetchOptions ?? {},
    );
    rawResponse = raw.rawResponse;

    const lines = reportType === 'PROFIT_AND_LOSS'
      ? parseProfitAndLoss(rawResponse)
      : parseBalanceSheet(rawResponse);

    await finalizeSnapshot(pool, snapshotId, lines, rawResponse);

    return { snapshotId, reportType, lineCount: lines.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Best-effort — if the DB itself is down this will also throw.
    await failSnapshot(pool, snapshotId, message, rawResponse);
    throw err;
  }
}
