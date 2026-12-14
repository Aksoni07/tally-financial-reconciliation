import { Pool, PoolClient } from 'pg';
import { ResolvedGroup, ResolvedLedger, IntegrityIssue } from './chart_hierarchy';
import { buildGroupTree, ChartTree } from './chart_tree';
import { dayBefore } from './periods';
import { findCoveringVoucherExtraction } from './voucher_store';

export type ChartExtractionStatus = 'PENDING' | 'OK' | 'PARTIAL' | 'ERROR';

export interface PendingChartExtractionParams {
  companyName: string;
  /** Null together with balanceToDate iff this is a Group-only extraction. */
  balanceFromDate: string | null;
  balanceToDate: string | null;
  groupRequest: string;
  /** Null when no Ledger fetch is being performed in this extraction. */
  ledgerRequest: string | null;
}

/** Upserts the company and inserts a PENDING chart_extractions row as two separate auto-committed statements. */
export async function createPendingChartExtraction(
  pool: Pool,
  params: PendingChartExtractionParams,
): Promise<number> {
  const companyResult = await pool.query<{ id: number }>(
    `INSERT INTO companies (name, tally_name)
     VALUES ($1, $1)
     ON CONFLICT (tally_name)
     DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [params.companyName],
  );
  const companyId = companyResult.rows[0].id;

  const result = await pool.query<{ id: number }>(
    `INSERT INTO chart_extractions
       (company_id, balance_from_date, balance_to_date, group_request, ledger_request)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [companyId, params.balanceFromDate, params.balanceToDate, params.groupRequest, params.ledgerRequest],
  );

  return result.rows[0].id;
}

/** Writes groups, ledgers, issues, and the final status atomically; on failure the extraction stays PENDING and the caller must call failChartExtraction. */
export async function finalizeChartExtraction(
  pool: Pool,
  extractionId: number,
  hierarchy: { groups: ResolvedGroup[]; ledgers: ResolvedLedger[]; issues: IntegrityIssue[] },
  responses: {
    groupResponse: string; ledgerResponse: string | null;
    /** Set only when the requested window didn't start on the company's true FY-start — see chart_fy_correction.ts. */
    fyAnchorDate?: string | null; fyLedgerRequest?: string | null; fyLedgerResponse?: string | null;
  },
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const g of hierarchy.groups) {
      await client.query(
        `INSERT INTO chart_groups
           (extraction_id, guid, master_id, alter_id, name, raw_name,
            parent_guid, raw_parent_name, is_root, depth)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          extractionId, g.guid, g.masterId, g.alterId, g.name, g.rawName,
          g.parentGuid, g.rawParentName, g.isRoot, g.depth,
        ],
      );
    }

    for (const l of hierarchy.ledgers) {
      await client.query(
        `INSERT INTO chart_ledgers
           (extraction_id, guid, master_id, alter_id, name, raw_name,
            parent_group_guid, raw_parent_name, is_root,
            raw_opening, opening_balance, raw_closing, closing_balance,
            raw_fy_opening, fy_opening_balance, raw_fy_closing, fy_closing_balance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          extractionId, l.guid, l.masterId, l.alterId, l.name, l.rawName,
          l.parentGroupGuid, l.rawParentName, l.isRoot,
          l.rawOpening, l.openingBalance, l.rawClosing, l.closingBalance,
          l.rawFyOpening ?? null, l.fyOpeningBalance ?? null, l.rawFyClosing ?? null, l.fyClosingBalance ?? null,
        ],
      );
    }

    for (const issue of hierarchy.issues) {
      await client.query(
        `INSERT INTO chart_integrity_issues
           (extraction_id, issue_type, subject_table, subject_guid, detail)
         VALUES ($1, $2, $3, $4, $5)`,
        [extractionId, issue.issueType, issue.subjectTable, issue.subjectGuid, issue.detail],
      );
    }

    const status: ChartExtractionStatus = hierarchy.issues.length > 0 ? 'PARTIAL' : 'OK';

    await client.query(
      `UPDATE chart_extractions
         SET group_response        = $2,
             ledger_response       = $3,
             group_count           = $4,
             ledger_count          = $5,
             integrity_issue_count = $6,
             status                = $7,
             fy_anchor_date        = $8,
             fy_ledger_request     = $9,
             fy_ledger_response    = $10
       WHERE id = $1`,
      [
        extractionId,
        responses.groupResponse,
        responses.ledgerResponse,
        hierarchy.groups.length,
        hierarchy.ledgers.length,
        hierarchy.issues.length,
        status,
        responses.fyAnchorDate ?? null,
        responses.fyLedgerRequest ?? null,
        responses.fyLedgerResponse ?? null,
      ],
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* intentionally silent */ }
    throw err;
  } finally {
    client.release();
  }
}

