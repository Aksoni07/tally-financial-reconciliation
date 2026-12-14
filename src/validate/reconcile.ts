import { Pool } from 'pg';
import { toPlainDecimal } from '../tally/amount';
import { dayBefore } from '../extract/periods';
import { findCoveringVoucherExtraction } from '../extract/voucher_store';

export { findCoveringVoucherExtraction };

export interface DetailInput {
  parentLabel: string;
  lineLabel:   string;
  rawAmount:   string | null;
  amount:      string | null;
}

export interface ParentInput {
  lineLabel: string;
  rawAmount: string | null;
}

export interface VoucherSum {
  /** Sum of the ledger's entries, plain decimal. */
  sum:        string;
  entryCount: number;
}

export type LedgerResult = 'MATCH' | 'MATCH_EMPTY' | 'MISMATCH';

export interface LedgerReconciliation {
  ledger:       string;
  parents:      string[];
  tallyAmount:  string | null;

  openingBalance: string;
  voucherSum:   string;
  entryCount:   number;
  result:       LedgerResult;
}

export interface ParentDifference {
  parent:        string;
  parentAmount:  string | null;
  childSum:      string;
  /** childSum − parentAmount; non-zero means Tally's response is not additive. */
  difference:    string;
}

export type ReconcileStatus = 'CORROBORATED' | 'DISCREPANCY' | 'INSUFFICIENT';

export interface ReconcileResult {
  status:      ReconcileStatus;
  /** Ledgers whose non-zero Tally amount equals the voucher sum. */
  matched:     number;
  /** Ledgers blank in Tally with no voucher activity (a consistent absence). */
  matchedEmpty: number;
  mismatched:  number;
  ledgers:     LedgerReconciliation[];
  parentDifferences: ParentDifference[];
  note:        string;
}

/** Exact integer-cents arithmetic throughout this file, never Number()/parseFloat(). */
export function toCents(raw: string): bigint {
  const p = toPlainDecimal(raw);
  const neg = p.startsWith('-');
  const [i, f = ''] = (neg ? p.slice(1) : p).split('.');
  const v = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
  return neg ? -v : v;
}

export function fromCents(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

/** Pure comparison; openingBalances is added in too since a P&L ledger's Tally amount may already include a carried-in opening balance. */
export function reconcileLedgers(
  details: DetailInput[],
  parents: ParentInput[],
  voucherSums: Map<string, VoucherSum>,
  openingBalances?: Map<string, string> | null,
): ReconcileResult {
  const byName = new Map<string, DetailInput[]>();
  for (const d of details) {
    const g = byName.get(d.lineLabel);
    if (g) g.push(d); else byName.set(d.lineLabel, [d]);
  }

  const ledgers: LedgerReconciliation[] = [];
  for (const [name, group] of byName) {
    const present = group.filter((d) => d.amount !== null);
    const tallyCents = present.reduce((s, d) => s + toCents(d.amount as string), 0n);
    const tallyAmount = present.length === 0 ? null : fromCents(tallyCents);
    const v = voucherSums.get(name);
    const voucherCents = v ? toCents(v.sum) : 0n;
    const openingRaw = openingBalances?.get(name) ?? null;
    const openingCents = openingRaw === null ? 0n : toCents(openingRaw);
    const expectedCents = openingCents + voucherCents;

    let result: LedgerResult;
    if (tallyAmount === null) {

      result = (voucherCents === 0n || expectedCents === 0n) ? 'MATCH_EMPTY' : 'MISMATCH';
    } else {

      result = (tallyCents === voucherCents || tallyCents === expectedCents) ? 'MATCH' : 'MISMATCH';
    }
    ledgers.push({
      ledger: name,
      parents: [...new Set(group.map((d) => d.parentLabel))],
      tallyAmount,
      openingBalance: fromCents(openingCents),
      voucherSum: fromCents(voucherCents),
      entryCount: v?.entryCount ?? 0,
      result,
    });
  }

  // parents are checked only against the sum of their own children, never against vouchers, since group membership of extra ledgers is unknown
  const parentDifferences: ParentDifference[] = [];
  for (const p of parents) {
    const kids = details.filter((d) => d.parentLabel === p.lineLabel);
    if (kids.length === 0 || p.rawAmount === null) continue;
    const childSum = kids
      .filter((d) => d.amount !== null)
      .reduce((s, d) => s + toCents(d.amount as string), 0n);
    const diff = childSum - toCents(p.rawAmount);
    if (diff !== 0n) {
      parentDifferences.push({
        parent: p.lineLabel, parentAmount: p.rawAmount,
        childSum: fromCents(childSum), difference: fromCents(diff),
      });
    }
  }

  const matched = ledgers.filter((l) => l.result === 'MATCH').length;
  const matchedEmpty = ledgers.filter((l) => l.result === 'MATCH_EMPTY').length;
  const mismatched = ledgers.filter((l) => l.result === 'MISMATCH').length;
  const nonZeroMatched = ledgers.filter(
    (l) => l.result === 'MATCH' && l.tallyAmount !== null && toCents(l.tallyAmount) !== 0n,
  ).length;

  const openingNote = openingBalances && openingBalances.size > 0
    ? ' Each ledger\'s opening balance from the matching Chart of Accounts extraction is included in ' +
      'this comparison (opening + voucher sum, the same rule reconciling a Balance Sheet already uses).'
    : '';

  let status: ReconcileStatus;
  let note: string;
  if (mismatched > 0) {
    status = 'DISCREPANCY';
    note = `${mismatched} ledger(s) differ from the voucher totals. Either the P&L does not cover the ` +
      'requested dates, the vouchers are incomplete, or Tally reports the ledger differently.' + openingNote;
  } else if (nonZeroMatched === 0) {
    status = 'INSUFFICIENT';
    note = 'No ledger with a non-zero amount was available to compare, so nothing was corroborated.';
  } else {
    status = 'CORROBORATED';
    note = `${nonZeroMatched} ledger(s) with non-zero amounts equal the sum of the posting vouchers ` +
      'dated inside the requested range. This is independent evidence that the P&L ledger figures ' +
      'cover that range. Blank lines and parent totals are not covered.' + openingNote;
  }

  return { status, matched, matchedEmpty, mismatched, ledgers, parentDifferences, note };
}

export class ReconcileInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReconcileInputError';
    Object.setPrototypeOf(this, ReconcileInputError.prototype);
  }
}

