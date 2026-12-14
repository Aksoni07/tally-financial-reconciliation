import { FetchReportOptions, postRawRequest } from '../tally/client';
import { buildVoucherCollectionRequest, buildVoucherTypesRequest } from '../tally/requests';
import { parseVouchers, parseVoucherTypes } from '../tally/voucher_parser';
import { affectsAccounts } from '../extract/voucher_classify';
import { toTallyDate } from '../extract/periods';
import { toCents, fromCents } from './reconcile';

export interface LiveVoucherLedgerEntry {
  guid:          string;
  voucherDate:   string;
  voucherType:   string;
  voucherNumber: string | null;
  /* Sum of this voucher's entries against the target ledger, plain decimal */
  amount:        string;
}


export async function fetchLiveVouchersForLedger(
  ledgerName: string,
  fromDate: string,
  toDate: string,
  fetchOptions: FetchReportOptions,
): Promise<LiveVoucherLedgerEntry[]> {
  const fromTally = toTallyDate(fromDate);
  const toTally = toTallyDate(toDate);

  const [voucherRaw, typesRaw] = await Promise.all([
    postRawRequest(buildVoucherCollectionRequest(fromTally, toTally), fetchOptions),
    postRawRequest(buildVoucherTypesRequest(), fetchOptions),
  ]);

  const vouchers = parseVouchers(voucherRaw.rawResponse);
  const parentTypes = parseVoucherTypes(typesRaw.rawResponse);

  const out: LiveVoucherLedgerEntry[] = [];
  for (const v of vouchers) {
    const parentType = parentTypes.get(v.voucherType) ?? null;
    if (affectsAccounts(parentType, v.isCancelled, v.isOptional) !== true) continue;
    if (v.date < fromDate || v.date > toDate) continue;

    let cents = 0n;
    let matched = false;
    for (const e of v.entries) {
      if (e.ledgerName !== ledgerName || e.baseAmount === null) continue;
      matched = true;
      cents += toCents(e.baseAmount);
    }
    if (!matched) continue;

    out.push({
      guid: v.guid,
      voucherDate: v.date,
      voucherType: v.voucherType,
      voucherNumber: v.voucherNumber,
      amount: fromCents(cents),
    });
  }
  return out;
}