/** Plain auto-committed UPDATE, no transaction — called whenever extraction fails after the PENDING row exists. */
export async function failChartExtraction(
  pool: Pool,
  extractionId: number,
  errorMessage: string,
  groupResponse: string | null,
  ledgerResponse: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE chart_extractions
        SET status          = 'ERROR',
            error_message   = $2,
            group_response  = $3,
            ledger_response = $4
      WHERE id = $1`,
    [extractionId, errorMessage, groupResponse, ledgerResponse],
  );
}

/** Both queries filter on extraction_id, so a tree for one extraction never includes another's groups or ledgers, even for the same company. */
export async function getChartTree(pool: Pool, extractionId: number): Promise<ChartTree> {
  const groupRows = await pool.query<{
    id: number; guid: string; master_id: number; alter_id: number;
    name: string; raw_name: string; parent_guid: string | null;
    raw_parent_name: string; is_root: boolean; depth: number | null;
  }>(
    `SELECT id, guid, master_id, alter_id, name, raw_name,
            parent_guid, raw_parent_name, is_root, depth
       FROM chart_groups WHERE extraction_id = $1`,
    [extractionId],
  );

  const ledgerRows = await pool.query<{
    id: number; guid: string; master_id: number; alter_id: number;
    name: string; raw_name: string; parent_group_guid: string | null;
    raw_parent_name: string; is_root: boolean;
    raw_opening: string | null; opening_balance: string | null;
    raw_closing: string | null; closing_balance: string | null;
  }>(
    `SELECT id, guid, master_id, alter_id, name, raw_name,
            parent_group_guid, raw_parent_name, is_root,
            raw_opening, opening_balance::text AS opening_balance,
            raw_closing, closing_balance::text AS closing_balance
       FROM chart_ledgers WHERE extraction_id = $1`,
    [extractionId],
  );

  const groups: (ResolvedGroup & { id: number })[] = groupRows.rows.map((r) => ({
    id: r.id, guid: r.guid, masterId: r.master_id, alterId: r.alter_id,
    name: r.name, rawName: r.raw_name, parentGuid: r.parent_guid,
    rawParentName: r.raw_parent_name, isRoot: r.is_root, depth: r.depth,
  }));

  const ledgers: (ResolvedLedger & { id: number })[] = ledgerRows.rows.map((r) => ({
    id: r.id, guid: r.guid, masterId: r.master_id, alterId: r.alter_id,
    name: r.name, rawName: r.raw_name, parentGroupGuid: r.parent_group_guid,
    rawParentName: r.raw_parent_name, isRoot: r.is_root,
    rawOpening: r.raw_opening, openingBalance: r.opening_balance,
    rawClosing: r.raw_closing, closingBalance: r.closing_balance,
  }));

  return buildGroupTree(groups, ledgers);
}

export interface LedgerVoucherEntryDetail {
  entryId: number;
  entryOrder: number;
  ledgerName: string;
  rawLedgerName: string;
  rawAmount: string | null;
  amount: string | null;
  isDeemedPositive: boolean | null;
  /** From matchVoucherExtractionLedgerEntries (chart_voucher_match.ts) — carries the historical-name caveat for a MATCHED entry. */
  matchNote: string;
}

export interface LedgerVoucherRow {
  voucherId: number;
  voucherExtractionId: number;
  voucherDate: string;
  voucherType: string;
  voucherNumber: string | null;
  narration: string | null;
  isCancelled: boolean;
  isOptional: boolean;
  affectsAccounts: boolean | null;
  entriesBalance: boolean;
  /** Other ledger(s) on this voucher (raw names, excluding the matched ledger); one row per matched entry, never fanned out per contra. */
  contraLedgers: string[];
  entry: LedgerVoucherEntryDetail;
}

export interface LedgerVouchersResult {
  chartLedgerId: number;
  chartLedgerGuid: string;
  chartLedgerName: string;
  chartExtractionId: number;
  companyId: number;
  companyName: string;
  /** Report window when reached via snapshot drilldown, otherwise the chart extraction's own balance window; null only for a Group-only extraction. */
  balanceFromDate: string | null;
  balanceToDate: string | null;
  vouchers: LedgerVoucherRow[];
  total: number;
}

export interface SnapshotChartDrilldown {
  snapshotId: number;
  reportType: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';
  fromDate: string;
  toDate: string;
  companyName: string;
  chartLinkStatus: 'LINKED' | 'NO_EXTRACTION_AVAILABLE' | 'NOT_REQUESTED';
  chartExtractionId: number | null;
  chartExtractionStatus: ChartExtractionStatus | null;
  chartBalanceFromDate: string | null;
  chartBalanceToDate: string | null;
  groups: {
    lineOrder: number;
    lineLabel: string;
    reportedAmount: string | null;
    chartGroupGuid: string;
    chartGroupName: string;
  }[];
}

export type SnapshotChartDrilldownErrorCode =
  | 'SNAPSHOT_NOT_FOUND'
  | 'SNAPSHOT_NOT_OK'
  | 'UNSUPPORTED_REPORT'
  | 'SNAPSHOT_NOT_LINKED'
  | 'CHART_PERIOD_UNAVAILABLE'
  | 'LEDGER_NOT_IN_MATCHED_GROUP'
  | 'LEDGER_NOT_IN_LINKED_CHART';

export class SnapshotChartDrilldownError extends Error {
  constructor(readonly code: SnapshotChartDrilldownErrorCode, message: string) {
    super(message);
    this.name = 'SnapshotChartDrilldownError';
    Object.setPrototypeOf(this, SnapshotChartDrilldownError.prototype);
  }
}

/** Unmatched lines are deliberately omitted; names are never used here to invent a chart relationship. */
export async function getSnapshotChartDrilldown(
  pool: Pool,
  snapshotId: number,
): Promise<SnapshotChartDrilldown | null> {
  const result = await pool.query<{
    id: number;
    report_type: string;
    status: string;
    from_date: string;
    to_date: string;
    company_name: string;
    chart_link_status: SnapshotChartDrilldown['chartLinkStatus'];
    chart_extraction_id: number | null;
    chart_extraction_status: ChartExtractionStatus | null;
    chart_balance_from_date: string | null;
    chart_balance_to_date: string | null;
  }>(
    `SELECT rs.id, rs.report_type, rs.status,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            c.name AS company_name, rs.chart_link_status, rs.chart_extraction_id,
            ce.status AS chart_extraction_status,
            ce.balance_from_date::text AS chart_balance_from_date,
            ce.balance_to_date::text AS chart_balance_to_date
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
       LEFT JOIN chart_extractions ce
         ON ce.id = rs.chart_extraction_id AND ce.company_id = rs.company_id
      WHERE rs.id = $1`,
    [snapshotId],
  );
  if (result.rows.length === 0) return null;
  const snapshot = result.rows[0];
  if (snapshot.status !== 'OK') {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_OK',
      `Snapshot #${snapshotId} has status ${snapshot.status}; only OK snapshots can be browsed.`,
    );
  }
  if (snapshot.report_type !== 'PROFIT_AND_LOSS' && snapshot.report_type !== 'BALANCE_SHEET') {
    throw new SnapshotChartDrilldownError(
      'UNSUPPORTED_REPORT',
      `Snapshot #${snapshotId} does not contain a P&L or Balance Sheet report.`,
    );
  }

  const groups = snapshot.chart_extraction_id === null
    ? { rows: [] }
    : await pool.query<{
        line_order: number;
        line_label: string;
        reported_amount: string | null;
        chart_group_guid: string;
        chart_group_name: string;
      }>(
        `SELECT rl.line_order, rl.line_label, rl.amount::text AS reported_amount,
                cg.guid AS chart_group_guid, cg.name AS chart_group_name
           FROM report_lines rl
           JOIN chart_groups cg
             ON cg.id = rl.chart_group_id
            AND cg.extraction_id = $2
          WHERE rl.snapshot_id = $1
            AND rl.match_status = 'MATCHED'
          ORDER BY rl.line_order`,
        [snapshotId, snapshot.chart_extraction_id],
      );

  return {
    snapshotId,
    reportType: snapshot.report_type,
    fromDate: snapshot.from_date,
    toDate: snapshot.to_date,
    companyName: snapshot.company_name,
    chartLinkStatus: snapshot.chart_link_status,
    chartExtractionId: snapshot.chart_extraction_id,
    chartExtractionStatus: snapshot.chart_extraction_status,
    chartBalanceFromDate: snapshot.chart_balance_from_date,
    chartBalanceToDate: snapshot.chart_balance_to_date,
    groups: groups.rows.map((row) => ({
      lineOrder: row.line_order,
      lineLabel: row.line_label,
      reportedAmount: row.reported_amount,
      chartGroupGuid: row.chart_group_guid,
      chartGroupName: row.chart_group_name,
    })),
  };
}

