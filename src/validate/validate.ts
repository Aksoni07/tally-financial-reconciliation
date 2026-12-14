import { Pool } from 'pg';
import { fetchRawReport, postRawRequest, FetchReportOptions } from '../tally/client';
import { parseReportWithDetail } from '../tally/detail_parser';
import { parseProfitAndLoss, parseBalanceSheet } from '../tally/parser';
import { TallyParseError } from '../tally/types';
import {
  buildGroupCollectionRequest,
  REPORT_ID_PROFIT_AND_LOSS,
  REPORT_ID_BALANCE_SHEET,
  ensureTallyDateParameterTypes,
} from '../tally/requests';
import { groupParentMap, parseGroups } from '../tally/chart_parser';
import { ReportType } from '../extract/store';
import { Period, toTallyDate } from '../extract/periods';
import {
  loadSnapshot, loadSnapshotById, loadSnapshotLines, loadSnapshotDetails, StoredLine, StoredDetailLine,
  loadLinkedChartWindow, loadMatchedGroupLedgers,
} from './load';
import { RawReportLine } from '../tally/types';
import { RawDetailLine } from '../tally/detail_parser';
import { compareLines, CompareResult, LineDetail } from './compare';
import { saveValidationRun } from './store';
import { fetchLiveChart, resolveGroupGuid, resolveDetailLineGuid, GuidResolution } from './chart_resolve';
import { stripSummaryLinePrefix } from '../extract/chart_group_match';

const guidOf = (r: GuidResolution): string | null => (r.status === 'RESOLVED' ? r.guid : null);

export interface ValidateOptions {
  snapshotId?:   number;
  companyName?:  string;
  period?:       Period;
  pool:          Pool;
  fetchOptions?: FetchReportOptions;
}

export interface ValidationResult {
  validationRunId: number;
  snapshotId:      number;
  validatedAt:     string;
  status:          'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'ERROR';
  matched:         number;
  nullMatches:     number;
  activityMatches: number;
  inconclusiveReason?: string;
  mismatches:      number;
  onlyInDb:        number;
  onlyInTally:     number;
  details:         LineDetail[];
  detail?:         DetailValidation;
}

export interface DetailValidation {
  matched:     number;
  nullMatches: number;
  mismatches:  number;
  onlyInDb:    number;
  onlyInTally: number;
  lines:       LineDetail[];
}

const detailLabel = (parent: string, child: string): string => `${parent} › ${child}`;

const storedDetailAsLine = (d: StoredDetailLine): StoredLine => ({
  lineOrder:    d.detailOrder,
  lineLabel:    detailLabel(d.parentLabel, d.lineLabel),
  isGroupTotal: false,
  amountField:  d.amountField,
  rawAmount:    d.rawAmount,
  amount:       d.amount,
  guid:         d.guid,
});

const liveDetailAsLine = (d: RawDetailLine): RawReportLine => ({
  lineOrder:    d.detailOrder,
  lineLabel:    detailLabel(d.parentLabel, d.lineLabel),
  isGroupTotal: false,
  amountField:  d.amountField,
  rawAmount:    d.rawAmount,
  guid:         d.guid,
});