export interface ReconcileReport extends ReconcileResult {
  snapshotId:         number;
  voucherExtractionId: number;
  fromDate:           string;
  toDate:             string;
  vouchersUsed:       number;
  voucherPeriodCheck: string | null;
  nonPostingInRange: { voucherType: string; count: number }[];
  unknownTypeInRange: number;
  unbalancedInRange: number;
  openingBalanceChartExtractionId: number | null;
}

/** Opens from the chart's own balance_from_date (Tally reports 0 elsewhere) or, failing that, from a verified FY-anchored correction with the gap covered by vouchers; null when neither applies. */
export async function getChartOpeningBalances(
  pool: Pool,
  snapshotId: number,
  fromDate: string,
): Promise<{ chartExtractionId: number; balances: Map<string, string> } | null> {
  const ce = await pool.query<{
    id: number; balance_from_date: string; fy_anchor_date: string | null; company_name: string;
  }>(
    `SELECT ce.id, ce.balance_from_date::text AS balance_from_date,
            ce.fy_anchor_date::text AS fy_anchor_date, c.tally_name AS company_name
       FROM chart_extractions ce
       JOIN report_snapshots rs ON rs.chart_extraction_id = ce.id
       JOIN companies c ON c.id = ce.company_id
      WHERE rs.id = $1 AND ce.status IN ('OK', 'PARTIAL')`,
    [snapshotId],
  );
  if (ce.rows.length === 0) return null;
  const {
    id: chartExtractionId, balance_from_date: balanceFromDate,
    fy_anchor_date: fyAnchorDate, company_name: companyName,
  } = ce.rows[0];

  // fromDate matching balance_from_date doesn't by itself prove the window was FY-anchored
  const windowConfirmedFyAnchored = fyAnchorDate == null || fyAnchorDate === balanceFromDate;
  if (balanceFromDate === fromDate && windowConfirmedFyAnchored) {
    const sums = await pool.query<{ name: string; s: string }>(
      `SELECT name, SUM(opening_balance)::text AS s
         FROM chart_ledgers
        WHERE extraction_id = $1 AND opening_balance IS NOT NULL
        GROUP BY name`,
      [chartExtractionId],
    );
    const balances = new Map<string, string>();
    for (const r of sums.rows) balances.set(r.name, r.s);
    return { chartExtractionId, balances };
  }

  if (fyAnchorDate == null || fromDate < fyAnchorDate) return null;

  const fySums = await pool.query<{ name: string; s: string }>(
    `SELECT name, SUM(fy_opening_balance)::text AS s
       FROM chart_ledgers
      WHERE extraction_id = $1 AND fy_opening_balance IS NOT NULL
      GROUP BY name`,
    [chartExtractionId],
  );
  if (fySums.rows.length === 0) return null;

  let gapSums = new Map<string, VoucherSum>();
  if (fromDate !== fyAnchorDate) {
    const gapVx = await findCoveringVoucherExtraction(pool, companyName, fyAnchorDate, dayBefore(fromDate));
    if (gapVx === null) return null; // cannot verify the gap — abstain, never guess
    gapSums = await getVoucherLedgerSums(pool, gapVx.id, fyAnchorDate, dayBefore(fromDate));
  }

  const balances = new Map<string, string>();
  for (const r of fySums.rows) {
    const gap = gapSums.get(r.name);
    balances.set(r.name, fromCents(toCents(r.s) + (gap ? toCents(gap.sum) : 0n)));
  }
  return { chartExtractionId, balances };
}