/** Only posting vouchers (affects_accounts = TRUE), matching Tally's own Ledger Voucher display; collapsed by GUID. */
export async function getLedgerVouchers(
  pool: Pool,
  chartLedgerId: number,
  limit = 20,
  offset = 0,
  scope?: { chartExtractionId: number; fromDate: string; toDate: string },
  /** First day of a calendar month ("2024-04-01"); combines with scope rather than replacing it. */
  month?: string,
): Promise<LedgerVouchersResult> {
  const ledgerRow = await pool.query<{
    guid: string; name: string; extraction_id: number; company_id: number; company_name: string;
    balance_from_date: string | null; balance_to_date: string | null;
  }>(
    `SELECT cl.guid, cl.name, cl.extraction_id, ce.company_id, c.name AS company_name,
            ce.balance_from_date::text AS balance_from_date, ce.balance_to_date::text AS balance_to_date
       FROM chart_ledgers cl
       JOIN chart_extractions ce ON ce.id = cl.extraction_id
       JOIN companies c ON c.id = ce.company_id
      WHERE cl.id = $1`,
    [chartLedgerId],
  );
  if (ledgerRow.rows.length === 0) {
    throw new Error(`chart_ledgers.id=${chartLedgerId} does not exist`);
  }
  const {
    extraction_id: chartExtractionId, company_id: companyId, company_name: companyName,
    guid, name, balance_from_date: chartBalanceFromDate, balance_to_date: chartBalanceToDate,
  } = ledgerRow.rows[0];
  if (scope && chartExtractionId !== scope.chartExtractionId) {
    throw new SnapshotChartDrilldownError(
      'LEDGER_NOT_IN_LINKED_CHART',
      `Chart ledger #${chartLedgerId} does not belong to the chart extraction linked to this report.`,
    );
  }
  const baseParams: unknown[] = [chartLedgerId, chartExtractionId];
  let dateFilter = '';
  if (scope) {
    baseParams.push(scope.fromDate, scope.toDate);
    dateFilter += ` AND v.voucher_date BETWEEN $${baseParams.length - 1} AND $${baseParams.length}`;
  }
  if (month) {
    baseParams.push(month);
    dateFilter += ` AND date_trunc('month', v.voucher_date) = $${baseParams.length}::date`;
  }
  const limitPlaceholder = `$${baseParams.length + 1}`;
  const offsetPlaceholder = `$${baseParams.length + 2}`;

  const countResult = await pool.query<{ count: string }>(
    `WITH latest_vouchers AS (
       SELECT DISTINCT ON (v.guid) v.id AS voucher_id, v.guid
         FROM vouchers v
         JOIN voucher_extractions vx ON vx.id = v.extraction_id
         JOIN chart_extractions ce ON ce.id = $2
        WHERE vx.company_id = ce.company_id
           AND vx.status = 'OK'
           AND ce.status IN ('OK', 'PARTIAL')
           AND v.voucher_date BETWEEN ce.balance_from_date AND ce.balance_to_date
           AND EXISTS (
             SELECT 1
               FROM voucher_ledger_entries matched_entry
               JOIN voucher_entry_chart_matches matched
                 ON matched.voucher_ledger_entry_id = matched_entry.id
              WHERE matched_entry.voucher_id = v.id
                AND matched.chart_extraction_id = ce.id
           )
           AND v.affects_accounts = TRUE
           ${dateFilter}
        ORDER BY v.guid, vx.fetched_at DESC, vx.id DESC
     ),
     latest_entries AS (
       SELECT v.guid, v.id AS voucher_id, e.id AS entry_id, e.entry_order
         FROM latest_vouchers lv
         JOIN vouchers v ON v.id = lv.voucher_id
         JOIN voucher_ledger_entries e ON e.voucher_id = v.id
     ),
     ledger_entries AS (
       SELECT le.entry_id
         FROM latest_entries le
         JOIN voucher_entry_chart_matches m ON m.voucher_ledger_entry_id = le.entry_id
        WHERE m.chart_ledger_id = $1
          AND m.match_status = 'MATCHED'
          AND m.chart_extraction_id = $2
     )
     SELECT COUNT(*) AS count FROM ledger_entries`,
    baseParams,
  );

  const result = await pool.query<{
    voucher_id: number; voucher_extraction_id: number; voucher_date: string; voucher_type: string;
    voucher_number: string | null; narration: string | null; is_cancelled: boolean; is_optional: boolean;
    affects_accounts: boolean | null; entries_balance: boolean;
    entry_id: number; entry_order: number; ledger_name: string; raw_ledger_name: string;
    raw_amount: string | null; amount: string | null; is_deemed_positive: boolean | null; match_note: string;
    contra_ledger_names: string[];
  }>(
    `WITH RECURSIVE latest_vouchers AS (
       SELECT DISTINCT ON (v.guid) v.id AS voucher_id, v.guid
         FROM vouchers v
         JOIN voucher_extractions vx ON vx.id = v.extraction_id
         JOIN chart_extractions ce ON ce.id = $2
        WHERE vx.company_id = ce.company_id
           AND vx.status = 'OK'
           AND ce.status IN ('OK', 'PARTIAL')
           AND v.voucher_date BETWEEN ce.balance_from_date AND ce.balance_to_date
           AND EXISTS (
             SELECT 1
               FROM voucher_ledger_entries matched_entry
               JOIN voucher_entry_chart_matches matched
                 ON matched.voucher_ledger_entry_id = matched_entry.id
              WHERE matched_entry.voucher_id = v.id
                AND matched.chart_extraction_id = ce.id
           )
           AND v.affects_accounts = TRUE
           ${dateFilter}
        ORDER BY v.guid, vx.fetched_at DESC, vx.id DESC
     ),
     latest_entries AS (
       SELECT v.id AS voucher_id, e.id AS entry_id, e.entry_order
         FROM latest_vouchers lv
         JOIN vouchers v ON v.id = lv.voucher_id
         JOIN voucher_ledger_entries e ON e.voucher_id = v.id
     ),
     ledger_entries AS (
       SELECT le.entry_id, le.voucher_id, le.entry_order, m.match_note
         FROM latest_entries le
         JOIN voucher_entry_chart_matches m ON m.voucher_ledger_entry_id = le.entry_id
        WHERE m.chart_ledger_id = $1
          AND m.match_status = 'MATCHED'
          AND m.chart_extraction_id = $2
     ),
     -- Every group under (or equal to) "Duties & Taxes" in this chart extraction — Tally's reserved
     -- group for CGST/SGST/IGST/VAT/Cess-type ledgers. Computed once, not per row. Depth-capped at
     -- 100 as a cycle guard, same reasoning as chart_resolve.ts's hasAncestorNamed.
     tax_groups(guid, depth) AS (
       SELECT cg.guid, 1
         FROM chart_groups cg
        WHERE cg.extraction_id = $2 AND cg.name = 'Duties & Taxes'
        UNION ALL
       SELECT child.guid, parent.depth + 1
         FROM chart_groups child
         JOIN tax_groups parent ON child.parent_guid = parent.guid
        WHERE child.extraction_id = $2 AND parent.depth < 100
     )
     SELECT v.id AS voucher_id, v.extraction_id AS voucher_extraction_id,
            v.voucher_date::text AS voucher_date, v.voucher_type, v.voucher_number, v.narration,
            v.is_cancelled, v.is_optional, v.affects_accounts, v.entries_balance,
            e.id AS entry_id, e.entry_order, e.ledger_name, e.raw_ledger_name,
            e.raw_amount, e.amount::text AS amount, e.is_deemed_positive, le.match_note,
            -- The true contra ledger(s) on this same voucher — TallyPrime's own Ledger Vouchers screen
            -- only counts entries on the OPPOSITE debit/credit side of this one, not every other
            -- ledger line, AND it never counts a Duties & Taxes ledger (CGST/SGST/IGST/...) as a
            -- contra even when it's on that opposite side: a GST purchase from AVN Traders (credit)
            -- split into Purchase (debit) + CGST/SGST (also debit) has exactly one real contra
            -- (Purchase) — CGST/SGST are tax allocations, not parties, and Tally's own screen shows
            -- "Purchase" directly here, never "Sundries", confirmed live. An entry with a NULL amount
            -- has no determinable side and is excluded rather than guessed onto either side. One row
            -- per matched entry still, never one row per contra ledger.
            (SELECT COALESCE(array_agg(DISTINCT other.ledger_name ORDER BY other.ledger_name), ARRAY[]::text[])
               FROM voucher_ledger_entries other
               LEFT JOIN voucher_entry_chart_matches om
                 ON om.voucher_ledger_entry_id = other.id
                AND om.chart_extraction_id = $2
                AND om.match_status = 'MATCHED'
               LEFT JOIN chart_ledgers ocl ON ocl.id = om.chart_ledger_id
              WHERE other.voucher_id = e.voucher_id AND other.id != e.id
                AND other.amount IS NOT NULL AND e.amount IS NOT NULL
                AND (other.amount < 0) != (e.amount < 0)
                AND (ocl.parent_group_guid IS NULL
                     OR ocl.parent_group_guid NOT IN (SELECT guid FROM tax_groups))
            ) AS contra_ledger_names
       FROM ledger_entries le
       JOIN voucher_ledger_entries e ON e.id = le.entry_id
       JOIN vouchers v ON v.id = le.voucher_id
      ORDER BY v.voucher_date DESC, v.id DESC, e.entry_order ASC
      LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
    [...baseParams, limit, offset],
  );

  return {
    chartLedgerId, chartLedgerGuid: guid, chartLedgerName: name, chartExtractionId, companyId, companyName,
    balanceFromDate: scope?.fromDate ?? chartBalanceFromDate,
    balanceToDate: scope?.toDate ?? chartBalanceToDate,
    total: parseInt(countResult.rows[0].count, 10),
    vouchers: result.rows.map((r) => ({
      voucherId: r.voucher_id,
      voucherExtractionId: r.voucher_extraction_id,
      voucherDate: r.voucher_date,
      voucherType: r.voucher_type,
      voucherNumber: r.voucher_number,
      narration: r.narration,
      isCancelled: r.is_cancelled,
      isOptional: r.is_optional,
      affectsAccounts: r.affects_accounts,
      entriesBalance: r.entries_balance,
      contraLedgers: r.contra_ledger_names ?? [],
      entry: {
        entryId: r.entry_id,
        entryOrder: r.entry_order,
        ledgerName: r.ledger_name,
        rawLedgerName: r.raw_ledger_name,
        rawAmount: r.raw_amount,
        amount: r.amount,
        isDeemedPositive: r.is_deemed_positive,
        matchNote: r.match_note,
      },
    })),
  };
}

export interface LedgerVoucherMonth {
  /** First day of the calendar month, e.g. "2024-04-01". */
  month: string;
  voucherCount: number;
  debitTotal: string;
  creditTotal: string;
  /** Cumulative balance as of month-end; null when there's no recorded opening balance or the months don't start at the chart's anchor date. */
  closingBalance: string | null;
}

export interface LedgerVoucherMonthsResult {
  chartLedgerId: number;
  chartLedgerGuid: string;
  chartLedgerName: string;
  chartExtractionId: number;
  companyId: number;
  companyName: string;
  balanceFromDate: string | null;
  balanceToDate: string | null;
  /** Opening balance for the first shown month, null under the same conditions as closingBalance; later months derive theirs from the previous month's closingBalance. */
  openingBalance: string | null;
  /** Whether the last month's closingBalance matches the ledger's recorded closing_balance; null (distinct from false) means no check could be made. */
  closingBalanceVerified: boolean | null;
  /** Set only when the ledger has zero vouchers over the chart's own anchor window and its recorded opening/closing balances are equal and non-zero. */
  carriedForwardBalance: string | null;
  months: LedgerVoucherMonth[];
}

/** Same ledger-voucher set as getLedgerVouchers, grouped by calendar month (Tally's own Ledger Monthly Summary screen); a null-amount entry counts toward voucherCount but not either total. */
export async function getLedgerVoucherMonths(
  pool: Pool,
  chartLedgerId: number,
  scope?: { chartExtractionId: number; fromDate: string; toDate: string },
): Promise<LedgerVoucherMonthsResult> {
  const ledgerRow = await pool.query<{
    guid: string; name: string; extraction_id: number; company_id: number; company_name: string;
    balance_from_date: string | null; balance_to_date: string | null;
    opening_balance: string | null; closing_balance: string | null;
    fy_anchor_date: string | null; fy_opening_balance: string | null; fy_closing_balance: string | null;
  }>(
    `SELECT cl.guid, cl.name, cl.extraction_id, ce.company_id, c.name AS company_name,
            ce.balance_from_date::text AS balance_from_date, ce.balance_to_date::text AS balance_to_date,
            cl.opening_balance::text AS opening_balance, cl.closing_balance::text AS closing_balance,
            ce.fy_anchor_date::text AS fy_anchor_date,
            cl.fy_opening_balance::text AS fy_opening_balance, cl.fy_closing_balance::text AS fy_closing_balance
       FROM chart_ledgers cl
       JOIN chart_extractions ce ON ce.id = cl.extraction_id
       JOIN companies c ON c.id = ce.company_id
      WHERE cl.id = $1`,
    [chartLedgerId],
  );
  if (ledgerRow.rows.length === 0) {
    throw new Error(`chart_ledgers.id=${chartLedgerId} does not exist`);
  }
  const {
    extraction_id: chartExtractionId, company_id: companyId, company_name: companyName,
    guid, name, balance_from_date: chartBalanceFromDate, balance_to_date: chartBalanceToDate,
    opening_balance: openingBalance, closing_balance: closingBalanceStored,
    fy_anchor_date: fyAnchorDate, fy_opening_balance: fyOpeningBalance, fy_closing_balance: fyClosingBalance,
  } = ledgerRow.rows[0];
  if (scope && chartExtractionId !== scope.chartExtractionId) {
    throw new SnapshotChartDrilldownError(
      'LEDGER_NOT_IN_LINKED_CHART',
      `Chart ledger #${chartLedgerId} does not belong to the chart extraction linked to this report.`,
    );
  }
  const baseParams: unknown[] = [chartLedgerId, chartExtractionId];
  let dateFilter = '';
  if (scope) {
    baseParams.push(scope.fromDate, scope.toDate);
    dateFilter += ` AND v.voucher_date BETWEEN $${baseParams.length - 1} AND $${baseParams.length}`;
  }
  // Valid only if scope starts at the chart's own anchor date, and that anchor was genuinely the company's FY start (chart_fy_correction.ts).
  const windowConfirmedFyAnchored = fyAnchorDate == null || fyAnchorDate === chartBalanceFromDate;
  const openingBalanceIsValidSeed =
    openingBalance !== null && (!scope || scope.fromDate === chartBalanceFromDate) && windowConfirmedFyAnchored;

  // Unanchored balances are silently wrong even when scope matches the extraction's own window; roll the FY-anchored seed forward instead (see docs/BACKEND_NOTES.md).
  const effectiveFromDate = scope?.fromDate ?? chartBalanceFromDate;
  let fyCorrectionApplies =
    !openingBalanceIsValidSeed && effectiveFromDate != null &&
    fyAnchorDate != null && fyOpeningBalance != null && fyClosingBalance != null &&
    effectiveFromDate >= fyAnchorDate;
  let correctedSeed: string | null = null;
  if (fyCorrectionApplies) {
    if (effectiveFromDate === fyAnchorDate) {
      correctedSeed = fyOpeningBalance!;
    } else {
      // Gap predates this extraction's own chart-guid matches, so resolve by ledger name against a confirmed-covering voucher extraction instead (see docs/BACKEND_NOTES.md).
      const gapCoverage = await findCoveringVoucherExtraction(
        pool, companyName, fyAnchorDate!, dayBefore(effectiveFromDate!),
      );
      if (gapCoverage === null) {
        fyCorrectionApplies = false;
      } else {
        correctedSeed = (await pool.query<{ s: string }>(
          `SELECT ($3::numeric(20,2) + COALESCE(SUM(e.amount), 0))::text AS s
             FROM voucher_ledger_entries e
             JOIN vouchers v ON v.id = e.voucher_id
            WHERE v.extraction_id = $1
              AND v.affects_accounts = TRUE
              AND v.voucher_date BETWEEN $4 AND $5
              AND e.amount IS NOT NULL
              AND e.ledger_name = $2`,
          [gapCoverage.id, name, fyOpeningBalance, fyAnchorDate!, dayBefore(effectiveFromDate!)],
        )).rows[0].s;
      }
    }
  }
  const seed = openingBalanceIsValidSeed ? openingBalance : (fyCorrectionApplies ? correctedSeed : null);

  let openingParamIndex: number | null = null;
  if (seed !== null) {
    baseParams.push(seed);
    openingParamIndex = baseParams.length;
  }

  const result = await pool.query<{
    month: string; voucher_count: string; debit_total: string; credit_total: string; running_closing: string | null;
  }>(
    `WITH latest_vouchers AS (
       SELECT DISTINCT ON (v.guid) v.id AS voucher_id, v.guid
         FROM vouchers v
         JOIN voucher_extractions vx ON vx.id = v.extraction_id
         JOIN chart_extractions ce ON ce.id = $2
        WHERE vx.company_id = ce.company_id
           AND vx.status = 'OK'
           AND ce.status IN ('OK', 'PARTIAL')
           AND v.voucher_date BETWEEN ce.balance_from_date AND ce.balance_to_date
           AND EXISTS (
             SELECT 1
               FROM voucher_ledger_entries matched_entry
               JOIN voucher_entry_chart_matches matched
                 ON matched.voucher_ledger_entry_id = matched_entry.id
              WHERE matched_entry.voucher_id = v.id
                AND matched.chart_extraction_id = ce.id
           )
           AND v.affects_accounts = TRUE
           ${dateFilter}
        ORDER BY v.guid, vx.fetched_at DESC, vx.id DESC
     ),
     latest_entries AS (
       SELECT v.id AS voucher_id, v.voucher_date, e.id AS entry_id
         FROM latest_vouchers lv
         JOIN vouchers v ON v.id = lv.voucher_id
         JOIN voucher_ledger_entries e ON e.voucher_id = v.id
     ),
     ledger_entries AS (
       SELECT le.voucher_date, e.amount
         FROM latest_entries le
         JOIN voucher_entry_chart_matches m ON m.voucher_ledger_entry_id = le.entry_id
         JOIN voucher_ledger_entries e ON e.id = le.entry_id
        WHERE m.chart_ledger_id = $1
          AND m.match_status = 'MATCHED'
          AND m.chart_extraction_id = $2
     ),
     monthly AS (
       SELECT date_trunc('month', voucher_date) AS month,
              COUNT(*) AS voucher_count,
              -- ELSE is explicitly cast to numeric(20,2) — otherwise a month where every row takes the
              -- same branch (e.g. no debit-side entries at all) sums to a scale-less "0" instead of
              -- "0.00", an inconsistent-looking figure next to every other month's two decimal places.
              COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0::numeric(20,2) END), 0::numeric(20,2)) AS debit_total,
              COALESCE(SUM(CASE WHEN amount >= 0 THEN amount ELSE 0::numeric(20,2) END), 0::numeric(20,2)) AS credit_total
         FROM ledger_entries
        GROUP BY date_trunc('month', voucher_date)
     )
     SELECT month::date::text AS month,
            voucher_count::text AS voucher_count,
            debit_total::text AS debit_total,
            credit_total::text AS credit_total,
            ${openingParamIndex === null
              ? 'NULL'
              : `($${openingParamIndex}::numeric(20,2) + SUM(credit_total - debit_total) OVER (ORDER BY month ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW))::text`
            } AS running_closing
       FROM monthly
      ORDER BY month`,
    baseParams,
  );

  const months = result.rows.map((r) => ({
    month: r.month,
    voucherCount: parseInt(r.voucher_count, 10),
    debitTotal: r.debit_total,
    creditTotal: r.credit_total,
    closingBalance: r.running_closing,
  }));

  // Only compared when the months shown end at the same date as the recorded closing_balance (or its FY-anchored counterpart).
  const effectiveClosingBalanceStored = fyCorrectionApplies ? fyClosingBalance : closingBalanceStored;
  let closingBalanceVerified: boolean | null = null;
  const lastMonth = months[months.length - 1];
  if (lastMonth && lastMonth.closingBalance !== null && effectiveClosingBalanceStored !== null && (!scope || scope.toDate === chartBalanceToDate)) {
    closingBalanceVerified = lastMonth.closingBalance === effectiveClosingBalanceStored;
  }

  // A zero-voucher ledger whose opening/closing balances agree (and are non-zero) carried that figure forward untouched.
  const windowMatchesChartAnchor =
    (!scope || scope.fromDate === chartBalanceFromDate) && (!scope || scope.toDate === chartBalanceToDate);
  const carriedForwardBalance =
    months.length === 0 && openingBalance !== null && closingBalanceStored !== null &&
    openingBalance === closingBalanceStored && openingBalance !== '0.00' && windowMatchesChartAnchor
      ? openingBalance
      : null;

  return {
    chartLedgerId, chartLedgerGuid: guid, chartLedgerName: name, chartExtractionId, companyId, companyName,
    balanceFromDate: scope?.fromDate ?? chartBalanceFromDate,
    balanceToDate: scope?.toDate ?? chartBalanceToDate,
    openingBalance: seed,
    closingBalanceVerified,
    carriedForwardBalance,
    months,
  };
}

