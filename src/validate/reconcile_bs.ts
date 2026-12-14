import { Pool } from 'pg';
import { dayBefore } from '../extract/periods';
import {
  toCents,
  fromCents,
  getVoucherLedgerSums,
  findCoveringVoucherExtraction,
  type VoucherSum,
  type ReconcileSnapshotInput,
  type ReconcileStatus,
} from './reconcile';

/** Tally ledgers whose period movement is computed/derived, not posted from vouchers. */
export const RESERVED_LEDGER_NAMES = new Set(['Profit & Loss A/c']);

export type BsLedgerResult = 'MATCH' | 'DISCREPANCY' | 'RESERVED' | 'AMBIGUOUS';

export interface BsLedgerInput {
  chartLedgerId: number;
  name: string;
  parentGroup: string | null;
  opening: string | null;
  closing: string | null;
}

export interface BsLedgerReconciliation {
  chartLedgerId: number | null;
  ledger: string;
  parentGroup: string | null;
  opening: string;
  voucherSum: string;
  entryCount: number;
  expectedClosing: string;
  tallyClosing: string;
  result: BsLedgerResult;
  note: string | null;
}

export interface BsReconcileResult {
  status: ReconcileStatus;
  matched: number;
  discrepancies: number;
  reserved: number;
  ambiguous: number;
  ledgers: BsLedgerReconciliation[];
  note: string;
}

/** Pure comparison; voucherSums maps a trimmed ledger name to its posting-voucher sum for the period. */
export function reconcileBalanceSheetLedgers(
  ledgers: BsLedgerInput[],
  voucherSums: Map<string, VoucherSum>,
  reservedNames: Set<string> = RESERVED_LEDGER_NAMES,
): BsReconcileResult {
  const nameCounts = new Map<string, number>();
  for (const l of ledgers) nameCounts.set(l.name, (nameCounts.get(l.name) ?? 0) + 1);

  const rows: BsLedgerReconciliation[] = [];
  for (const l of ledgers) {
    if (l.closing === null) continue; // not a balance-carrying ledger
    const openingCents = l.opening === null ? 0n : toCents(l.opening);
    const v = voucherSums.get(l.name);
    const voucherCents = v ? toCents(v.sum) : 0n;
    const expectedCents = openingCents + voucherCents;
    const closingCents = toCents(l.closing);
    const duplicate = (nameCounts.get(l.name) ?? 0) > 1;

    let result: BsLedgerResult;
    let note: string | null = null;
    if (duplicate) {
      result = 'AMBIGUOUS';
      note = `"${l.name}" names more than one ledger in this chart extraction, so its voucher ` +
        'activity cannot be attributed to a single ledger. Not auto-resolved.';
    } else if (expectedCents === closingCents) {
      result = 'MATCH';
    } else if (reservedNames.has(l.name)) {
      result = 'RESERVED';
      note = "Movement is the period's net result, derived from the income and expense ledgers — " +
        'not vouchers posted to this ledger. See the Profit & Loss statement and reconciliation.';
    } else {
      result = 'DISCREPANCY';
      note = `Opening balance plus posting vouchers (${fromCents(expectedCents)}) does not equal ` +
        `Tally's closing balance (${fromCents(closingCents)}) — a difference of ` +
        `${fromCents(expectedCents - closingCents)}. A posting voucher may be missing, the opening ` +
        'balance may have changed, or a direct adjustment was made.';
    }

    rows.push({
      chartLedgerId: duplicate ? null : l.chartLedgerId,
      ledger: l.name,
      parentGroup: l.parentGroup,
      opening: fromCents(openingCents),
      voucherSum: fromCents(voucherCents),
      entryCount: v?.entryCount ?? 0,
      expectedClosing: fromCents(expectedCents),
      tallyClosing: fromCents(closingCents),
      result,
      note,
    });
  }

  const matched = rows.filter((r) => r.result === 'MATCH').length;
  const discrepancies = rows.filter((r) => r.result === 'DISCREPANCY').length;
  const reserved = rows.filter((r) => r.result === 'RESERVED').length;
  const ambiguous = rows.filter((r) => r.result === 'AMBIGUOUS').length;
  const nonZeroMatched = rows.filter(
    (r) => r.result === 'MATCH' && toCents(r.tallyClosing) !== 0n,
  ).length;

  let status: ReconcileStatus;
  let note: string;
  if (discrepancies > 0) {
    status = 'DISCREPANCY';
    note = `${discrepancies} ledger(s) do not equal their opening balance plus posting vouchers. ` +
      'A voucher may be missing, an opening balance changed, or a direct adjustment was posted.';
  } else if (nonZeroMatched === 0) {
    status = 'INSUFFICIENT';
    note = 'No balance-carrying ledger with a non-zero amount could be corroborated from vouchers.';
  } else {
    status = 'CORROBORATED';
    note = `${nonZeroMatched} ledger(s) equal their opening balance plus the posting vouchers dated ` +
      'inside the period. This is independent evidence that the stored balances are explained by ' +
      'recorded transactions — not proof. Reserved ledgers (Profit & Loss A/c), ambiguous names, ' +
      'inventory (Closing Stock) and group totals are not ledger-reconcilable.';
  }

  return { status, matched, discrepancies, reserved, ambiguous, ledgers: rows, note };
}

