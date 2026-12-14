import { Pool } from 'pg';
import { CompareResult, LineDetail } from './compare';


export async function saveValidationRun(
  pool: Pool,
  snapshotId: number,
  result: CompareResult | null,
  errorMessage: string | null,
  detail: {
    matched: number; mismatches: number; onlyInDb: number; onlyInTally: number;
    lines: LineDetail[];
  } | null = null,
): Promise<{ id: number; runAt: string }> {
  const status = result !== null ? result.status : 'ERROR';
  // numeric matches only; blank-to-blank lines go in null_match_count instead
  const matched     = result?.matched     ?? 0;
  const nullMatches = result?.nullMatches ?? 0;
  // merges MISMATCH and STRUCTURAL_CHANGE; detail_json keeps the distinction per-line
  const mismatches  = result?.mismatches  ?? 0;
  const onlyInDb    = result?.onlyInDb    ?? 0;
  const onlyInTally = result?.onlyInTally ?? 0;
  const detailJson  = result !== null
    ? JSON.stringify([...result.details, ...(detail ? detail.lines : [])])
    : '[]';

  const res = await pool.query<{ id: number; run_at: string }>(
    `INSERT INTO validation_runs
       (snapshot_id, status, error_message,
        matched_count, mismatch_count, only_in_db_count, only_in_tally_count,
        detail_json, null_match_count,
        detail_matched_count, detail_mismatch_count,
        detail_only_in_db_count, detail_only_in_tally_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id, run_at::text AS run_at`,
    [
      snapshotId,
      status,
      errorMessage,
      matched,
      mismatches,
      onlyInDb,
      onlyInTally,
      detailJson,
      nullMatches,
      detail?.matched     ?? 0,
      detail?.mismatches  ?? 0,
      detail?.onlyInDb    ?? 0,
      detail?.onlyInTally ?? 0,
    ],
  );

  return { id: res.rows[0].id, runAt: res.rows[0].run_at };
}

export type ValidationRunStatus = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'ERROR';

export interface ValidationRunSummary {
  id: number;
  snapshotId: number;
  companyName: string;
  reportType: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';
  fromDate: string;
  toDate: string;
  periodLabel: string | null;
  runAt: string;
  status: ValidationRunStatus;
  errorMessage: string | null;
  matchedCount: number;
  nullMatchCount: number;
  mismatchCount: number;
  onlyInDbCount: number;
  onlyInTallyCount: number;
  detailMatchedCount: number;
  detailMismatchCount: number;
  detailOnlyInDbCount: number;
  detailOnlyInTallyCount: number;
}

export interface ValidationRunFilters {
  companyName?: string;
  reportType?: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';
  status?: ValidationRunStatus;
}

export interface ValidationRunListResult {
  runs: ValidationRunSummary[];
  total: number;
}


