import { RawVoucher } from '../tally/voucher_parser';
import { toPlainDecimal } from '../tally/amount';

/** Predefined parent voucher types whose entries post to the ledgers. */
export const POSTING_PARENT_TYPES: readonly string[] = [
  'Contra', 'Credit Note', 'Debit Note', 'Journal', 'Payment',
  'Payroll', 'Purchase', 'Receipt', 'Sales',
];

/** Null when the type isn't in the master; false for a non-posting parent or a cancelled/optional voucher; true otherwise. */
export function affectsAccounts(
  parentType: string | null,
  isCancelled: boolean,
  isOptional: boolean,
): boolean | null {
  if (parentType === null) return null;
  if (isCancelled || isOptional) return false;
  return POSTING_PARENT_TYPES.includes(parentType);
}

/** True when the entries sum to exactly zero (double entry). Exact, integer cents. */
export function entriesBalance(v: RawVoucher): boolean {
  let cents = 0n;
  for (const e of v.entries) {
    if (e.baseAmount === null) continue;
    const p = toPlainDecimal(e.baseAmount);
    const neg = p.startsWith('-');
    const [i, f = ''] = (neg ? p.slice(1) : p).split('.');
    const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
    cents += neg ? -c : c;
  }
  return cents === 0n;
}

export type PeriodCheck = 'WIDER_THAN_REQUESTED' | 'ALL_WITHIN_REQUESTED' | 'EMPTY';

export interface VoucherPeriodEvidence {
  periodCheck:  PeriodCheck;
  periodNote:   string;
  total:        number;
  inRange:      number;
  outside:      number;
  observedFrom: string | null;
  observedTo:   string | null;
}

/** Dates are ISO strings, so plain comparison works. In-range doesn't prove completeness — only outside-range is flagged. */
export function assessVoucherPeriod(
  vouchers: RawVoucher[],
  fromDate: string,
  toDate: string,
): VoucherPeriodEvidence {
  const total = vouchers.length;
  if (total === 0) {
    return {
      periodCheck: 'EMPTY',
      periodNote: 'Tally returned no vouchers for the request.',
      total: 0, inRange: 0, outside: 0, observedFrom: null, observedTo: null,
    };
  }
  const dates = vouchers.map((v) => v.date).sort();
  const observedFrom = dates[0];
  const observedTo = dates[dates.length - 1];
  const inRange = vouchers.filter((v) => v.date >= fromDate && v.date <= toDate).length;
  const outside = total - inRange;

  if (outside > 0) {
    return {
      periodCheck: 'WIDER_THAN_REQUESTED',
      periodNote:
        `${outside} of ${total} vouchers are dated outside the requested range ` +
        `${fromDate} to ${toDate} (returned dates span ${observedFrom} to ${observedTo}). ` +
        'These records remain stored and flagged outside the requested period.',
      total, inRange, outside, observedFrom, observedTo,
    };
  }
  return {
    periodCheck: 'ALL_WITHIN_REQUESTED',
    periodNote:
      `All ${total} vouchers are dated inside the requested range ${fromDate} to ${toDate} ` +
      '(returned dates span ' + `${observedFrom} to ${observedTo}).`,
    total, inRange, outside: 0, observedFrom, observedTo,
  };
}