/** Already-validated snapshot identity, so no later query can substitute a different snapshot. */
export interface ReconcileSnapshotInput {
  id: number;
  companyName: string;
  fromDate: string;
  toDate: string;
}

/** Sum of each posting ledger's entries dated inside [fromDate, toDate] for one voucher extraction. */
export async function getVoucherLedgerSums(
  pool: Pool,
  voucherExtractionId: number,
  fromDate: string,
  toDate: string,
): Promise<Map<string, VoucherSum>> {
  const sums = await pool.query<{ ledger_name: string; s: string; n: string }>(
    `SELECT e.ledger_name, SUM(e.amount)::text AS s, COUNT(*)::text AS n
       FROM voucher_ledger_entries e
       JOIN vouchers v ON v.id = e.voucher_id
      WHERE v.extraction_id = $1
        AND v.affects_accounts = TRUE
        AND v.voucher_date BETWEEN $2 AND $3
        AND e.amount IS NOT NULL
      GROUP BY e.ledger_name`,
    [voucherExtractionId, fromDate, toDate],
  );
  const voucherSums = new Map<string, VoucherSum>();
  for (const r of sums.rows) voucherSums.set(r.ledger_name, { sum: r.s, entryCount: Number(r.n) });
  return voucherSums;
}

export interface PnlLedgerVoucherEntry {
  voucherId:           number;
  voucherExtractionId: number;
  voucherDate:         string;
  voucherType:         string;
  voucherNumber:       string | null;
  narration:           string | null;
  isCancelled:         boolean;
  isOptional:          boolean;
  entriesBalance:      boolean;
  entryOrder:          number;
  rawLedgerName:       string;
  amount:              string;
  isDeemedPositive:    boolean | null;
}

export interface PnlLedgerVouchersResult {
  voucherExtractionId: number;
  ledgerName:          string;
  fromDate:            string;
  toDate:              string;
  total:               number;
  /** Sum of every matching entry — equals the ledger row's voucherSum. */
  totalAmount:         string;
  entries:             PnlLedgerVoucherEntry[];
}

