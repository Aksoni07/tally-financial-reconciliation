import { Pool } from 'pg';
import { FetchReportOptions } from '../tally/client';
import {
  toCents, fromCents, findCoveringVoucherExtraction, getStoredVoucherEntriesByGuid,
  getChartOpeningBalances, StoredVoucherLedgerEntry, LedgerResult,
} from './reconcile';
import { fetchLiveVouchersForLedger, LiveVoucherLedgerEntry } from './voucher_live';
import { getChartLedgerBalance, RESERVED_LEDGER_NAMES, BsLedgerResult } from './reconcile_bs';

export class VoucherDiffInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoucherDiffInputError';
    Object.setPrototypeOf(this, VoucherDiffInputError.prototype);
  }
}

export interface VoucherDiffEntry {
  guid:          string;
  voucherDate:   string;
  voucherType:   string;
  voucherNumber: string | null;
  amount:        string;
}

export type VoucherDiffAddedEntry = VoucherDiffEntry;
export type VoucherDiffRemovedEntry = VoucherDiffEntry;

export interface VoucherDiffChangedEntry {
  guid:          string;
  voucherDate:   string;
  voucherType:   string;
  voucherNumber: string | null;
  storedAmount:  string;
  liveAmount:    string;
}

export interface VoucherDiffResult {
  added:          VoucherDiffAddedEntry[];
  removed:        VoucherDiffRemovedEntry[];
  changed:        VoucherDiffChangedEntry[];
  unchangedCount: number;
  liveVoucherSum: string;
}

// Pure, GUID-keyed diff — no DB/Tally dependency, independently testable like reconcileLedgers.
export function diffVouchersByGuid(
  stored: Map<string, StoredVoucherLedgerEntry>,
  live: LiveVoucherLedgerEntry[],
): VoucherDiffResult {
  const liveGuids = new Set(live.map((v) => v.guid));
  const added: VoucherDiffAddedEntry[] = [];
  const changed: VoucherDiffChangedEntry[] = [];
  let unchangedCount = 0;
  let liveSumCents = 0n;

  for (const v of live) {
    liveSumCents += toCents(v.amount);
    const s = stored.get(v.guid);
    if (!s) {
      added.push({ guid: v.guid, voucherDate: v.voucherDate, voucherType: v.voucherType, voucherNumber: v.voucherNumber, amount: v.amount });
    } else if (toCents(s.amount) !== toCents(v.amount)) {
      changed.push({
        guid: v.guid, voucherDate: v.voucherDate, voucherType: v.voucherType, voucherNumber: v.voucherNumber,
        storedAmount: s.amount, liveAmount: v.amount,
      });
    } else {
      unchangedCount++;
    }
  }

  const removed: VoucherDiffRemovedEntry[] = [];
  for (const [guid, s] of stored) {
    if (!liveGuids.has(guid)) {
      removed.push({ guid, voucherDate: s.voucherDate, voucherType: s.voucherType, voucherNumber: s.voucherNumber, amount: s.amount });
    }
  }

  return { added, removed, changed, unchangedCount, liveVoucherSum: fromCents(liveSumCents) };
}

export function checkLiveConsistency(
  liveVoucherSum: string,
  tallyLiveAmount: string | null,
  openingBalance?: string | null,
): LedgerResult {
  const liveCents = toCents(liveVoucherSum);
  const openingCents = openingBalance == null ? 0n : toCents(openingBalance);
  const expectedCents = openingCents + liveCents;
  if (tallyLiveAmount === null) {
    return (liveCents === 0n || expectedCents === 0n) ? 'MATCH_EMPTY' : 'MISMATCH';
  }
  const tallyCents = toCents(tallyLiveAmount);
  return (tallyCents === liveCents || tallyCents === expectedCents) ? 'MATCH' : 'MISMATCH';
}

export interface RunLiveVoucherDiffInput {
  snapshotId:  number;
  companyName: string;
  fromDate:    string;
  toDate:      string;
  ledgerName:  string;
  tallyLiveAmount: string | null;
}

export interface LiveVoucherDiffReport extends VoucherDiffResult {
  voucherExtractionId: number;
  ledgerName:          string;
  fromDate:            string;
  toDate:              string;
  consistency:         LedgerResult;
  openingBalanceUsed:  string;
}


