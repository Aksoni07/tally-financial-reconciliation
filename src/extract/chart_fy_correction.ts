import { FetchReportOptions, postRawRequest } from '../tally/client';
import { buildCompanyAccountingDatesRequest, buildLedgerCollectionRequest } from '../tally/requests';
import { parseCompanyAccountingDates } from '../tally/parser';
import { parseLedgers, RawChartLedger } from '../tally/chart_parser';
import { balanceSheetActivityPeriod } from './financial_year';
import { ResolvedLedger } from './chart_hierarchy';

export interface FyAnchorCorrection {
  anchorDate: string;
  ledgerRequest: string;
  ledgerResponse: string;
  ledgers: RawChartLedger[];
}


export async function tryFetchFyAnchorCorrection(
  companyName: string,
  balanceFromDate: string,
  balanceToDateTally: string,
  fetchOptions: FetchReportOptions,
): Promise<FyAnchorCorrection | null> {
  try {
    const datesRaw = await postRawRequest(buildCompanyAccountingDatesRequest(companyName), fetchOptions);
    const dates = parseCompanyAccountingDates(datesRaw.rawResponse, companyName);
    const anchor = balanceSheetActivityPeriod(balanceFromDate, dates.startingFrom, dates.booksFrom);
    if (anchor.fromDate === balanceFromDate) return null;

    const ledgerRequest = buildLedgerCollectionRequest(anchor.fromDateTally, balanceToDateTally);
    const ledgerRaw = await postRawRequest(ledgerRequest, fetchOptions);
    return {
      anchorDate: anchor.fromDate,
      ledgerRequest,
      ledgerResponse: ledgerRaw.rawResponse,
      ledgers: parseLedgers(ledgerRaw.rawResponse),
    };
  } catch (err) {
    console.warn(
      `Chart extraction: FY-anchor correction skipped for "${companyName}": ` +
      (err instanceof Error ? err.message : String(err)),
    );
    return null;
  }
}

export function applyFyCorrection(
  ledgers: ResolvedLedger[],
  fyLedgers: RawChartLedger[],
): ResolvedLedger[] {
  const byGuid = new Map(fyLedgers.map((l) => [l.guid, l]));
  return ledgers.map((l) => {
    const fy = byGuid.get(l.guid);
    if (!fy) return l;
    return {
      ...l,
      rawFyOpening: fy.rawOpening,
      fyOpeningBalance: fy.openingBalance,
      rawFyClosing: fy.rawClosing,
      fyClosingBalance: fy.closingBalance,
    };
  });
}
