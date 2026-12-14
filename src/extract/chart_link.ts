import { Pool } from 'pg';

export type ChartLinkStatus = 'LINKED' | 'NO_EXTRACTION_AVAILABLE';

export interface ChartLinkResult {
  snapshotId: number;
  status: ChartLinkStatus;
  chartExtractionId: number | null;
}

export class ChartLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChartLinkError';
    Object.setPrototypeOf(this, ChartLinkError.prototype);
  }
}

/** Picks the chart extraction whose balance_to_date matches the snapshot's to_date; ties go to the earliest balance_from_date (widest coverage). Write-once (DB-trigger-enforced): an already-linked snapshot is a no-op. */
export async function linkSnapshotToChartExtraction(
  pool: Pool,
  snapshotId: number,
): Promise<ChartLinkResult> {
  const snap = await pool.query<{
    company_id: number; to_date: string; chart_extraction_id: number | null; chart_link_status: ChartLinkStatus | 'NOT_REQUESTED';
  }>(
    `SELECT company_id, to_date::text AS to_date, chart_extraction_id, chart_link_status
       FROM report_snapshots WHERE id = $1`,
    [snapshotId],
  );
  if (snap.rows.length === 0) {
    throw new ChartLinkError(`report_snapshots.id=${snapshotId} does not exist`);
  }
  const row = snap.rows[0];

  if (row.chart_extraction_id !== null) {
    return { snapshotId, status: 'LINKED', chartExtractionId: row.chart_extraction_id };
  }

  const candidate = await pool.query<{ id: number }>(
    `SELECT id FROM chart_extractions
      WHERE company_id = $1 AND balance_to_date = $2 AND status IN ('OK', 'PARTIAL')
      ORDER BY balance_from_date ASC, fetched_at DESC
      LIMIT 1`,
    [row.company_id, row.to_date],
  );

  if (candidate.rows.length === 0) {
    await pool.query(
      `UPDATE report_snapshots SET chart_link_status = 'NO_EXTRACTION_AVAILABLE' WHERE id = $1`,
      [snapshotId],
    );
    return { snapshotId, status: 'NO_EXTRACTION_AVAILABLE', chartExtractionId: null };
  }

  const chartExtractionId = candidate.rows[0].id;
  await pool.query(
    `UPDATE report_snapshots
        SET chart_extraction_id = $2, chart_link_status = 'LINKED'
      WHERE id = $1`,
    [snapshotId, chartExtractionId],
  );
  return { snapshotId, status: 'LINKED', chartExtractionId };
}
