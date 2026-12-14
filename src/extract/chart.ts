import { Pool } from 'pg';
import { postRawRequest, FetchReportOptions } from '../tally/client';
import { buildGroupCollectionRequest, buildLedgerCollectionRequest } from '../tally/requests';
import { parseGroups, parseLedgers } from '../tally/chart_parser';
import { buildChartHierarchy } from './chart_hierarchy';
import { tryFetchFyAnchorCorrection, applyFyCorrection } from './chart_fy_correction';
import {
  createPendingChartExtraction,
  finalizeChartExtraction,
  failChartExtraction,
} from './chart_store';

export interface BalanceWindow {
  fromDate: string;

  toDate: string;
  fromDateTally: string;

  toDateTally: string;
}

export interface ExtractChartOptions {
  companyName: string;
  balanceWindow?: BalanceWindow;
  pool: Pool;
  fetchOptions?: FetchReportOptions;
}

export interface ChartExtractionResult {
  extractionId: number;
  status: 'OK' | 'PARTIAL';
  groupCount: number;
  ledgerCount: number;
  issueCount: number;
  issuesByType: Record<string, number>;
}

export async function extractChartOfAccounts(
  opts: ExtractChartOptions,
): Promise<ChartExtractionResult> {
  const { companyName, balanceWindow, pool, fetchOptions } = opts;

  const groupRequest = buildGroupCollectionRequest();
  const ledgerRequest = balanceWindow
    ? buildLedgerCollectionRequest(balanceWindow.fromDateTally, balanceWindow.toDateTally)
    : null;

  const extractionId = await createPendingChartExtraction(pool, {
    companyName,
    balanceFromDate: balanceWindow?.fromDate ?? null,
    balanceToDate: balanceWindow?.toDate ?? null,
    groupRequest,
    ledgerRequest,
  });

  let groupResponse: string | null = null;
  let ledgerResponse: string | null = null;

  try {
    const groupRaw = await postRawRequest(groupRequest, fetchOptions ?? {});
    groupResponse = groupRaw.rawResponse;
    const groups = parseGroups(groupResponse);

    let ledgers: ReturnType<typeof parseLedgers> = [];
    if (ledgerRequest !== null) {
      const ledgerRaw = await postRawRequest(ledgerRequest, fetchOptions ?? {});
      ledgerResponse = ledgerRaw.rawResponse;
      ledgers = parseLedgers(ledgerResponse);
    }

    const hierarchy = buildChartHierarchy(groups, ledgers);

    let correctedLedgers = hierarchy.ledgers;
    let fyAnchorDate: string | null = null;
    let fyLedgerRequest: string | null = null;
    let fyLedgerResponse: string | null = null;
    if (balanceWindow) {
      const correction = await tryFetchFyAnchorCorrection(
        companyName, balanceWindow.fromDate, balanceWindow.toDateTally, fetchOptions ?? {},
      );
      if (correction) {
        fyAnchorDate = correction.anchorDate;
        fyLedgerRequest = correction.ledgerRequest;
        fyLedgerResponse = correction.ledgerResponse;
        correctedLedgers = applyFyCorrection(hierarchy.ledgers, correction.ledgers);
      }
    }

    await finalizeChartExtraction(pool, extractionId, { ...hierarchy, ledgers: correctedLedgers }, {
      groupResponse,
      ledgerResponse,
      fyAnchorDate,
      fyLedgerRequest,
      fyLedgerResponse,
    });

    const issuesByType: Record<string, number> = {};
    for (const issue of hierarchy.issues) {
      issuesByType[issue.issueType] = (issuesByType[issue.issueType] ?? 0) + 1;
    }

    return {
      extractionId,
      status: hierarchy.issues.length > 0 ? 'PARTIAL' : 'OK',
      groupCount: hierarchy.groups.length,
      ledgerCount: hierarchy.ledgers.length,
      issueCount: hierarchy.issues.length,
      issuesByType,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failChartExtraction(pool, extractionId, message, groupResponse, ledgerResponse);
    throw err;
  }
}