export async function validateReport(
  reportType: ReportType | undefined,
  opts: ValidateOptions,
): Promise<ValidationResult> {
  const { pool, fetchOptions, snapshotId: requestedSnapshotId } = opts;

  // exact id if given, else the latest OK one for company+period (CLI path)
  let snapshotId: number;
  let effectiveReportType: ReportType;
  let effectiveCompanyName: string;
  let rawRequest: string | null;
  let fromDateTally: string;
  let toDateTally: string;

  if (requestedSnapshotId !== undefined) {
    const snap = await loadSnapshotById(pool, requestedSnapshotId);
    if (reportType !== undefined && reportType !== snap.reportType) {
      throw new Error(
        `Requested report type ${reportType} does not match snapshot ` +
        `#${requestedSnapshotId}'s actual report type ${snap.reportType}.`,
      );
    }
    snapshotId          = snap.snapshotId;
    effectiveReportType = snap.reportType;
    effectiveCompanyName = snap.companyName;
    rawRequest           = snap.rawRequest;
    fromDateTally        = toTallyDate(snap.fromDate);
    toDateTally          = toTallyDate(snap.toDate);
  } else {
    if (reportType === undefined) {
      throw new Error('validateReport: reportType is required when snapshotId is not given.');
    }
    if (opts.companyName === undefined || opts.period === undefined) {
      throw new Error('validateReport: companyName and period are required when snapshotId is not given.');
    }
    effectiveReportType = reportType;
    effectiveCompanyName = opts.companyName;
    const loaded = await loadSnapshot(
      pool, opts.companyName, reportType, opts.period.fromDate, opts.period.toDate,
    );
    snapshotId    = loaded.snapshotId;
    rawRequest    = loaded.rawRequest;
    fromDateTally = opts.period.fromDateTally;
    toDateTally   = opts.period.toDateTally;
  }

  const isPl = effectiveReportType === 'PROFIT_AND_LOSS';
  const reportId = isPl ? REPORT_ID_PROFIT_AND_LOSS : REPORT_ID_BALANCE_SHEET;
  const parse    = isPl ? parseProfitAndLoss : parseBalanceSheet;

  const storedLines = await loadSnapshotLines(pool, snapshotId);

  const hasDetail = rawRequest !== null && rawRequest.includes('<EXPLODEFLAG>');
  let storedDetails = hasDetail ? await loadSnapshotDetails(pool, snapshotId) : [];
  let detailResult: DetailValidation | null = null;

  let compareResult: CompareResult | null = null;
  let caughtError:   unknown              = null;

  try {
    const { rawResponse } = rawRequest !== null
      ? await postRawRequest(ensureTallyDateParameterTypes(rawRequest), fetchOptions ?? {})
      : await fetchRawReport(
          reportId,
          fromDateTally,
          toDateTally,
          fetchOptions ?? {},
        );

    let liveLines: RawReportLine[];
    let liveDetails: RawDetailLine[] = [];
    if (hasDetail) {
      let groupParents: ReadonlyMap<string, string | null> | undefined;
      if (effectiveReportType === 'BALANCE_SHEET') {
        const groupsRequest = buildGroupCollectionRequest(effectiveCompanyName);
        const groupsResponse = await postRawRequest(groupsRequest, fetchOptions ?? {});
        groupParents = groupParentMap(parseGroups(groupsResponse.rawResponse));
      }
      const parsed = parseReportWithDetail(rawResponse, effectiveReportType, groupParents);
      liveLines = parsed.summary;
      liveDetails = parsed.details;
    } else {
      liveLines = parse(rawResponse);
    }

    if (liveLines.length === 0 && storedLines.length > 0) {
      throw new TallyParseError(
        `Live ${isPl ? 'P&L' : 'Balance Sheet'} returned 0 lines but snapshot #${snapshotId} has ` +
        `${storedLines.length} stored line(s). ` +
        'This likely indicates a failed or misdirected request — treating ' +
        'as an error rather than marking all stored lines as ONLY_IN_DB.',
      );
    }

    // Only fetch the live chart when the stored snapshot has chart-of-accounts matches to compare.
    const hasChartLink = storedLines.some((s) => s.guid !== null) || storedDetails.some((d) => d.guid !== null);
    if (hasChartLink) {
      const liveChart = await fetchLiveChart(effectiveCompanyName, fromDateTally, toDateTally, fetchOptions ?? {});
      liveLines = liveLines.map((l) => ({
        ...l,

        guid: (l.isGroupTotal || l.amountField === 'PLSUBAMT')
          ? guidOf(resolveGroupGuid(stripSummaryLinePrefix(l.lineLabel), liveChart))
          : null,
      }));
      if (hasDetail) {
        liveDetails = liveDetails.map((d) => ({
          ...d,
          guid: guidOf(resolveDetailLineGuid(d.lineLabel, d.parentLabel, liveChart)),
        }));

        
        const linesNeedingChartLedgerDetail = storedLines.filter((s) =>
          s.guid !== null && !storedDetails.some((d) => d.parentLineOrder === s.lineOrder),
        );
        if (linesNeedingChartLedgerDetail.length > 0) {
          const chartWindow = await loadLinkedChartWindow(pool, snapshotId);
          if (chartWindow && chartWindow.balanceFromDate !== null && chartWindow.balanceToDate !== null) {
            const matchedGroupLedgers = await loadMatchedGroupLedgers(pool, snapshotId);

            const sameWindow =
              toTallyDate(chartWindow.balanceFromDate) === fromDateTally &&
              toTallyDate(chartWindow.balanceToDate) === toDateTally;
            const ledgerChart = sameWindow
              ? liveChart
              : await fetchLiveChart(
                  effectiveCompanyName,
                  toTallyDate(chartWindow.balanceFromDate),
                  toTallyDate(chartWindow.balanceToDate),
                  fetchOptions ?? {},
                );

            for (const s of linesNeedingChartLedgerDetail) {
              const ledgers = matchedGroupLedgers.get(s.guid as string) ?? [];
              const parentName = stripSummaryLinePrefix(s.lineLabel);
              for (const ledger of ledgers) {
                storedDetails = [...storedDetails, {
                  detailOrder:     storedDetails.length + 1,
                  parentLineOrder: s.lineOrder,
                  parentLabel:     s.lineLabel,
                  lineLabel:       ledger.name,
                  rawLabel:        ledger.name,
                  amountField:     'CHARTLEDGERCLOSING',
                  rawAmount:       ledger.closingBalance,
                  amount:          ledger.closingBalance,
                  guid:            ledger.guid,
                }];
                const resolution = resolveDetailLineGuid(ledger.name, parentName, ledgerChart);

                if (resolution.status === 'RESOLVED') {
                  const liveLedger = ledgerChart.ledgers.find((l) => l.guid === resolution.guid);
                  liveDetails = [...liveDetails, {
                    detailOrder:     liveDetails.length + 1,
                    parentLineOrder: s.lineOrder,
                    parentLabel:     s.lineLabel,
                    lineLabel:       ledger.name,
                    rawLabel:        ledger.name,
                    amountField:     'CHARTLEDGERCLOSING',
                    rawAmount:       liveLedger?.closingBalance ?? null,
                    guid:            resolution.guid,
                  }];
                }
              }
            }
          }
        }
      }
    }

    compareResult = compareLines(storedLines, liveLines);

    if (hasDetail) {
      const d = compareLines(
        storedDetails.map(storedDetailAsLine),
        liveDetails.map(liveDetailAsLine),
      );
      detailResult = {
        matched:     d.matched,
        nullMatches: d.nullMatches,
        mismatches:  d.mismatches,
        onlyInDb:    d.onlyInDb,
        onlyInTally: d.onlyInTally,
        lines:       d.details.map((x) => ({ ...x, level: 'DETAIL' as const })),
      };
      // Any detail difference fails the run, even if the summary matches.
      if (d.mismatches + d.onlyInDb + d.onlyInTally > 0 && compareResult.status !== 'FAIL') {
        compareResult = { ...compareResult, status: 'FAIL', inconclusiveReason: undefined };
      }
    }

  } catch (err) {
    caughtError = err;
  }

  const errorMessage = caughtError !== null
    ? (caughtError instanceof Error ? caughtError.message : String(caughtError))
    : null;

  const { id: validationRunId, runAt: validatedAt } = await saveValidationRun(
    pool, snapshotId, compareResult, errorMessage, detailResult,
  );

  if (caughtError !== null) {
    throw caughtError; // preserve original error type for instanceof checks
  }

  return {
    validationRunId,
    snapshotId,
    validatedAt,
    status:      compareResult!.status,
    matched:     compareResult!.matched,
    nullMatches: compareResult!.nullMatches,
    activityMatches:    compareResult!.activityMatches,
    inconclusiveReason: compareResult!.inconclusiveReason,
    mismatches:  compareResult!.mismatches,
    onlyInDb:    compareResult!.onlyInDb,
    onlyInTally: compareResult!.onlyInTally,
    details:     compareResult!.details,
    ...(detailResult ? { detail: detailResult } : {}),
  };
}