export interface SnapshotLedgerVoucherCounts {
  chartExtractionId: number;
  /** Matched, posting voucher count per chart_ledgers.id; a ledger with zero is simply absent. */
  counts: Record<number, number>;
}

/** Voucher counts per ledger in one query, so the UI can show "N vouchers" without opening each one. */
export async function getSnapshotLedgerVoucherCounts(
  pool: Pool,
  snapshotId: number,
): Promise<SnapshotLedgerVoucherCounts> {
  const snapshotResult = await pool.query<{
    status: string;
    report_type: string;
    chart_extraction_id: number | null;
    from_date: string;
    to_date: string;
    chart_balance_from_date: string | null;
    chart_balance_to_date: string | null;
  }>(
    `SELECT rs.status, rs.report_type, rs.chart_extraction_id,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            ce.balance_from_date::text AS chart_balance_from_date,
            ce.balance_to_date::text AS chart_balance_to_date
       FROM report_snapshots rs
       LEFT JOIN chart_extractions ce
         ON ce.id = rs.chart_extraction_id AND ce.company_id = rs.company_id
      WHERE rs.id = $1`,
    [snapshotId],
  );
  if (snapshotResult.rows.length === 0) {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_FOUND',
      `No snapshot found with id ${snapshotId}.`,
    );
  }
  const snapshot = snapshotResult.rows[0];
  if (snapshot.report_type !== 'PROFIT_AND_LOSS' && snapshot.report_type !== 'BALANCE_SHEET') {
    throw new SnapshotChartDrilldownError(
      'UNSUPPORTED_REPORT',
      `Snapshot #${snapshotId} does not contain a P&L or Balance Sheet report.`,
    );
  }
  if (snapshot.status !== 'OK') {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_OK',
      `Snapshot #${snapshotId} has status ${snapshot.status}; only OK snapshots can be browsed.`,
    );
  }
  if (snapshot.chart_extraction_id === null) {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_LINKED',
      `Snapshot #${snapshotId} has no linked Chart of Accounts extraction.`,
    );
  }
  const fromDate = snapshot.report_type === 'BALANCE_SHEET'
    ? snapshot.chart_balance_from_date
    : snapshot.from_date;
  const toDate = snapshot.report_type === 'BALANCE_SHEET'
    ? snapshot.chart_balance_to_date
    : snapshot.to_date;
  if (
    snapshot.chart_balance_from_date === null ||
    snapshot.chart_balance_to_date === null ||
    fromDate === null ||
    toDate === null
  ) {
    throw new SnapshotChartDrilldownError(
      'CHART_PERIOD_UNAVAILABLE',
      `Snapshot #${snapshotId}'s linked chart has no date coverage for voucher activity. Re-extract the report to create a period-scoped chart.`,
    );
  }
  const chartExtractionId = snapshot.chart_extraction_id;

  const result = await pool.query<{ chart_ledger_id: number; voucher_count: string }>(
    `WITH latest_vouchers AS (
       SELECT DISTINCT ON (v.guid) v.id AS voucher_id, v.guid
         FROM vouchers v
         JOIN voucher_extractions vx ON vx.id = v.extraction_id
         JOIN chart_extractions ce ON ce.id = $1
        WHERE vx.company_id = ce.company_id
           AND vx.status = 'OK'
           AND ce.status IN ('OK', 'PARTIAL')
           AND v.voucher_date BETWEEN ce.balance_from_date AND ce.balance_to_date
           AND v.affects_accounts = TRUE
           AND v.voucher_date BETWEEN $2 AND $3
           AND EXISTS (
             SELECT 1
               FROM voucher_ledger_entries matched_entry
               JOIN voucher_entry_chart_matches matched
                 ON matched.voucher_ledger_entry_id = matched_entry.id
              WHERE matched_entry.voucher_id = v.id
                AND matched.chart_extraction_id = ce.id
           )
        ORDER BY v.guid, vx.fetched_at DESC, vx.id DESC
     ),
     latest_entries AS (
       SELECT v.id AS voucher_id, e.id AS entry_id
         FROM latest_vouchers lv
         JOIN vouchers v ON v.id = lv.voucher_id
         JOIN voucher_ledger_entries e ON e.voucher_id = v.id
     )
     SELECT m.chart_ledger_id, COUNT(*) AS voucher_count
       FROM latest_entries le
       JOIN voucher_entry_chart_matches m ON m.voucher_ledger_entry_id = le.entry_id
      WHERE m.match_status = 'MATCHED'
        AND m.chart_extraction_id = $1
      GROUP BY m.chart_ledger_id`,
    [chartExtractionId, fromDate, toDate],
  );

  const counts: Record<number, number> = {};
  for (const row of result.rows) {
    counts[row.chart_ledger_id] = parseInt(row.voucher_count, 10);
  }
  return { chartExtractionId, counts };
}

