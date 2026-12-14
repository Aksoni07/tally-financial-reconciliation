import { Pool } from 'pg';
import {
  buildGroupCollectionRequest, buildReportRequest, REPORT_ID_PROFIT_AND_LOSS, REPORT_ID_BALANCE_SHEET,
} from '../tally/requests';
import { postRawRequest, FetchReportOptions } from '../tally/client';
import { parseProfitAndLoss, parseBalanceSheet } from '../tally/parser';
import { parseReportWithDetail, checkParentChildTotals, ParentCheck } from '../tally/detail_parser';
import { groupParentMap, parseGroups } from '../tally/chart_parser';
import { ROOT_PARENT_NAME } from './chart_hierarchy';
import { TallyParseError } from '../tally/types';
import { Period } from './periods';
import {
  baselineAssessment, summarizeAmounts, hasSectionTotalActivity,
  NO_ACTIVITY_NOTE, PeriodStatus,
} from './assess';
import {
  ReportType,
  SnapshotOutcome,
  createPendingSnapshot,
  finalizeSnapshot,
  failSnapshot,
} from './store';
import { linkSnapshotToChartExtraction, ChartLinkStatus } from './chart_link';
import { matchSnapshotDetailLines } from './chart_match';
import { matchSnapshotSummaryLines } from './chart_group_match';

export interface ExtractOptions {
  companyName: string;
  period: Period;
  pool: Pool;
  fetchOptions?: FetchReportOptions;
  detail?: boolean;
}

export interface ExtractionResult {
  snapshotId: number;
  reportType: ReportType;
  lineCount: number;
  status: 'OK' | 'NO_DATA';
  numericCount: number;
  blankCount: number;
  periodStatus: PeriodStatus;
  periodNote: string;
  detailCount: number;
  detailMismatches: ParentCheck[];
  activityEvidence: boolean;
  chartLink: { status: ChartLinkStatus; chartExtractionId: number | null } | null;
  chartMatch: { attempted: number; matched: number; unmatched: number; ambiguous: number } | null;
  chartGroupMatch: { attempted: number; matched: number; unmatched: number; ambiguous: number } | null;

  chartLinkError: string | null;
 
  chartMatchError: string | null;

  chartGroupMatchError: string | null;
}

/** Always creates a PENDING snapshot first; on any failure it's updated to ERROR and the error is re-thrown. */
export async function extractReport(
  reportType: ReportType,
  opts: ExtractOptions,
): Promise<ExtractionResult> {
  const { companyName, period, pool, fetchOptions, detail = false } = opts;

  const reportId = reportType === 'PROFIT_AND_LOSS'
    ? REPORT_ID_PROFIT_AND_LOSS
    : REPORT_ID_BALANCE_SHEET;

  // Built before any I/O and stored in the PENDING snapshot, so it's available for debugging even if the Tally call never completes.
  const rawRequest = buildReportRequest(
    reportId,
    period.fromDateTally,
    period.toDateTally,
    detail,
    companyName,
  );

  const snapshotId = await createPendingSnapshot(pool, {
    companyName,
    reportType,
    fromDate:    period.fromDate,
    toDate:      period.toDate,
    periodLabel: period.label,
    rawRequest,
  });

  // Stays null until postRawRequest returns; a failed call has no partial body to store.
  let rawResponse: string | null = null;

  try {
    const raw = await postRawRequest(rawRequest, fetchOptions ?? {});
    rawResponse = raw.rawResponse;

    let groupParents: ReadonlyMap<string, string | null> | undefined;
    if (detail && reportType === 'BALANCE_SHEET') {
      // The exploded Balance Sheet is flat — resolve every Group's real parent to keep nested rows under the correct parent.
      const groupsRequest = buildGroupCollectionRequest(companyName);
      const groupsResponse = await postRawRequest(groupsRequest, fetchOptions ?? {});
      const groups = parseGroups(groupsResponse.rawResponse);
      groupParents = groupParentMap(groups, ROOT_PARENT_NAME);
      if (![...groupParents.values()].some((parentName) => parentName === null)) {
        throw new TallyParseError('Tally returned no root groups to resolve Balance Sheet hierarchy.');
      }
    }

    const parsed = detail
      ? parseReportWithDetail(rawResponse, reportType, groupParents)
      : null;
    const lines = parsed
      ? parsed.summary
      : reportType === 'PROFIT_AND_LOSS'
        ? parseProfitAndLoss(rawResponse)
        : parseBalanceSheet(rawResponse);
    const details = parsed ? parsed.details : [];

    // All-blank means Tally had nothing to report (NO_DATA); a mix of blank and numeric lines is still OK, with the blanks stored as NULL.
    const { numeric, blank } = summarizeAmounts(lines);
    const noData = numeric === 0;

    const assessment = baselineAssessment();

    const lacksActivity =
      reportType === 'PROFIT_AND_LOSS' && !noData && !hasSectionTotalActivity(lines);
    const periodNote = lacksActivity ? NO_ACTIVITY_NOTE : assessment.periodNote;

    const outcome: SnapshotOutcome = {
      status:       noData ? 'NO_DATA' : 'OK',
      periodStatus: assessment.periodStatus,
      periodNote,
      message:      noData
        ? `Tally returned ${lines.length} report line(s) but every amount is ` +
          'blank. No figures were stored as OK.'
        : null,
    };

    await finalizeSnapshot(pool, snapshotId, lines, rawResponse, outcome, details);

    // Runs after the snapshot has committed, so a failure here can't turn a successful extraction into an ERROR snapshot.
    let chartLink: ExtractionResult['chartLink'] = null;
    let chartMatch: ExtractionResult['chartMatch'] = null;
    let chartGroupMatch: ExtractionResult['chartGroupMatch'] = null;
    let chartLinkError: string | null = null;
    let chartMatchError: string | null = null;
    let chartGroupMatchError: string | null = null;
    if (detail) {
      try {
        const link = await linkSnapshotToChartExtraction(pool, snapshotId);
        chartLink = { status: link.status, chartExtractionId: link.chartExtractionId };
      } catch (linkErr) {
        chartLinkError = linkErr instanceof Error ? linkErr.message : String(linkErr);
      }

      try {
        chartMatch = await matchSnapshotDetailLines(pool, snapshotId);
      } catch (matchErr) {
        chartMatchError = matchErr instanceof Error ? matchErr.message : String(matchErr);
      }

      try {
        chartGroupMatch = await matchSnapshotSummaryLines(pool, snapshotId);
      } catch (groupMatchErr) {
        chartGroupMatchError = groupMatchErr instanceof Error ? groupMatchErr.message : String(groupMatchErr);
      }
    }

    return {
      snapshotId,
      reportType,
      lineCount:    lines.length,
      status:       outcome.status,
      numericCount: numeric,
      blankCount:   blank,
      periodStatus: assessment.periodStatus,
      periodNote,
      detailCount:      details.length,
      detailMismatches: parsed
        ? checkParentChildTotals(parsed).filter((c) => c.difference !== null && c.difference !== '0.00')
        : [],
      activityEvidence: !lacksActivity,
      chartLink,
      chartMatch,
      chartGroupMatch,
      chartLinkError,
      chartMatchError,
      chartGroupMatchError,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Best-effort — if the DB itself is down this will also throw.
    await failSnapshot(pool, snapshotId, message, rawResponse);
    throw err;
  }
}
