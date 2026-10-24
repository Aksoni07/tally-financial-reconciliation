/**
 * Database persistence for report snapshots and lines.
 *
 * Lifecycle recap (matches report_snapshots.status CHECK constraint):
 *
 *   1. createPendingSnapshot  → INSERT with status='PENDING' (auto-committed).
 *      Written before Tally is contacted so a record always exists even if the
 *      process is killed mid-extraction.
 *
 *   2a. finalizeSnapshot      → BEGIN / INSERT all lines / UPDATE status='OK'
 *                               / COMMIT (single atomic transaction).
 *       If any step fails the transaction rolls back; the snapshot stays
 *       PENDING. The caller must then call failSnapshot.
 *
 *   2b. failSnapshot          → plain UPDATE status='ERROR' (auto-committed).
 *       Called for any failure after step 1. Stores the error message and
 *       whatever raw_response was available.
 *
 * Financial precision
 * ───────────────────
 * raw_amount is stored verbatim (string | null) as returned by the parser.
 * amount is the NUMERIC(20,2) column. The string is trimmed before sending to
 * PostgreSQL; the database performs the decimal conversion. No JavaScript
 * number arithmetic is performed on financial values.
 *
 * Injectable pool
 * ───────────────
 * All functions accept a Pool parameter so tests can pass a mock without a
 * live PostgreSQL server.
 */

import { Pool, PoolClient } from 'pg';
import { RawReportLine } from '../tally/types';

export type ReportType = 'PROFIT_AND_LOSS' | 'BALANCE_SHEET';

export interface SnapshotParams {
  /** Tally company name — stored in both companies.name and companies.tally_name. */
  companyName: string;
  reportType: ReportType;
  /** YYYY-MM-DD — the date sent to Tally as SVFROMDATE. */
  fromDate: string;
  /** YYYY-MM-DD — the date sent to Tally as SVTODATE. */
  toDate: string;
  /** Optional human-readable period description (e.g. "This Month (2024-10)"). */
  periodLabel: string | null;
  /** The XML string that will be / was sent to Tally. */
  rawRequest: string;
}

// ── Company lookup / insert ───────────────────────────────────────────────────

/**
 * Return the id of the named company, creating it if it does not exist.
 *
 * Uses tally_name as the unique key. If the company already exists under
 * that name, the display name is updated to match the supplied value
 * (handles case/spacing corrections without losing history).
 *
 * Company-name caveat
 * ───────────────────
 * TallyPrime does not include the active company name in report response XML.
 * The name comes from the --company CLI flag and is stored on trust. It is
 * the operator's responsibility to ensure the correct company is open in
 * TallyPrime before running an extraction.
 */
async function upsertCompany(pool: Pool, companyName: string): Promise<number> {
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

// ── Snapshot operations ───────────────────────────────────────────────────────

/**
 * Upsert the company and insert a PENDING snapshot row, both auto-committed.
 *
 * Returns the new snapshot id.
 */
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

/**
 * Write all parsed lines and flip the snapshot status to OK, atomically.
 *
 * Runs inside a single transaction:
 *   BEGIN → INSERT each line → UPDATE status='OK' → COMMIT
 *
 * If any step throws, the transaction is rolled back. The snapshot stays
 * PENDING; the caller should invoke failSnapshot to record the error.
 *
 * Financial precision:
 *   raw_amount — verbatim string (or null) from the parser.
 *   amount     — PostgreSQL NUMERIC(20,2); derived by trimming rawAmount and
 *                letting the database perform the decimal conversion. No JS
 *                float arithmetic.
 */
export async function finalizeSnapshot(
  pool: Pool,
  snapshotId: number,
  lines: RawReportLine[],
  rawResponse: string,
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');

    for (const line of lines) {
      // Trim potential surrounding whitespace from Tally before DB storage.
      const amount = line.rawAmount !== null ? line.rawAmount.trim() : null;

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
          line.rawAmount,   // verbatim (may include surrounding whitespace)
          amount,           // trimmed — PostgreSQL will coerce to NUMERIC(20,2)
        ],
      );
    }

    await client.query(
      `UPDATE report_snapshots
         SET status = 'OK', raw_response = $2
       WHERE id = $1`,
      [snapshotId, rawResponse],
    );

    await client.query('COMMIT');
  } catch (err) {
    // Ignore ROLLBACK errors so the original exception is always re-thrown.
    // If the connection dropped, PostgreSQL will abort the transaction anyway.
    try { await client.query('ROLLBACK'); } catch { /* intentionally silent */ }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Mark a snapshot as ERROR. Plain auto-committed UPDATE — no transaction.
 *
 * Called whenever extraction fails after the PENDING row has been created.
 * Stores the error message and, where available, the raw Tally response body
 * (useful for diagnosing parse failures or Tally error envelopes).
 */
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