export async function listValidationRuns(
  pool: Pool,
  filters: ValidationRunFilters = {},
  limit = 20,
  offset = 0,
): Promise<ValidationRunListResult> {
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
    conditions.push(`vr.status = $${values.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count
       FROM validation_runs vr
       JOIN report_snapshots rs ON rs.id = vr.snapshot_id
       JOIN companies c ON c.id = rs.company_id
      ${where}`,
    values,
  );

  const listValues = [...values, limit, offset];
  const result = await pool.query<{
    id: number; snapshot_id: number; company_name: string;
    report_type: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';
    from_date: string; to_date: string; period_label: string | null;
    run_at: string; status: ValidationRunStatus; error_message: string | null;
    matched_count: number; null_match_count: number; mismatch_count: number;
    only_in_db_count: number; only_in_tally_count: number;
    detail_matched_count: number; detail_mismatch_count: number;
    detail_only_in_db_count: number; detail_only_in_tally_count: number;
  }>(
    `SELECT vr.id, vr.snapshot_id, c.name AS company_name, rs.report_type,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            rs.period_label, vr.run_at::text AS run_at, vr.status, vr.error_message,
            vr.matched_count, vr.null_match_count, vr.mismatch_count,
            vr.only_in_db_count, vr.only_in_tally_count,
            vr.detail_matched_count, vr.detail_mismatch_count,
            vr.detail_only_in_db_count, vr.detail_only_in_tally_count
       FROM validation_runs vr
       JOIN report_snapshots rs ON rs.id = vr.snapshot_id
       JOIN companies c ON c.id = rs.company_id
      ${where}
      ORDER BY vr.run_at DESC, vr.id DESC
      LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    runs: result.rows.map((r) => ({
      id: r.id,
      snapshotId: r.snapshot_id,
      companyName: r.company_name,
      reportType: r.report_type,
      fromDate: r.from_date,
      toDate: r.to_date,
      periodLabel: r.period_label,
      runAt: r.run_at,
      status: r.status,
      errorMessage: r.error_message,
      matchedCount: r.matched_count,
      nullMatchCount: r.null_match_count,
      mismatchCount: r.mismatch_count,
      onlyInDbCount: r.only_in_db_count,
      onlyInTallyCount: r.only_in_tally_count,
      detailMatchedCount: r.detail_matched_count,
      detailMismatchCount: r.detail_mismatch_count,
      detailOnlyInDbCount: r.detail_only_in_db_count,
      detailOnlyInTallyCount: r.detail_only_in_tally_count,
    })),
    total: parseInt(countResult.rows[0].count, 10),
  };
}


export interface ValidationRunDetail {
  id: number;
  snapshotId: number;
  companyName: string;
  reportType: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';
  fromDate: string;
  toDate: string;
  periodLabel: string | null;
  runAt: string;
  status: ValidationRunStatus;
  errorMessage: string | null;
  matchedCount: number;
  nullMatchCount: number;
  mismatchCount: number;
  onlyInDbCount: number;
  onlyInTallyCount: number;
  detailMatchedCount: number;
  detailMismatchCount: number;
  detailOnlyInDbCount: number;
  detailOnlyInTallyCount: number;
  details: LineDetail[];
}

export async function getValidationRunDetail(pool: Pool, runId: number): Promise<ValidationRunDetail | null> {
  const result = await pool.query<{
    id: number; snapshot_id: number; company_name: string;
    report_type: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';
    from_date: string; to_date: string; period_label: string | null;
    run_at: string; status: ValidationRunStatus; error_message: string | null;
    matched_count: number; null_match_count: number; mismatch_count: number;
    only_in_db_count: number; only_in_tally_count: number;
    detail_matched_count: number; detail_mismatch_count: number;
    detail_only_in_db_count: number; detail_only_in_tally_count: number;
    detail_json: LineDetail[];
  }>(
    `SELECT vr.id, vr.snapshot_id, c.name AS company_name, rs.report_type,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            rs.period_label, vr.run_at::text AS run_at, vr.status, vr.error_message,
            vr.matched_count, vr.null_match_count, vr.mismatch_count,
            vr.only_in_db_count, vr.only_in_tally_count,
            vr.detail_matched_count, vr.detail_mismatch_count,
            vr.detail_only_in_db_count, vr.detail_only_in_tally_count,
            vr.detail_json
       FROM validation_runs vr
       JOIN report_snapshots rs ON rs.id = vr.snapshot_id
       JOIN companies c ON c.id = rs.company_id
      WHERE vr.id = $1`,
    [runId],
  );

  if (result.rows.length === 0) return null;
  const r = result.rows[0];
  return {
    id: r.id,
    snapshotId: r.snapshot_id,
    companyName: r.company_name,
    reportType: r.report_type,
    fromDate: r.from_date,
    toDate: r.to_date,
    periodLabel: r.period_label,
    runAt: r.run_at,
    status: r.status,
    errorMessage: r.error_message,
    matchedCount: r.matched_count,
    nullMatchCount: r.null_match_count,
    mismatchCount: r.mismatch_count,
    onlyInDbCount: r.only_in_db_count,
    onlyInTallyCount: r.only_in_tally_count,
    detailMatchedCount: r.detail_matched_count,
    detailMismatchCount: r.detail_mismatch_count,
    detailOnlyInDbCount: r.detail_only_in_db_count,
    detailOnlyInTallyCount: r.detail_only_in_tally_count,
    details: r.detail_json,
  };
}