export async function runLiveVoucherDiff(
  pool: Pool,
  input: RunLiveVoucherDiffInput,
  fetchOptions: FetchReportOptions,
): Promise<LiveVoucherDiffReport> {
  const { snapshotId, companyName, fromDate, toDate, ledgerName, tallyLiveAmount } = input;

  const vx = await findCoveringVoucherExtraction(pool, companyName, fromDate, toDate);
  if (vx === null) {
    throw new VoucherDiffInputError(
      `No OK voucher extraction covering ${fromDate} to ${toDate} for "${companyName}". ` +
      'Run: npm run extract-vouchers with a range that includes these dates.',
    );
  }

  const stored = await getStoredVoucherEntriesByGuid(pool, vx.id, ledgerName, fromDate, toDate);
  const live = await fetchLiveVouchersForLedger(ledgerName, fromDate, toDate, fetchOptions);
  const chartOpening = await getChartOpeningBalances(pool, snapshotId, fromDate);
  const openingBalance = chartOpening?.balances.get(ledgerName) ?? null;

  const diff = diffVouchersByGuid(stored, live);
  const consistency = checkLiveConsistency(diff.liveVoucherSum, tallyLiveAmount, openingBalance);

  return {
    ...diff, consistency, voucherExtractionId: vx.id, ledgerName, fromDate, toDate,
    openingBalanceUsed: fromCents(openingBalance == null ? 0n : toCents(openingBalance)),
  };
}


export function checkLiveBsConsistency(
  openingBalance: string,
  liveVoucherSum: string,
  tallyLiveClosing: string | null,
  ledgerName: string,
): BsLedgerResult {
  const expectedCents = toCents(openingBalance) + toCents(liveVoucherSum);
  if (tallyLiveClosing === null) {
    return expectedCents === 0n ? 'MATCH' : 'DISCREPANCY';
  }
  if (expectedCents === toCents(tallyLiveClosing)) return 'MATCH';
  if (RESERVED_LEDGER_NAMES.has(ledgerName)) return 'RESERVED';
  return 'DISCREPANCY';
}

export interface RunLiveBsVoucherDiffInput {
  companyName: string;
  fromDate:    string;
  toDate:      string;
  ledgerName:  string;
  tallyLiveAmount: string | null;
}

export interface LiveBsVoucherDiffReport extends VoucherDiffResult {
  voucherExtractionId: number;
  chartExtractionId:   number;
  ledgerName:          string;
  fromDate:            string;
  toDate:              string;
  consistency:         BsLedgerResult;
  openingBalanceUsed:  string;
  resolvedFromGroup?:  string;
}


export async function runLiveBsVoucherDiff(
  pool: Pool,
  input: RunLiveBsVoucherDiffInput,
  fetchOptions: FetchReportOptions,
): Promise<LiveBsVoucherDiffReport> {
  const { companyName, fromDate, toDate, ledgerName, tallyLiveAmount } = input;

  const balance = await getChartLedgerBalance(pool, companyName, fromDate, toDate, ledgerName);
  if (balance.status === 'NO_CHART') {
    throw new VoucherDiffInputError(
      `No Chart of Accounts extraction as of ${toDate} for "${companyName}". ` +
      'Extract a Chart of Accounts (or this Balance Sheet, which now captures it automatically) for this as-of date.',
    );
  }
  if (balance.status === 'AMBIGUOUS') {
    throw new VoucherDiffInputError(
      `"${ledgerName}" names more than one ledger in the Chart of Accounts extraction as of ${toDate} — ` +
      'cannot run a voucher diff without risking merging two different ledgers\' vouchers under one name.',
    );
  }
  if (balance.status === 'GROUP_AMBIGUOUS') {
    throw new VoucherDiffInputError(
      balance.ledgerNames.length === 0
        ? `"${ledgerName}" is a group with no ledger directly inside it as of ${toDate} — there is no single ledger to diff.`
        : `"${ledgerName}" is a group containing ${balance.ledgerNames.length} ledgers ` +
          `(${balance.ledgerNames.join(', ')}) as of ${toDate} — cannot run a voucher diff without picking one.`,
    );
  }
  if (balance.status === 'NOT_FOUND') {
    throw new VoucherDiffInputError(
      `"${ledgerName}" was not found in the Chart of Accounts extraction as of ${toDate} for "${companyName}".`,
    );
  }

  const { chartExtractionId, ledgerName: resolvedLedgerName, opening, voucherFromDate, voucherToDate, resolvedFromGroup } = balance;

  const vx = await findCoveringVoucherExtraction(pool, companyName, voucherFromDate, voucherToDate);
  if (vx === null) {
    throw new VoucherDiffInputError(
      `No OK voucher extraction covering ${voucherFromDate} to ${voucherToDate} for "${companyName}". ` +
      'Run: npm run extract-vouchers with a range that includes these dates.',
    );
  }

  const stored = await getStoredVoucherEntriesByGuid(pool, vx.id, resolvedLedgerName, voucherFromDate, voucherToDate);
  const live = await fetchLiveVouchersForLedger(resolvedLedgerName, voucherFromDate, voucherToDate, fetchOptions);

  const diff = diffVouchersByGuid(stored, live);
  const consistency = checkLiveBsConsistency(opening, diff.liveVoucherSum, tallyLiveAmount, resolvedLedgerName);

  return {
    ...diff, consistency, voucherExtractionId: vx.id, chartExtractionId,
    ledgerName: resolvedLedgerName, fromDate: voucherFromDate, toDate: voucherToDate, openingBalanceUsed: opening,
    ...(resolvedFromGroup !== undefined ? { resolvedFromGroup } : {}),
  };
}
