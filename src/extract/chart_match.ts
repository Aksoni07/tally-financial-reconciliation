import { Pool, PoolClient } from 'pg';
import type { MatchCandidateGroup } from './chart_group_match';


export type MatchStatus = 'NOT_ATTEMPTED' | 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';

export interface MatchCandidateLedger {
  id: number;
  guid: string;
  name: string;
  parentGroupName: string | null;
}

export interface DetailLineToMatch {
  detailOrder: number;
  lineLabel: string;
  parentLabel: string;
}

export interface MatchOutcome {
  detailOrder: number;
  chartLedgerId: number | null;

  chartGroupId: number | null;
  matchStatus: MatchStatus;
  matchNote: string | null;
}

export function normalizeParentLabel(parentLabel: string): string {
  return parentLabel.trim().replace(/\s*:$/, '');
}

export function matchDetailLines(
  details: DetailLineToMatch[],
  ledgers: MatchCandidateLedger[],
  groups: MatchCandidateGroup[] = [],
): MatchOutcome[] {
  const byName = new Map<string, MatchCandidateLedger[]>();
  for (const l of ledgers) {
    const g = byName.get(l.name);
    if (g) g.push(l); else byName.set(l.name, [l]);
  }

  const byGroupName = new Map<string, MatchCandidateGroup[]>();
  for (const g of groups) {
    const list = byGroupName.get(g.name);
    if (list) list.push(g); else byGroupName.set(g.name, [g]);
  }

  return details.map((d): MatchOutcome => {
    const label = d.lineLabel.trim();
    const normalizedParent = normalizeParentLabel(d.parentLabel);
    const candidates = byName.get(label) ?? [];

    if (candidates.length === 0) {
      const groupCandidates = byGroupName.get(label) ?? [];
      if (groupCandidates.length === 1) {
        return {
          detailOrder: d.detailOrder,
          chartLedgerId: null,
          chartGroupId: groupCandidates[0].id,
          matchStatus: 'MATCHED',
          matchNote: 'matched as a chart-of-accounts group, not a ledger (no individual ledger exists under this group)',
        };
      }
      if (groupCandidates.length > 1) {
        return {
          detailOrder: d.detailOrder,
          chartLedgerId: null,
          chartGroupId: null,
          matchStatus: 'AMBIGUOUS',
          matchNote:
            `${groupCandidates.length} groups named "${label}" exist in the linked chart extraction, ` +
            `with no further signal to disambiguate: ${groupCandidates.map((c) => c.guid).join(', ')}`,
        };
      }
      return {
        detailOrder: d.detailOrder,
        chartLedgerId: null,
        chartGroupId: null,
        matchStatus: 'UNMATCHED',
        matchNote: `no ledger named "${label}" in the linked chart extraction`,
      };
    }

    const comparable = candidates.filter((c) => c.parentGroupName !== null);
    const matchingParent = comparable.filter((c) => c.parentGroupName === normalizedParent);

    if (matchingParent.length === 1) {
      const note = candidates.length > 1
        ? `disambiguated by parent among ${candidates.length} name-candidates`
        : null;
      return {
        detailOrder: d.detailOrder,
        chartLedgerId: matchingParent[0].id,
        chartGroupId: null,
        matchStatus: 'MATCHED',
        matchNote: note,
      };
    }

    if (matchingParent.length > 1) {
      return {
        detailOrder: d.detailOrder,
        chartLedgerId: null,
        chartGroupId: null,
        matchStatus: 'AMBIGUOUS',
        matchNote:
          `${matchingParent.length} ledgers named "${label}" under parent "${normalizedParent}" ` +
          `are true duplicates under the same parent: ${matchingParent.map((c) => c.guid).join(', ')}`,
      };
    }

    if (comparable.length === 0) {
      return {
        detailOrder: d.detailOrder,
        chartLedgerId: null,
        chartGroupId: null,
        matchStatus: 'AMBIGUOUS',
        matchNote:
          `ledger named "${label}" found (${candidates.map((c) => c.guid).join(', ')}) but its own ` +
          'parent link did not resolve, so it cannot be corroborated against report parent ' +
          `"${normalizedParent}"`,
      };
    }

    return {
      detailOrder: d.detailOrder,
      chartLedgerId: null,
      chartGroupId: null,
      matchStatus: 'AMBIGUOUS',
      matchNote:
        `${candidates.length} ledger(s) named "${label}" found, but none under report parent ` +
        `"${normalizedParent}": ${comparable.map((c) => `${c.guid} (parent "${c.parentGroupName}")`).join(', ')}`,
    };
  });
}

/** Writes every outcome inside one transaction so a snapshot's detail lines update all-or-nothing. */
async function writeDetailLineOutcomes(
  pool: Pool, snapshotId: number, outcomes: MatchOutcome[],
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const o of outcomes) {
      await client.query(
        `UPDATE report_detail_lines
            SET chart_ledger_id = $3, chart_group_id = $4, match_status = $5, match_note = $6
          WHERE snapshot_id = $1 AND detail_order = $2`,
        [snapshotId, o.detailOrder, o.chartLedgerId, o.chartGroupId, o.matchStatus, o.matchNote],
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

export async function matchSnapshotDetailLines(pool: Pool, snapshotId: number): Promise<{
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

  const detailRows = await pool.query<{ detail_order: number; line_label: string; parent_label: string }>(
    `SELECT detail_order, line_label, parent_label
       FROM report_detail_lines WHERE snapshot_id = $1 ORDER BY detail_order`,
    [snapshotId],
  );

  if (extractionId === null) {
    const outcomes: MatchOutcome[] = detailRows.rows.map((r) => ({
      detailOrder: r.detail_order,
      chartLedgerId: null,
      chartGroupId: null,
      matchStatus: 'NOT_ATTEMPTED',
      matchNote: 'no chart extraction linked to this snapshot',
    }));
    await writeDetailLineOutcomes(pool, snapshotId, outcomes);
    return { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 };
  }

  const ledgerRows = await pool.query<{
    id: number; guid: string; name: string; parent_group_name: string | null;
  }>(
    `SELECT cl.id, cl.guid, cl.name, cg.name AS parent_group_name
       FROM chart_ledgers cl
       LEFT JOIN chart_groups cg
         ON cg.extraction_id = cl.extraction_id AND cg.guid = cl.parent_group_guid
      WHERE cl.extraction_id = $1`,
    [extractionId],
  );

  const groupRows = await pool.query<{ id: number; guid: string; name: string }>(
    `SELECT id, guid, name FROM chart_groups WHERE extraction_id = $1`,
    [extractionId],
  );

  const outcomes = matchDetailLines(
    detailRows.rows.map((r) => ({
      detailOrder: r.detail_order, lineLabel: r.line_label, parentLabel: r.parent_label,
    })),
    ledgerRows.rows.map((r) => ({
      id: r.id, guid: r.guid, name: r.name, parentGroupName: r.parent_group_name,
    })),
    groupRows.rows.map((r) => ({ id: r.id, guid: r.guid, name: r.name })),
  );

  await writeDetailLineOutcomes(pool, snapshotId, outcomes);

  return {
    attempted: outcomes.length,
    matched: outcomes.filter((o) => o.matchStatus === 'MATCHED').length,
    unmatched: outcomes.filter((o) => o.matchStatus === 'UNMATCHED').length,
    ambiguous: outcomes.filter((o) => o.matchStatus === 'AMBIGUOUS').length,
  };
}
