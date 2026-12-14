import { Pool, PoolClient } from 'pg';
import { RawReportLine } from '../tally/types';
import { RawDetailLine } from '../tally/detail_parser';
import { toPlainDecimal } from '../tally/amount';

export type ReportType = 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';

export interface SnapshotOutcome {
  /** OK = at least one numeric amount. NO_DATA = every amount was blank. */
  status: 'OK' | 'NO_DATA';
  periodStatus: 'UNVERIFIED' | 'SUSPECT';
  periodNote: string | null;
  /** Reason text for NO_DATA (stored in error_message). Null for OK. */
  message: string | null;
}

const DEFAULT_OUTCOME: SnapshotOutcome = {
  status: 'OK', periodStatus: 'UNVERIFIED', periodNote: null, message: null,
};

export interface SnapshotParams {
  /** Tally company name — stored in both companies.name and companies.tally_name. */
  companyName: string;
  reportType: ReportType;
  /** YYYY-MM-DD — the date sent to Tally as SVFROMDATE. */
  fromDate: string;
  /** YYYY-MM-DD — the date sent to Tally as SVTODATE. */
  toDate: string;
  /** e.g. "This Month (2024-10)". */
  periodLabel: string | null;
  rawRequest: string;
}

/** TallyPrime's report XML never includes the company name, so this is trusted as given via the --company CLI flag. */
export async function upsertCompany(pool: Pool, companyName: string): Promise<number> {
  const result = await pool.query<{ id: number }>(
    `INSERT INTO companies (name, tally_name)
     VALUES ($1, $1)
     ON CONFLICT (tally_name)
     DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [companyName],
  );
  return result.rows[0].id;
}

/** An existing OK snapshot matching an exact company/report/date triple. */
export interface ExistingSnapshot {
  id: number;
  fetchedAt: string;
}

/** Exact date-range match only. Read-only — warns a UI caller before re-extracting, never used by extraction itself. */
export async function findOkSnapshot(
  pool: Pool,
  params: { companyName: string; reportType: ReportType; fromDate: string; toDate: string },
): Promise<ExistingSnapshot | null> {
  const result = await pool.query<{ id: number; fetched_at: string }>(
    `SELECT rs.id, rs.fetched_at::text AS fetched_at
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      WHERE c.tally_name   = $1
        AND rs.report_type = $2
        AND rs.from_date   = $3
        AND rs.to_date     = $4
        AND rs.status      = 'OK'
      ORDER BY rs.fetched_at DESC
      LIMIT 1`,
    [params.companyName, params.reportType, params.fromDate, params.toDate],
  );
  if (result.rows.length === 0) return null;
  return { id: result.rows[0].id, fetchedAt: result.rows[0].fetched_at };
}

/** One row of a snapshot listing — metadata only, no lines. */
export interface SnapshotSummary {
  id: number;
  companyName: string;
  reportType: ReportType;
  fromDate: string;
  toDate: string;
  periodLabel: string | null;
  fetchedAt: string;
  status: 'PENDING' | 'OK' | 'NO_DATA' | 'ERROR';
}

export interface SnapshotFilters {
  companyName?: string;
  reportType?: ReportType;
  status?: SnapshotSummary['status'];
}

export interface SnapshotListResult {
  snapshots: SnapshotSummary[];
  total: number;
}

function summaryFromRow(r: {
  id: number; company_name: string; report_type: ReportType;
  from_date: string; to_date: string; period_label: string | null;
  fetched_at: string; status: SnapshotSummary['status'];
}): SnapshotSummary {
  return {
    id: r.id,
    companyName: r.company_name,
    reportType: r.report_type,
    fromDate: r.from_date,
    toDate: r.to_date,
    periodLabel: r.period_label,
    fetchedAt: r.fetched_at,
    status: r.status,
  };
}

/** Read-only — used by the Financial Reports list view only; extraction and validation never call this. */
export async function listSnapshots(
  pool: Pool,
  filters: SnapshotFilters = {},
  limit = 20,
  offset = 0,
): Promise<SnapshotListResult> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (filters.companyName) {
    values.push(filters.companyName);
    conditions.push(`c.tally_name = $${values.length}`);
  }
  if (filters.reportType) {
    values.push(filters.reportType);
    conditions.push(`rs.report_type = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    conditions.push(`rs.status = $${values.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      ${where}`,
    values,
  );

  const listValues = [...values, limit, offset];
  const result = await pool.query<{
    id: number; company_name: string; report_type: ReportType;
    from_date: string; to_date: string; period_label: string | null;
    fetched_at: string; status: SnapshotSummary['status'];
  }>(
    `SELECT rs.id, c.name AS company_name, rs.report_type,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            rs.period_label, rs.fetched_at::text AS fetched_at,
            rs.status
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      ${where}
      ORDER BY rs.fetched_at DESC
      LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    snapshots: result.rows.map(summaryFromRow),
    total: parseInt(countResult.rows[0].count, 10),
  };
}

export async function listSnapshotCompanies(pool: Pool): Promise<string[]> {
  const result = await pool.query<{ name: string }>(
    `SELECT DISTINCT c.name
       FROM companies c
       JOIN report_snapshots rs ON rs.company_id = c.id
      ORDER BY c.name`,
  );
  return result.rows.map((r) => r.name);
}

/** Matches a snapshot of any status; returns null rather than throwing when the id doesn't exist. */
export async function getSnapshotById(
  pool: Pool,
  id: number,
): Promise<(SnapshotSummary & { errorMessage: string | null }) | null> {
  const result = await pool.query<{
    id: number; company_name: string; report_type: ReportType;
    from_date: string; to_date: string; period_label: string | null;
    fetched_at: string; status: SnapshotSummary['status'];
    error_message: string | null;
  }>(
    `SELECT rs.id, c.name AS company_name, rs.report_type,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            rs.period_label, rs.fetched_at::text AS fetched_at,
            rs.status, rs.error_message
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      WHERE rs.id = $1`,
    [id],
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    ...summaryFromRow(row),
    errorMessage: row.error_message,
  };
}

/** Upserts the company and inserts a PENDING snapshot row, both auto-committed; returns the new snapshot id. */
export async function createPendingSnapshot(
  pool: Pool,
  params: SnapshotParams,
): Promise<number> {
  const companyId = await upsertCompany(pool, params.companyName);

  const result = await pool.query<{ id: number }>(
    `INSERT INTO report_snapshots
       (company_id, report_type, from_date, to_date, period_label, raw_request)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      companyId,
      params.reportType,
      params.fromDate,
      params.toDate,
      params.periodLabel,
      params.rawRequest,
    ],
  );

  return result.rows[0].id;
}