export interface BsReconcileReport extends BsReconcileResult {
  reportType: 'BALANCE_SHEET';
  snapshotId: number;
  fromDate: string;
  toDate: string;
  /** The exact chart extraction whose balance period matches the snapshot's. Null when none existed. */
  chartExtractionId: number | null;
  chartBalanceFromDate: string | null;
  chartBalanceToDate: string | null;
  chartStatus: string | null;
  voucherExtractionId: number | null;
  voucherPeriodCheck: string | null;
  vouchersUsed: number;
}

function insufficient(
  snapshot: ReconcileSnapshotInput,
  note: string,
  chart: { id: number; from: string; to: string; status: string } | null,
  voucherExtractionId: number | null,
): BsReconcileReport {
  return {
    reportType: 'BALANCE_SHEET',
    snapshotId: snapshot.id,
    fromDate: snapshot.fromDate,
    toDate: snapshot.toDate,
    status: 'INSUFFICIENT',
    matched: 0, discrepancies: 0, reserved: 0, ambiguous: 0, ledgers: [],
    note,
    chartExtractionId: chart?.id ?? null,
    chartBalanceFromDate: chart?.from ?? null,
    chartBalanceToDate: chart?.to ?? null,
    chartStatus: chart?.status ?? null,
    voucherExtractionId,
    voucherPeriodCheck: null,
    vouchersUsed: 0,
  };
}

