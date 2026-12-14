import { Pool, PoolClient } from 'pg';
import { normalizeParentLabel } from './chart_match';

export type GroupMatchStatus = 'NOT_ATTEMPTED' | 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';

export interface MatchCandidateGroup {
  id: number;
  guid: string;
  name: string;
}

export interface SummaryLineToMatch {
  lineOrder: number;
  lineLabel: string;
  isGroupTotal: boolean;
  amountField: string;
}

export interface GroupMatchOutcome {
  lineOrder: number;
  chartGroupId: number | null;
  matchStatus: GroupMatchStatus;
  /** Required unless matchStatus is 'MATCHED' and no disambiguation was needed, or 'NOT_ATTEMPTED'. */
  matchNote: string | null;
}


export function stripSummaryLinePrefix(label: string): string {
  return label.replace(/^(Add|Less):\s*/, '');
}

export function matchSummaryLines(
  lines: SummaryLineToMatch[],
  groups: MatchCandidateGroup[],
): GroupMatchOutcome[] {
  const byName = new Map<string, MatchCandidateGroup[]>();
  for (const g of groups) {
    const list = byName.get(g.name);
    if (list) list.push(g); else byName.set(g.name, [g]);
  }

  return lines.map((line): GroupMatchOutcome => {

    if (!line.isGroupTotal && line.amountField !== 'PLSUBAMT') {
      return {
        lineOrder: line.lineOrder,
        chartGroupId: null,
        matchStatus: 'NOT_ATTEMPTED',
        matchNote: 'not a group total line (Tally subtotal or a ledger-level line shown without EXPLODEFLAG)',
      };
    }

    const label = normalizeParentLabel(stripSummaryLinePrefix(line.lineLabel));
    const candidates = byName.get(label) ?? [];

    if (candidates.length === 0) {
      return {
        lineOrder: line.lineOrder,
        chartGroupId: null,
        matchStatus: 'UNMATCHED',
        matchNote: `no group named "${label}" in the linked chart extraction`,
      };
    }

    if (candidates.length > 1) {
      return {
        lineOrder: line.lineOrder,
        chartGroupId: null,
        matchStatus: 'AMBIGUOUS',
        matchNote:
          `${candidates.length} groups named "${label}" exist in the linked chart extraction, ` +
          `with no further signal to disambiguate: ${candidates.map((c) => c.guid).join(', ')}`,
      };
    }

    return {
      lineOrder: line.lineOrder,
      chartGroupId: candidates[0].id,
      matchStatus: 'MATCHED',
      matchNote: null,
    };
  });
}


async function writeSummaryLineOutcomes(
  pool: Pool, snapshotId: number, outcomes: GroupMatchOutcome[],
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const o of outcomes) {
      await client.query(
        `UPDATE report_lines
            SET chart_group_id = $3, match_status = $4, match_note = $5
          WHERE snapshot_id = $1 AND line_order = $2`,
        [snapshotId, o.lineOrder, o.chartGroupId, o.matchStatus, o.matchNote],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* intentionally silent */ }
    throw err;
  } finally {
    client.release();
  }
}


export async function matchSnapshotSummaryLines(pool: Pool, snapshotId: number): Promise<{
  attempted: number;
  matched: number;
  unmatched: number;
  ambiguous: number;
}> {
  const snap = await pool.query<{ chart_extraction_id: number | null }>(
    `SELECT chart_extraction_id FROM report_snapshots WHERE id = $1`,
    [snapshotId],
  );
  if (snap.rows.length === 0) {
    throw new Error(`report_snapshots.id=${snapshotId} does not exist`);
  }
  const extractionId = snap.rows[0].chart_extraction_id;

  const lineRows = await pool.query<{ line_order: number; line_label: string; is_group_total: boolean; amount_field: string }>(
    `SELECT line_order, line_label, is_group_total, amount_field
       FROM report_lines WHERE snapshot_id = $1 ORDER BY line_order`,
    [snapshotId],
  );
  const lines = lineRows.rows.map((r) => ({
    lineOrder: r.line_order, lineLabel: r.line_label, isGroupTotal: r.is_group_total, amountField: r.amount_field,
  }));

  if (extractionId === null) {
    const outcomes: GroupMatchOutcome[] = lines.map((line) => ({
      lineOrder: line.lineOrder,
      chartGroupId: null,
      matchStatus: 'NOT_ATTEMPTED',
      matchNote: (line.isGroupTotal || line.amountField === 'PLSUBAMT')
        ? 'no chart extraction linked to this snapshot'
        : 'not a group total line (Tally subtotal or a ledger-level line shown without EXPLODEFLAG)',
    }));
    await writeSummaryLineOutcomes(pool, snapshotId, outcomes);
    return { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 };
  }

  const groupRows = await pool.query<{ id: number; guid: string; name: string }>(
    `SELECT id, guid, name FROM chart_groups WHERE extraction_id = $1`,
    [extractionId],
  );

  const outcomes = matchSummaryLines(
    lines,
    groupRows.rows.map((r) => ({ id: r.id, guid: r.guid, name: r.name })),
  );

  await writeSummaryLineOutcomes(pool, snapshotId, outcomes);

  const attempted = outcomes.filter((o) => o.matchStatus !== 'NOT_ATTEMPTED');
  return {
    attempted: attempted.length,
    matched: attempted.filter((o) => o.matchStatus === 'MATCHED').length,
    unmatched: attempted.filter((o) => o.matchStatus === 'UNMATCHED').length,
    ambiguous: attempted.filter((o) => o.matchStatus === 'AMBIGUOUS').length,
  };
}