/** Atomic — rolls back and leaves the snapshot PENDING on failure. Detail lines are kept out of report_lines to avoid double-counting a summary's children. */
export async function finalizeSnapshot(
  pool: Pool,
  snapshotId: number,
  lines: RawReportLine[],
  rawResponse: string,
  outcome: SnapshotOutcome = DEFAULT_OUTCOME,
  details: RawDetailLine[] = [],
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const line of lines) {
      const amount = line.rawAmount !== null ? toPlainDecimal(line.rawAmount) : null;

      await client.query(
        `INSERT INTO report_lines
           (snapshot_id, line_order, line_label, is_group_total,
            amount_field, raw_amount, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          snapshotId,
          line.lineOrder,
          line.lineLabel,
          line.isGroupTotal,
          line.amountField,
          line.rawAmount,
          amount,
        ],
      );
    }

    for (const d of details) {
      await client.query(
        `INSERT INTO report_detail_lines
           (snapshot_id, detail_order, parent_line_order, parent_label,
            line_label, raw_label, amount_field, raw_amount, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          snapshotId,
          d.detailOrder,
          d.parentLineOrder,
          d.parentLabel,
          d.lineLabel,
          d.rawLabel,
          d.amountField,
          d.rawAmount,
          d.rawAmount !== null ? toPlainDecimal(d.rawAmount) : null,
        ],
      );
    }

    await client.query(
      `UPDATE report_snapshots
         SET raw_response  = $2,
             status        = $3,
             period_status = $4,
             period_note   = $5,
             error_message = $6
       WHERE id = $1`,
      [
        snapshotId,
        rawResponse,
        outcome.status,
        outcome.periodStatus,
        outcome.periodNote,
        outcome.message,
      ],
    );

    await client.query('COMMIT');
  } catch (err) {
    // Ignored so the original exception is always re-thrown; a dropped connection aborts the transaction anyway.
    try { await client.query('ROLLBACK'); } catch { /* intentionally silent */ }
    throw err;
  } finally {
    client.release();
  }
}

/** Auto-committed, no transaction. The raw response is kept too, to help diagnose parse failures or Tally error envelopes. */
export async function failSnapshot(
  pool: Pool,
  snapshotId: number,
  errorMessage: string,
  rawResponse: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE report_snapshots
        SET status        = 'ERROR',
            error_message = $2,
            raw_response  = $3
      WHERE id = $1`,
    [snapshotId, errorMessage, rawResponse],
  );
}