/** Snapshot identity is passed in by the caller; never re-resolved by company/date. Read-only. */
export async function reconcileBalanceSheetSnapshot(
  pool: Pool,
  snapshot: ReconcileSnapshotInput,
): Promise<BsReconcileReport> {
  const { companyName, fromDate, toDate } = snapshot;

  // prefer OK over PARTIAL, then a chart matching the snapshot's own from_date, then most recent
  const ce = await pool.query<{
    id: number; balance_from_date: string; balance_to_date: string; status: string;
    fy_anchor_date: string | null;
  }>(
    `SELECT ce.id,
            ce.balance_from_date::text AS balance_from_date,
            ce.balance_to_date::text   AS balance_to_date,
            ce.status, ce.fy_anchor_date::text AS fy_anchor_date
       FROM chart_extractions ce
       JOIN companies c ON c.id = ce.company_id
      WHERE c.tally_name = $1
        AND ce.balance_to_date = $2
        AND ce.status IN ('OK', 'PARTIAL')
      ORDER BY (ce.status = 'OK') DESC,
               (ce.balance_from_date = $3) DESC,
               ce.fetched_at DESC, ce.id DESC
      LIMIT 1`,
    [companyName, toDate, fromDate],
  );
  if (ce.rows.length === 0) {
    return insufficient(
      snapshot,
      `No Chart of Accounts extraction as of ${toDate} for "${companyName}". ` +
        'Extract this Balance Sheet (which now also captures the chart automatically), or run a ' +
        'Chart of Accounts extraction, for this as-of date.',
      null,
      null,
    );
  }
  const chart = {
    id: ce.rows[0].id,
    from: ce.rows[0].balance_from_date,
    to: ce.rows[0].balance_to_date,
    status: ce.rows[0].status,
    fyAnchorDate: ce.rows[0].fy_anchor_date,
  };

  const vx = await findCoveringVoucherExtraction(pool, companyName, chart.from, chart.to);
  if (vx === null) {
    return insufficient(
      snapshot,
      `No OK voucher extraction covering ${chart.from} to ${chart.to} for "${companyName}". ` +
        'Extract vouchers for a range that includes these dates, then reconcile again.',
      chart,
      null,
    );
  }

  const led = await pool.query<{
    id: number; name: string; parent_group: string | null; opening: string | null; closing: string | null;
    fy_opening: string | null; fy_closing: string | null;
  }>(
    `SELECT cl.id,
            cl.name,
            cg.name AS parent_group,
            cl.opening_balance::text AS opening,
            cl.closing_balance::text AS closing,
            cl.fy_opening_balance::text AS fy_opening,
            cl.fy_closing_balance::text AS fy_closing
       FROM chart_ledgers cl
       LEFT JOIN chart_groups cg
         ON cg.extraction_id = cl.extraction_id AND cg.guid = cl.parent_group_guid
      WHERE cl.extraction_id = $1 AND cl.closing_balance IS NOT NULL
      ORDER BY cg.name NULLS FIRST, cl.name`,
    [chart.id],
  );

  const voucherSums = await getVoucherLedgerSums(pool, vx.id, chart.from, chart.to);
  const used = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM vouchers
      WHERE extraction_id = $1 AND affects_accounts = TRUE
        AND voucher_date BETWEEN $2 AND $3`,
    [vx.id, chart.from, chart.to],
  );

  // Tally's opening_balance/closing_balance are silently wrong unless the chart was FY-anchored — see chart_fy_correction.ts.
  let gapSums: Map<string, VoucherSum> | null = null;
  if (chart.fyAnchorDate != null) {
    if (chart.fyAnchorDate === chart.from) {
      gapSums = new Map();
    } else {
      const gapVx = await findCoveringVoucherExtraction(pool, companyName, chart.fyAnchorDate, dayBefore(chart.from));
      gapSums = gapVx ? await getVoucherLedgerSums(pool, gapVx.id, chart.fyAnchorDate, dayBefore(chart.from)) : null;
    }
  }

  const result = reconcileBalanceSheetLedgers(
    led.rows.map((r) => {
      if (gapSums !== null && r.fy_opening != null && r.fy_closing != null) {
        const gap = gapSums.get(r.name);
        return {
          chartLedgerId: r.id,
          name: r.name,
          parentGroup: r.parent_group,
          opening: fromCents(toCents(r.fy_opening) + (gap ? toCents(gap.sum) : 0n)),
          closing: r.fy_closing,
        };
      }
      return {
        chartLedgerId: r.id,
        name: r.name,
        parentGroup: r.parent_group,
        opening: r.opening,
        closing: r.closing,
      };
    }),
    voucherSums,
  );

  return {
    ...result,
    reportType: 'BALANCE_SHEET',
    snapshotId: snapshot.id,
    fromDate,
    toDate,
    chartExtractionId: chart.id,
    chartBalanceFromDate: chart.from,
    chartBalanceToDate: chart.to,
    chartStatus: chart.status,
    voucherExtractionId: vx.id,
    voucherPeriodCheck: vx.periodCheck,
    vouchersUsed: Number(used.rows[0]?.n ?? 0),
  };
}

export type ChartLedgerBalanceResult =
  | {
      status: 'FOUND';
      chartExtractionId: number;
      chartLedgerId: number;
      /** The actual ledger name vouchers post under — differs from the name passed in only when
       *  that name was a single-ledger GROUP, resolved via resolvedFromGroup below. */
      ledgerName: string;
      parentGroup: string | null;
      opening: string;
      closing: string;
      /** The chart's own balance window — the real voucher window for this ledger, never the snapshot's own dates. */
      voucherFromDate: string;
      voucherToDate: string;
      /** Set when the name passed in was a GROUP (e.g. Tally's built-in "Cash-in-Hand") that
       *  contains exactly one ledger — resolved to that ledger transparently, never guessed when
       *  more than one ledger is inside. Holds the original group name. */
      resolvedFromGroup?: string;
    }
  | { status: 'NO_CHART' }
  | { status: 'NOT_FOUND' }   // name absent from the resolved chart entirely — not a ledger, not a group
  | { status: 'AMBIGUOUS' }   // name matches more than one ledger row in this chart — never guessed
  // name is a GROUP (e.g. a Tally detail line that's really a sub-group rollup, not a leaf ledger)
  // containing zero or more than one ledger — never guessed which one to diff.
  | { status: 'GROUP_AMBIGUOUS'; ledgerNames: string[] };

/**
 * Single-ledger counterpart to reconcileBalanceSheetSnapshot's bulk chart-selection + FY-anchor-gap
 * logic above (chart selection: lines ~181-195; gap correction: lines ~253-282) — for the on-demand
 * live voucher-diff feature, which only ever needs one ledger at a time.
 *
 * Deliberately NOT shared with reconcileBalanceSheetSnapshot: that function fetches every ledger in
 * one bulk query for performance, and its existing tests pin down exact query counts/sequences.
 * Turning that into N per-ledger queries would break those assertions for no benefit here. The
 * chart-selection SQL is kept byte-for-byte identical between the two locations instead — if the
 * selection rule ever changes, update both; this function's own tests (tests/validate/reconcile_bs.test.ts)
 * cover the same scenarios independently, so any drift between the two is caught by either suite.
 */
export async function getChartLedgerBalance(
  pool: Pool,
  companyName: string,
  fromDate: string,
  toDate: string,
  ledgerName: string,
): Promise<ChartLedgerBalanceResult> {
  const ce = await pool.query<{
    id: number; balance_from_date: string; balance_to_date: string; status: string;
    fy_anchor_date: string | null;
  }>(
    `SELECT ce.id,
            ce.balance_from_date::text AS balance_from_date,
            ce.balance_to_date::text   AS balance_to_date,
            ce.status, ce.fy_anchor_date::text AS fy_anchor_date
       FROM chart_extractions ce
       JOIN companies c ON c.id = ce.company_id
      WHERE c.tally_name = $1
        AND ce.balance_to_date = $2
        AND ce.status IN ('OK', 'PARTIAL')
      ORDER BY (ce.status = 'OK') DESC,
               (ce.balance_from_date = $3) DESC,
               ce.fetched_at DESC, ce.id DESC
      LIMIT 1`,
    [companyName, toDate, fromDate],
  );
  if (ce.rows.length === 0) return { status: 'NO_CHART' };
  const chart = {
    id: ce.rows[0].id,
    from: ce.rows[0].balance_from_date,
    to: ce.rows[0].balance_to_date,
    fyAnchorDate: ce.rows[0].fy_anchor_date,
  };

  type LedgerRow = {
    id: number; name: string; parent_group: string | null; opening: string | null; closing: string | null;
    fy_opening: string | null; fy_closing: string | null;
  };
  const LEDGER_SELECT = `SELECT cl.id,
            cl.name,
            cg.name AS parent_group,
            cl.opening_balance::text AS opening,
            cl.closing_balance::text AS closing,
            cl.fy_opening_balance::text AS fy_opening,
            cl.fy_closing_balance::text AS fy_closing
       FROM chart_ledgers cl
       LEFT JOIN chart_groups cg
         ON cg.extraction_id = cl.extraction_id AND cg.guid = cl.parent_group_guid`;

  let led = await pool.query<LedgerRow>(
    `${LEDGER_SELECT} WHERE cl.extraction_id = $1 AND cl.closing_balance IS NOT NULL AND cl.name = $2`,
    [chart.id, ledgerName],
  );

  let resolvedFromGroup: string | undefined;
  let targetLedgerName = ledgerName;

  if (led.rows.length === 0) {
    // Not a ledger by this name — a Validation/Balance Sheet detail line can also be a GROUP
    // rollup (e.g. Tally's own built-in "Cash-in-Hand" group, often containing just one ledger
    // like "Cash"). Resolve transparently only when the group contains exactly one ledger —
    // otherwise there's a real choice to make, and this never guesses which ledger is meant.
    const grp = await pool.query<{ guid: string }>(
      `SELECT guid FROM chart_groups WHERE extraction_id = $1 AND name = $2`,
      [chart.id, ledgerName],
    );
    if (grp.rows.length !== 1) return { status: 'NOT_FOUND' };

    const children = await pool.query<LedgerRow>(
      `${LEDGER_SELECT} WHERE cl.extraction_id = $1 AND cl.closing_balance IS NOT NULL AND cl.parent_group_guid = $2`,
      [chart.id, grp.rows[0].guid],
    );
    if (children.rows.length !== 1) {
      return { status: 'GROUP_AMBIGUOUS', ledgerNames: children.rows.map((c) => c.name) };
    }
    led = children;
    resolvedFromGroup = ledgerName;
    targetLedgerName = children.rows[0].name;
  }
  if (led.rows.length > 1) return { status: 'AMBIGUOUS' };
  const r = led.rows[0];

  let gapSums: Map<string, VoucherSum> | null = null;
  if (chart.fyAnchorDate != null) {
    if (chart.fyAnchorDate === chart.from) {
      gapSums = new Map();
    } else {
      const gapVx = await findCoveringVoucherExtraction(pool, companyName, chart.fyAnchorDate, dayBefore(chart.from));
      gapSums = gapVx ? await getVoucherLedgerSums(pool, gapVx.id, chart.fyAnchorDate, dayBefore(chart.from)) : null;
    }
  }

  let opening: string;
  let closing: string;
  if (gapSums !== null && r.fy_opening != null && r.fy_closing != null) {
    const gap = gapSums.get(targetLedgerName);
    opening = fromCents(toCents(r.fy_opening) + (gap ? toCents(gap.sum) : 0n));
    closing = r.fy_closing;
  } else {
    opening = r.opening ?? '0.00';
    closing = r.closing as string; // non-null guaranteed by the WHERE clause above
  }

  return {
    status: 'FOUND',
    chartExtractionId: chart.id,
    chartLedgerId: r.id,
    ledgerName: targetLedgerName,
    parentGroup: r.parent_group,
    opening,
    closing,
    voucherFromDate: chart.from,
    voucherToDate: chart.to,
    ...(resolvedFromGroup !== undefined ? { resolvedFromGroup } : {}),
  };
}
