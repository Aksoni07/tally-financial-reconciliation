/**
 * Database reads for the validation layer.
 *
 * Fetches the most recent OK snapshot for a given company + report type +
 * period, then loads its stored lines ordered by line_order.
 *
 * Financial precision
 * ───────────────────
 * amount is selected with ::text to guarantee pg returns it as a string even
 * if the pg type parser for NUMERIC were ever overridden. Never assign to a
 * JavaScript number.
 */

import { Pool } from 'pg';
import { ReportType } from '../extract/store';

/**
 * One stored report line, as returned by the database.
 *
 * rawAmount  — verbatim string from the original Tally XML, preserved for
 *              auditability and display in validation reports.
 * amount     — PostgreSQL NUMERIC(20,2) as a string (e.g. "15828135.60").
 *              Used for amount comparison after decimal normalisation.
 *              NULL if and only if rawAmount is NULL (DB constraint enforces this).
 */
export interface StoredLine {
  lineOrder:    number;
  lineLabel:    string;
  isGroupTotal: boolean;
  amountField:  string;
  rawAmount:    string | null;
  amount:       string | null;
}

/**
 * Thrown when no OK snapshot exists for the requested company + report type
 * + period combination. Propagates to the CLI for a user-friendly message.
 */
export class SnapshotNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotNotFoundError';
    Object.setPrototypeOf(this, SnapshotNotFoundError.prototype);
  }
}

/**
 * Return the id and period_label of the most recently fetched OK snapshot
 * for the given parameters.
 *
 * @throws SnapshotNotFoundError  if no matching OK snapshot exists.
 */
export async function loadSnapshot(
  pool: Pool,
  companyName: string,
  reportType: ReportType,
  fromDate: string,
  toDate: string,
): Promise<{ snapshotId: number; periodLabel: string | null }> {
  const result = await pool.query<{ id: number; period_label: string | null }>(
    `SELECT rs.id, rs.period_label
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      WHERE c.tally_name = $1
        AND rs.report_type = $2
        AND rs.from_date   = $3
        AND rs.to_date     = $4
        AND rs.status      = 'OK'
      ORDER BY rs.fetched_at DESC
      LIMIT 1`,
    [companyName, reportType, fromDate, toDate],
  );

  if (result.rows.length === 0) {
    throw new SnapshotNotFoundError(
      `No OK snapshot found for company "${companyName}", ` +
      `report type ${reportType}, period ${fromDate} to ${toDate}`,
    );
  }

  const row = result.rows[0];
  return { snapshotId: row.id, periodLabel: row.period_label };
}

/**
 * Load all report lines for a snapshot, ordered by line_order ascending.
 */
export async function loadSnapshotLines(
  pool: Pool,
  snapshotId: number,
): Promise<StoredLine[]> {
  const result = await pool.query<{
    line_order:     number;
    line_label:     string;
    is_group_total: boolean;
    amount_field:   string;
    raw_amount:     string | null;
    amount:         string | null;
  }>(
    `SELECT line_order,
            line_label,
            is_group_total,
            amount_field,
            raw_amount,
            amount::text AS amount
       FROM report_lines
      WHERE snapshot_id = $1
      ORDER BY line_order`,
    [snapshotId],
  );

  return result.rows.map((r) => ({
    lineOrder:    r.line_order,
    lineLabel:    r.line_label,
    isGroupTotal: r.is_group_total,
    amountField:  r.amount_field,
    rawAmount:    r.raw_amount,
    amount:       r.amount,
  }));
}
