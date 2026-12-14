import { Pool, PoolClient } from 'pg';

export type VoucherMatchStatus = 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';

export class VoucherChartCompanyMismatchError extends Error {
  constructor(voucherExtractionId: number, chartExtractionId: number) {
    super(
      `Voucher extraction #${voucherExtractionId} and Chart of Accounts extraction #${chartExtractionId} belong to different companies.`,
    );
    this.name = 'VoucherChartCompanyMismatchError';
  }
}

export interface MatchCandidateLedger {
  id: number;
  guid: string;
  name: string;
}

export interface VoucherLedgerEntryToMatch {
  entryId: number;
  ledgerName: string;
}

export interface VoucherMatchOutcome {
  entryId: number;
  chartLedgerId: number | null;
  matchStatus: VoucherMatchStatus;
  /** Always set: carries the historical-name caveat for MATCHED, or the reason for every non-match. Never null. */
  matchNote: string;
}

function matchedNote(chartExtractionId: number, asOfDate: string | null): string {
  const asOf = asOfDate !== null ? ` (ledger names as of ${asOfDate})` : ' (ledger names as of an unknown date — Group-only extraction)';
  return (
    `matched against chart extraction ${chartExtractionId}${asOf}. ` +
    'A single chart snapshot does not prove ledger names remained unchanged throughout the ' +
    'financial year this voucher belongs to; this match reflects only the chosen extraction.'
  );
}

export function matchVoucherLedgerEntries(
  entries: VoucherLedgerEntryToMatch[],
  ledgers: MatchCandidateLedger[],
  chartExtractionId: number,
  chartExtractionAsOf: string | null,
): VoucherMatchOutcome[] {
  const byName = new Map<string, MatchCandidateLedger[]>();
  for (const l of ledgers) {
    const g = byName.get(l.name);
    if (g) g.push(l); else byName.set(l.name, [l]);
  }

  return entries.map((e): VoucherMatchOutcome => {
    const name = e.ledgerName.trim();
    const candidates = byName.get(name) ?? [];

    if (candidates.length === 0) {
      return {
        entryId: e.entryId,
        chartLedgerId: null,
        matchStatus: 'UNMATCHED',
        matchNote: `no ledger named "${name}" in chart extraction ${chartExtractionId}`,
      };
    }

    if (candidates.length > 1) {
      return {
        entryId: e.entryId,
        chartLedgerId: null,
        matchStatus: 'AMBIGUOUS',
        matchNote:
          `${candidates.length} ledgers named "${name}" in chart extraction ${chartExtractionId} ` +
          `(${candidates.map((c) => c.guid).join(', ')}) — never guessed; a voucher ledger entry ` +
          'carries no parent/group context to disambiguate with, unlike a report line',
      };
    }

    return {
      entryId: e.entryId,
      chartLedgerId: candidates[0].id,
      matchStatus: 'MATCHED',
      matchNote: matchedNote(chartExtractionId, chartExtractionAsOf),
    };
  });
}


