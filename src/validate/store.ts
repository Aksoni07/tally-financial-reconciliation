/**
 * Database persistence for validation runs.
 *
 * Single auto-committed INSERT — no transaction needed (one row).
 *
 * On the error path (live fetch failed, parse failed, or empty-report guard
 * triggered), result is null and errorMessage carries the message. The row
 * is written with status='ERROR' and all counts at 0, detail_json=[].
 */

import { Pool } from 'pg';
import { CompareResult } from './compare';

/**
 * Insert one validation_runs row and return its id.
 *
 * @param result       Comparison result, or null on error.
 * @param errorMessage Error message, or null on success.
 */
export async function saveValidationRun(
  pool: Pool,
  snapshotId: number,
  result: CompareResult | null,
  errorMessage: string | null,
): Promise<number> {
  const status = result !== null ? result.status : 'ERROR';
  // matched_count = numeric matches + null-to-null matches.
  // Both are "consistent" lines (no disagreement between stored and live).
  // The distinction is preserved in detail_json via MATCH vs NULL_MATCH result
  // types; the column retains its original semantics of "lines that agree".
  const matched     = (result?.matched ?? 0) + (result?.nullMatches ?? 0);
  // result.mismatches counts both MISMATCH and STRUCTURAL_CHANGE entries.
  // The validation_runs schema has no separate structural_change_count column,
  // so both are merged into mismatch_count. The detail_json array preserves
  // the distinction for per-line inspection.
  const mismatches  = result?.mismatches  ?? 0;
  const onlyInDb    = result?.onlyInDb    ?? 0;
  const onlyInTally = result?.onlyInTally ?? 0;
  const detailJson  = result !== null ? JSON.stringify(result.details) : '[]';

  const res = await pool.query<{ id: number }>(
    `INSERT INTO validation_runs
       (snapshot_id, status, error_message,
        matched_count, mismatch_count, only_in_db_count, only_in_tally_count,
        detail_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      snapshotId,
      status,
      errorMessage,
      matched,
      mismatches,
      onlyInDb,
      onlyInTally,
      detailJson,
    ],
  );

  return res.rows[0].id;
}