/** Resolves (chartExtractionId, fromDate, toDate) for a snapshot ledger drilldown — P&L uses the report's own period, Balance Sheet uses the chart's FY window since its figures are cumulative. */
async function resolveSnapshotLedgerScope(
  pool: Pool,
  snapshotId: number,
  chartLedgerId: number,
): Promise<{ chartExtractionId: number; fromDate: string; toDate: string }> {
  const snapshotResult = await pool.query<{
    status: string;
    report_type: string;
    chart_extraction_id: number | null;
    from_date: string;
    to_date: string;
    chart_balance_from_date: string | null;
    chart_balance_to_date: string | null;
  }>(
    `SELECT rs.status, rs.report_type, rs.chart_extraction_id,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            ce.balance_from_date::text AS chart_balance_from_date,
            ce.balance_to_date::text AS chart_balance_to_date
       FROM report_snapshots rs
       LEFT JOIN chart_extractions ce
         ON ce.id = rs.chart_extraction_id AND ce.company_id = rs.company_id
      WHERE rs.id = $1`,
    [snapshotId],
  );
  if (snapshotResult.rows.length === 0) {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_FOUND',
      `No snapshot found with id ${snapshotId}.`,
    );
  }
  const snapshot = snapshotResult.rows[0];
  if (snapshot.report_type !== 'PROFIT_AND_LOSS' && snapshot.report_type !== 'BALANCE_SHEET') {
    throw new SnapshotChartDrilldownError(
      'UNSUPPORTED_REPORT',
      `Snapshot #${snapshotId} does not contain a P&L or Balance Sheet report.`,
    );
  }
  if (snapshot.status !== 'OK') {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_OK',
      `Snapshot #${snapshotId} has status ${snapshot.status}; only OK snapshots can be browsed.`,
    );
  }
  if (snapshot.chart_extraction_id === null) {
    throw new SnapshotChartDrilldownError(
      'SNAPSHOT_NOT_LINKED',
      `Snapshot #${snapshotId} has no linked Chart of Accounts extraction.`,
    );
  }
  const fromDate = snapshot.report_type === 'BALANCE_SHEET'
    ? snapshot.chart_balance_from_date
    : snapshot.from_date;
  const toDate = snapshot.report_type === 'BALANCE_SHEET'
    ? snapshot.chart_balance_to_date
    : snapshot.to_date;
  if (
    snapshot.chart_balance_from_date === null ||
    snapshot.chart_balance_to_date === null ||
    fromDate === null ||
    toDate === null
  ) {
    throw new SnapshotChartDrilldownError(
      'CHART_PERIOD_UNAVAILABLE',
      `Snapshot #${snapshotId}'s linked chart has no date coverage for voucher activity. Re-extract the report to create a period-scoped chart.`,
    );
  }
  const allowedLedger = await pool.query<{ id: number }>(
    `WITH RECURSIVE matched_groups(guid) AS (
       SELECT cg.guid
         FROM report_lines rl
         JOIN chart_groups cg
           ON cg.id = rl.chart_group_id
          AND cg.extraction_id = $2
        WHERE rl.snapshot_id = $1
          AND rl.match_status = 'MATCHED'
       UNION
       SELECT child.guid
         FROM chart_groups child
         JOIN matched_groups parent ON child.parent_guid = parent.guid
        WHERE child.extraction_id = $2
     )
     SELECT cl.id
       FROM chart_ledgers cl
      WHERE cl.id = $3
        AND cl.extraction_id = $2
        AND cl.parent_group_guid IN (SELECT guid FROM matched_groups)`,
    [snapshotId, snapshot.chart_extraction_id, chartLedgerId],
  );
  if (allowedLedger.rows.length === 0) {
    throw new SnapshotChartDrilldownError(
      'LEDGER_NOT_IN_MATCHED_GROUP',
      `Chart ledger #${chartLedgerId} is not inside a report group definitively matched to snapshot #${snapshotId}.`,
    );
  }
  return { chartExtractionId: snapshot.chart_extraction_id, fromDate, toDate };
}