async function writeVoucherLedgerEntryOutcomes(
  pool: Pool, chartExtractionId: number, outcomes: VoucherMatchOutcome[],
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    if (outcomes.length > 0) {
      const entryIds = outcomes.map((o) => o.entryId);
      const chartLedgerIds = outcomes.map((o) => o.chartLedgerId);
      const matchStatuses = outcomes.map((o) => o.matchStatus);
      const matchNotes = outcomes.map((o) => o.matchNote);

      await client.query(
        `INSERT INTO voucher_entry_chart_matches
           (voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id, match_status, match_note)
         SELECT entry_id, $2, chart_ledger_id, match_status, match_note
           FROM UNNEST($1::integer[], $3::integer[], $4::text[], $5::text[])
                  AS t(entry_id, chart_ledger_id, match_status, match_note)
         ON CONFLICT (voucher_ledger_entry_id, chart_extraction_id)
         DO UPDATE SET chart_ledger_id = EXCLUDED.chart_ledger_id,
                       match_status = EXCLUDED.match_status,
                       match_note = EXCLUDED.match_note,
                       matched_at = NOW()`,
        [entryIds, chartExtractionId, chartLedgerIds, matchStatuses, matchNotes],
      );
      // Keep the legacy single-match columns in sync; the per-chart association above is authoritative.
      await client.query(
        `UPDATE voucher_ledger_entries e
            SET chart_ledger_id = t.chart_ledger_id, match_status = t.match_status,
                match_note = t.match_note, matched_chart_extraction_id = $5
           FROM UNNEST($1::integer[], $2::integer[], $3::text[], $4::text[])
                  AS t(entry_id, chart_ledger_id, match_status, match_note)
          WHERE e.id = t.entry_id`,
        [entryIds, chartLedgerIds, matchStatuses, matchNotes, chartExtractionId],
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

/** Re-running for the same extraction just overwrites its prior match metadata; no amount is ever written here. Throws if either extraction is missing or they belong to different companies. */
export async function matchVoucherExtractionLedgerEntries(
  pool: Pool, voucherExtractionId: number, chartExtractionId: number,
): Promise<{
  attempted: number;
  matched: number;
  unmatched: number;
  ambiguous: number;
}> {
  const vx = await pool.query<{ id: number; company_id: number }>(
    `SELECT id, company_id FROM voucher_extractions WHERE id = $1`, [voucherExtractionId],
  );
  if (vx.rows.length === 0) {
    throw new Error(`voucher_extractions.id=${voucherExtractionId} does not exist`);
  }

  const ext = await pool.query<{ balance_to_date: string | null; company_id: number }>(
    `SELECT balance_to_date::text AS balance_to_date, company_id FROM chart_extractions WHERE id = $1`,
    [chartExtractionId],
  );
  if (ext.rows.length === 0) {
    throw new Error(`chart_extractions.id=${chartExtractionId} does not exist`);
  }
  if (vx.rows[0].company_id !== ext.rows[0].company_id) {
    throw new VoucherChartCompanyMismatchError(voucherExtractionId, chartExtractionId);
  }
  const asOfDate = ext.rows[0].balance_to_date;

  const entryRows = await pool.query<{ id: number; ledger_name: string }>(
    `SELECT e.id, e.ledger_name
       FROM voucher_ledger_entries e
       JOIN vouchers v ON v.id = e.voucher_id
      WHERE v.extraction_id = $1
      ORDER BY e.id`,
    [voucherExtractionId],
  );

  const ledgerRows = await pool.query<{ id: number; guid: string; name: string }>(
    `SELECT id, guid, name FROM chart_ledgers WHERE extraction_id = $1`,
    [chartExtractionId],
  );

  const outcomes = matchVoucherLedgerEntries(
    entryRows.rows.map((r) => ({ entryId: r.id, ledgerName: r.ledger_name })),
    ledgerRows.rows.map((r) => ({ id: r.id, guid: r.guid, name: r.name })),
    chartExtractionId,
    asOfDate,
  );

  await writeVoucherLedgerEntryOutcomes(pool, chartExtractionId, outcomes);

  return {
    attempted: outcomes.length,
    matched: outcomes.filter((o) => o.matchStatus === 'MATCHED').length,
    unmatched: outcomes.filter((o) => o.matchStatus === 'UNMATCHED').length,
    ambiguous: outcomes.filter((o) => o.matchStatus === 'AMBIGUOUS').length,
  };
}

/** Matches against the newest saved copy of each in-period voucher, so a new chart extraction can reuse earlier voucher extractions without double-counting or linking out-of-period transactions. */
export async function matchSavedVoucherEntriesForChartExtraction(
  pool: Pool, chartExtractionId: number,
): Promise<{
  attempted: number;
  matched: number;
  unmatched: number;
  ambiguous: number;
}> {
  const chart = await pool.query<{
    id: number;
    company_id: number;
    balance_from_date: string | null;
    balance_to_date: string | null;
    status: string;
  }>(
    `SELECT id, company_id,
            balance_from_date::text AS balance_from_date,
            balance_to_date::text AS balance_to_date,
            status
       FROM chart_extractions
      WHERE id = $1`,
    [chartExtractionId],
  );
  if (chart.rows.length === 0) {
    throw new Error(`chart_extractions.id=${chartExtractionId} does not exist`);
  }

  const chartRow = chart.rows[0];
  if (chartRow.status !== 'OK') {
    throw new Error(`chart_extractions.id=${chartExtractionId} is not complete and cannot be matched`);
  }
  if (chartRow.balance_from_date === null || chartRow.balance_to_date === null) {
    return { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 };
  }

  const entryRows = await pool.query<{ id: number; ledger_name: string }>(
    `WITH latest_vouchers AS (
       SELECT DISTINCT ON (v.guid) v.id AS voucher_id, v.guid
         FROM vouchers v
         JOIN voucher_extractions vx ON vx.id = v.extraction_id
        WHERE vx.company_id = $1
          AND vx.status = 'OK'
          AND v.voucher_date BETWEEN $2::date AND $3::date
        ORDER BY v.guid, vx.fetched_at DESC, vx.id DESC
     )
     SELECT e.id, e.ledger_name
       FROM latest_vouchers lv
       JOIN voucher_ledger_entries e ON e.voucher_id = lv.voucher_id
      ORDER BY lv.guid, e.entry_order`,
    [chartRow.company_id, chartRow.balance_from_date, chartRow.balance_to_date],
  );

  const ledgerRows = await pool.query<{ id: number; guid: string; name: string }>(
    `SELECT id, guid, name FROM chart_ledgers WHERE extraction_id = $1`,
    [chartExtractionId],
  );

  const outcomes = matchVoucherLedgerEntries(
    entryRows.rows.map((r) => ({ entryId: r.id, ledgerName: r.ledger_name })),
    ledgerRows.rows.map((r) => ({ id: r.id, guid: r.guid, name: r.name })),
    chartExtractionId,
    chartRow.balance_to_date,
  );

  await writeVoucherLedgerEntryOutcomes(pool, chartExtractionId, outcomes);

  return {
    attempted: outcomes.length,
    matched: outcomes.filter((o) => o.matchStatus === 'MATCHED').length,
    unmatched: outcomes.filter((o) => o.matchStatus === 'UNMATCHED').length,
    ambiguous: outcomes.filter((o) => o.matchStatus === 'AMBIGUOUS').length,
  };
}
