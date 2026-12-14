import { RawReportLine } from '../tally/types';
import { normalizeDecimal } from '../validate/compare';
import { ReportType } from './store';

export type PeriodStatus = 'UNVERIFIED' | 'SUSPECT';

export interface AmountSummary {
  total:   number;
  /** A genuine 0.00 counts as numeric, not blank. */
  numeric: number;
  /** Blank means the amount element was empty — never coerced to zero. */
  blank:   number;
}

export function summarizeAmounts(lines: RawReportLine[]): AmountSummary {
  const numeric = lines.filter((l) => l.rawAmount !== null).length;
  return { total: lines.length, numeric, blank: lines.length - numeric };
}

export function isNoData(lines: RawReportLine[]): boolean {
  return summarizeAmounts(lines).numeric === 0;
}

/** True only when some section total is non-zero; detail-line-only amounts (e.g. stock valuations) don't prove activity. */
export function hasSectionTotalActivity(lines: RawReportLine[]): boolean {
  return lines.some(
    (l) => l.isGroupTotal && l.rawAmount !== null && normalizeDecimal(l.rawAmount) !== '0',
  );
}

export const NO_ACTIVITY_NOTE =
  'No section total has a non-zero amount; only detail lines (for example ' +
  'stock valuations) are numeric. This usually means no transactions in the ' +
  'requested period, so validation against it will be INCONCLUSIVE.';

export interface PeriodAssessment {
  periodStatus: PeriodStatus;
  periodNote:   string;
}

export function baselineAssessment(): PeriodAssessment {
  return {
    periodStatus: 'UNVERIFIED',
    periodNote:   '',
  };
}