/** Same filter as getVoucherLedgerSums, restricted to one ledger_name, so totals always reconcile. */
export async function getPnlLedgerVouchers(
  pool: Pool,
  voucherExtractionId: number,
  ledgerName: string,
  fromDate: string,
  toDate: string,
  limit: number,
  offset: number,
): Promise<PnlLedgerVouchersResult> {
  const totals = await pool.query<{ n: string; s: string }>(
    `SELECT COUNT(*)::text AS n, COALESCE(SUM(e.amount), 0)::text AS s
       FROM voucher_ledger_entries e
       JOIN vouchers v ON v.id = e.voucher_id
      WHERE v.extraction_id = $1
        AND v.affects_accounts = TRUE
        AND v.voucher_date BETWEEN $2 AND $3
        AND e.amount IS NOT NULL
        AND e.ledger_name = $4`,
    [voucherExtractionId, fromDate, toDate, ledgerName],
  );

  const rows = await pool.query<{
    voucher_id: number; extraction_id: number; voucher_date: string; voucher_type: string;
    voucher_number: string | null; narration: string | null; is_cancelled: boolean;
    is_optional: boolean; entries_balance: boolean; entry_order: number;
    raw_ledger_name: string; amount: string; is_deemed_positive: boolean | null;
  }>(
    `SELECT v.id AS voucher_id, v.extraction_id, v.voucher_date::text AS voucher_date,
            v.voucher_type, v.voucher_number, v.narration, v.is_cancelled, v.is_optional,
            v.entries_balance, e.entry_order, e.raw_ledger_name, e.amount::text AS amount,
            e.is_deemed_positive
       FROM voucher_ledger_entries e
       JOIN vouchers v ON v.id = e.voucher_id
      WHERE v.extraction_id = $1
        AND v.affects_accounts = TRUE
        AND v.voucher_date BETWEEN $2 AND $3
        AND e.amount IS NOT NULL
        AND e.ledger_name = $4
      ORDER BY v.voucher_date, v.id, e.entry_order
      LIMIT $5 OFFSET $6`,
    [voucherExtractionId, fromDate, toDate, ledgerName, limit, offset],
  );

  return {
    voucherExtractionId,
    ledgerName,
    fromDate,
    toDate,
    total: Number(totals.rows[0]?.n ?? 0),
    totalAmount: toPlainDecimal(totals.rows[0]?.s ?? '0'),
    entries: rows.rows.map((r) => ({
      voucherId: r.voucher_id,
      voucherExtractionId: r.extraction_id,
      voucherDate: r.voucher_date,
      voucherType: r.voucher_type,
      voucherNumber: r.voucher_number,
      narration: r.narration,
      isCancelled: r.is_cancelled,
      isOptional: r.is_optional,
      entriesBalance: r.entries_balance,
      entryOrder: r.entry_order,
      rawLedgerName: r.raw_ledger_name,
      amount: toPlainDecimal(r.amount),
      isDeemedPositive: r.is_deemed_positive,
    })),
  };
}

export interface StoredVoucherLedgerEntry {
  guid:          string;
  voucherDate:   string;
  voucherType:   string;
  voucherNumber: string | null;
  // Sum of this voucher's entries against the ledger, plain decimal.
  amount:        string;
}


export async function getStoredVoucherEntriesByGuid(
  pool: Pool,
  voucherExtractionId: number,
  ledgerName: string,
  fromDate: string,
  toDate: string,
): Promise<Map<string, StoredVoucherLedgerEntry>> {
  const rows = await pool.query<{
    guid: string; voucher_date: string; voucher_type: string; voucher_number: string | null; s: string;
  }>(
    `SELECT v.guid, v.voucher_date::text AS voucher_date, v.voucher_type, v.voucher_number,
            SUM(e.amount)::text AS s
       FROM voucher_ledger_entries e
       JOIN vouchers v ON v.id = e.voucher_id
      WHERE v.extraction_id = $1
        AND v.affects_accounts = TRUE
        AND v.voucher_date BETWEEN $2 AND $3
        AND e.amount IS NOT NULL
        AND e.ledger_name = $4
      GROUP BY v.guid, v.voucher_date, v.voucher_type, v.voucher_number`,
    [voucherExtractionId, fromDate, toDate, ledgerName],
  );
  const out = new Map<string, StoredVoucherLedgerEntry>();
  for (const r of rows.rows) {
    out.set(r.guid, {
      guid: r.guid,
      voucherDate: r.voucher_date,
      voucherType: r.voucher_type,
      voucherNumber: r.voucher_number,
      amount: toPlainDecimal(r.s),
    });
  }
  return out;
}