export async function getSnapshotLedgerVouchers(
  pool: Pool,
  snapshotId: number,
  chartLedgerId: number,
  limit = 20,
  offset = 0,
  month?: string,
): Promise<LedgerVouchersResult> {
  const scope = await resolveSnapshotLedgerScope(pool, snapshotId, chartLedgerId);
  return getLedgerVouchers(pool, chartLedgerId, limit, offset, scope, month);
}

/** Same ledger-voucher set as getSnapshotLedgerVouchers, grouped by calendar month; mainly useful for the Balance Sheet path, whose scope is the whole financial year. */
export async function getSnapshotLedgerVoucherMonths(
  pool: Pool,
  snapshotId: number,
  chartLedgerId: number,
): Promise<LedgerVoucherMonthsResult> {
  const scope = await resolveSnapshotLedgerScope(pool, snapshotId, chartLedgerId);
  return getLedgerVoucherMonths(pool, chartLedgerId, scope);
}

export interface ChartExtractionSummary {
  id: number;
  companyName: string;
  balanceFromDate: string | null;
  balanceToDate: string | null;
  fetchedAt: string;
  status: ChartExtractionStatus;
  groupCount: number | null;
  ledgerCount: number | null;
  integrityIssueCount: number;
}

export interface ChartExtractionDetail extends ChartExtractionSummary {
  errorMessage: string | null;
}

function chartExtractionSummaryFromRow(r: {
  id: number; company_name: string; balance_from_date: string | null; balance_to_date: string | null;
  fetched_at: string; status: ChartExtractionStatus; group_count: number | null; ledger_count: number | null;
  integrity_issue_count: number;
}): ChartExtractionSummary {
  return {
    id: r.id,
    companyName: r.company_name,
    balanceFromDate: r.balance_from_date,
    balanceToDate: r.balance_to_date,
    fetchedAt: r.fetched_at,
    status: r.status,
    groupCount: r.group_count,
    ledgerCount: r.ledger_count,
    integrityIssueCount: r.integrity_issue_count,
  };
}

/** This listing is the only place an extraction id is picked from — nothing downstream infers "latest" on its own. */
export async function listChartExtractions(
  pool: Pool,
  filters: { companyName?: string } = {},
  limit = 20,
  offset = 0,
): Promise<{ extractions: ChartExtractionSummary[]; total: number }> {
  const where = filters.companyName ? 'WHERE c.tally_name = $1' : '';
  const values = filters.companyName ? [filters.companyName] : [];

  const countResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count
       FROM chart_extractions ce
       JOIN companies c ON c.id = ce.company_id
      ${where}`,
    values,
  );

  const listValues = [...values, limit, offset];
  const result = await pool.query<{
    id: number; company_name: string; balance_from_date: string | null; balance_to_date: string | null;
    fetched_at: string; status: ChartExtractionStatus; group_count: number | null; ledger_count: number | null;
    integrity_issue_count: number;
  }>(
    `SELECT ce.id, c.name AS company_name,
            ce.balance_from_date::text AS balance_from_date, ce.balance_to_date::text AS balance_to_date,
            ce.fetched_at::text AS fetched_at, ce.status, ce.group_count, ce.ledger_count, ce.integrity_issue_count
       FROM chart_extractions ce
       JOIN companies c ON c.id = ce.company_id
      ${where}
      ORDER BY ce.fetched_at DESC
      LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return { extractions: result.rows.map(chartExtractionSummaryFromRow), total: parseInt(countResult.rows[0].count, 10) };
}

export async function getChartExtractionDetail(
  pool: Pool,
  extractionId: number,
): Promise<ChartExtractionDetail | null> {
  const result = await pool.query<{
    id: number; company_name: string; balance_from_date: string | null; balance_to_date: string | null;
    fetched_at: string; status: ChartExtractionStatus; group_count: number | null; ledger_count: number | null;
    integrity_issue_count: number; error_message: string | null;
  }>(
    `SELECT ce.id, c.name AS company_name,
            ce.balance_from_date::text AS balance_from_date, ce.balance_to_date::text AS balance_to_date,
            ce.fetched_at::text AS fetched_at, ce.status, ce.group_count, ce.ledger_count,
            ce.integrity_issue_count, ce.error_message
       FROM chart_extractions ce
       JOIN companies c ON c.id = ce.company_id
      WHERE ce.id = $1`,
    [extractionId],
  );
  if (result.rows.length === 0) return null;
  return { ...chartExtractionSummaryFromRow(result.rows[0]), errorMessage: result.rows[0].error_message };
}