/** Detail and summary lines are always read by the caller-selected snapshot's exact id, never re-resolved. */
export async function reconcileSnapshot(
  pool: Pool,
  snapshot: ReconcileSnapshotInput,
): Promise<ReconcileReport> {
  const { id: snapshotId, companyName, fromDate, toDate } = snapshot;

  const vx = await findCoveringVoucherExtraction(pool, companyName, fromDate, toDate);
  if (vx === null) {
    throw new ReconcileInputError(
      `No OK voucher extraction covering ${fromDate} to ${toDate} for "${companyName}". ` +
      'Run: npm run extract-vouchers with a range that includes these dates.',
    );
  }
  const voucherExtractionId = vx.id;

  const det = await pool.query<{ parent_label: string; line_label: string; raw_amount: string | null; amount: string | null }>(
    `SELECT parent_label, line_label, raw_amount, amount::text AS amount
       FROM report_detail_lines WHERE snapshot_id = $1 ORDER BY detail_order`,
    [snapshotId],
  );
  if (det.rows.length === 0) {
    throw new ReconcileInputError(
      `Snapshot #${snapshotId} has no P&L detail lines. ` +
      'Run: npm run extract -- --report pl --detail yes with the same dates.',
    );
  }
  const par = await pool.query<{ line_label: string; raw_amount: string | null }>(
    `SELECT line_label, raw_amount FROM report_lines WHERE snapshot_id = $1 ORDER BY line_order`,
    [snapshotId],
  );
  const voucherSums = await getVoucherLedgerSums(pool, voucherExtractionId, fromDate, toDate);
  const chartOpening = await getChartOpeningBalances(pool, snapshotId, fromDate);

  const used = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM vouchers
      WHERE extraction_id = $1 AND affects_accounts = TRUE
        AND voucher_date BETWEEN $2 AND $3`,
    [voucherExtractionId, fromDate, toDate],
  );

  const nonPosting = await pool.query<{ voucher_type: string; n: string }>(
    `SELECT voucher_type, COUNT(*)::text AS n FROM vouchers
      WHERE extraction_id = $1 AND affects_accounts = FALSE
        AND voucher_date BETWEEN $2 AND $3
      GROUP BY voucher_type ORDER BY voucher_type`,
    [voucherExtractionId, fromDate, toDate],
  );
  const flags = await pool.query<{ unknown: string; unbalanced: string }>(
    `SELECT COUNT(*) FILTER (WHERE affects_accounts IS NULL)::text AS unknown,
            COUNT(*) FILTER (WHERE affects_accounts = TRUE AND NOT entries_balance)::text AS unbalanced
       FROM vouchers
      WHERE extraction_id = $1 AND voucher_date BETWEEN $2 AND $3`,
    [voucherExtractionId, fromDate, toDate],
  );

  const result = reconcileLedgers(
    det.rows.map((r) => ({ parentLabel: r.parent_label, lineLabel: r.line_label, rawAmount: r.raw_amount, amount: r.amount })),
    par.rows.map((r) => ({ lineLabel: r.line_label, rawAmount: r.raw_amount })),
    voucherSums,
    chartOpening?.balances,
  );

  return {
    ...result,
    snapshotId,
    voucherExtractionId,
    fromDate,
    toDate,
    vouchersUsed: Number(used.rows[0]?.n ?? 0),
    voucherPeriodCheck: vx.periodCheck,
    nonPostingInRange: nonPosting.rows.map((r) => ({ voucherType: r.voucher_type, count: Number(r.n) })),
    unknownTypeInRange: Number(flags.rows[0]?.unknown ?? 0),
    unbalancedInRange: Number(flags.rows[0]?.unbalanced ?? 0),
    openingBalanceChartExtractionId: chartOpening?.chartExtractionId ?? null,
  };
}

/** Legacy CLI path: resolves the latest eligible snapshot by company/period. The API has an explicit id instead. */
export async function reconcileReport(
  pool: Pool,
  companyName: string,
  fromDate: string,
  toDate: string,
): Promise<ReconcileReport> {
  const snap = await pool.query<{ id: number }>(
    `SELECT rs.id
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      WHERE c.tally_name = $1 AND rs.report_type = 'PROFIT_AND_LOSS'
        AND rs.from_date = $2 AND rs.to_date = $3 AND rs.status = 'OK'
        AND EXISTS (SELECT 1 FROM report_detail_lines d WHERE d.snapshot_id = rs.id)
      ORDER BY rs.fetched_at DESC, rs.id DESC
      LIMIT 1`,
    [companyName, fromDate, toDate],
  );
  if (snap.rows.length === 0) {
    throw new ReconcileInputError(
      `No OK P&L snapshot with detail lines for "${companyName}", ${fromDate} to ${toDate}. ` +
      'Run: npm run extract -- --report pl --detail yes with the same dates.',
    );
  }
  return reconcileSnapshot(pool, { id: snap.rows[0].id, companyName, fromDate, toDate });
}
