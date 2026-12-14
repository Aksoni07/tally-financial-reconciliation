/**
 * Tests for src/extract/chart_voucher_match.ts — Phase C1b's deterministic,
 * never-fabricate voucher-ledger-entry ↔ chart-ledger matching. Mocked pool
 * for the DB wrapper; no live Postgres required here (see
 * tests/db/chart_triggers.test.ts for the migration-008 trigger behavior,
 * and a dedicated live-DB section appended there for this wrapper).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import {
  matchSavedVoucherEntriesForChartExtraction,
  matchVoucherLedgerEntries,
  matchVoucherExtractionLedgerEntries,
  MatchCandidateLedger,
} from '../../src/extract/chart_voucher_match';

function ledger(id: number, guid: string, name: string): MatchCandidateLedger {
  return { id, guid, name };
}

// ── Pure function: matchVoucherLedgerEntries ─────────────────────────────────

test('a unique ledger name → MATCHED, note carries the chart extraction id, as-of date, and the historical-name caveat', () => {
  const out = matchVoucherLedgerEntries(
    [{ entryId: 1, ledgerName: 'Bank Charges' }],
    [ledger(10, 'g1', 'Bank Charges')],
    42,
    '2021-03-31',
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartLedgerId, 10);
  assert.match(out[0].matchNote, /chart extraction 42/);
  assert.match(out[0].matchNote, /2021-03-31/);
  assert.match(out[0].matchNote, /does not prove ledger names remained unchanged/);
});

test('a null as-of date (Group-only extraction) still produces a note, worded accordingly', () => {
  const out = matchVoucherLedgerEntries(
    [{ entryId: 1, ledgerName: 'Bank Charges' }],
    [ledger(10, 'g1', 'Bank Charges')],
    42,
    null,
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.match(out[0].matchNote, /unknown date/);
});

test('zero candidates → UNMATCHED, chart_ledger_id stays null, never a guess', () => {
  const out = matchVoucherLedgerEntries(
    [{ entryId: 1, ledgerName: 'Nonexistent Ledger' }],
    [ledger(10, 'g1', 'Bank Charges')],
    42,
    '2021-03-31',
  );
  assert.equal(out[0].matchStatus, 'UNMATCHED');
  assert.equal(out[0].chartLedgerId, null);
  assert.match(out[0].matchNote, /no ledger named/);
});

test('duplicate ledger name → AMBIGUOUS, never the first candidate silently picked', () => {
  const out = matchVoucherLedgerEntries(
    [{ entryId: 1, ledgerName: 'Rent' }],
    [ledger(10, 'g1', 'Rent'), ledger(11, 'g2', 'Rent')],
    42,
    '2021-03-31',
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartLedgerId, null);
  assert.match(out[0].matchNote, /2 ledgers named "Rent"/);
  assert.match(out[0].matchNote, /no parent\/group context/);
});

test('multiple entries are matched independently in one call', () => {
  const out = matchVoucherLedgerEntries(
    [
      { entryId: 1, ledgerName: 'Bank Charges' },
      { entryId: 2, ledgerName: 'Nonexistent' },
      { entryId: 3, ledgerName: 'Rent' },
    ],
    [ledger(10, 'g1', 'Bank Charges'), ledger(11, 'g2', 'Rent'), ledger(12, 'g3', 'Rent')],
    42,
    '2021-03-31',
  );
  assert.equal(out.length, 3);
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[1].matchStatus, 'UNMATCHED');
  assert.equal(out[2].matchStatus, 'AMBIGUOUS');
});

test('whitespace in a stored ledger_name is trimmed before comparison (defensive — the parser already trims)', () => {
  const out = matchVoucherLedgerEntries(
    [{ entryId: 1, ledgerName: '  Bank Charges  ' }],
    [ledger(10, 'g1', 'Bank Charges')],
    42,
    '2021-03-31',
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
});

// ── DB wrapper: matchVoucherExtractionLedgerEntries (mocked pool) ───────────

interface MockScenario {
  voucherExtractionExists?: boolean;
  chartExtractionExists?: boolean;
  voucherCompanyId?: number;
  chartCompanyId?: number;
  balanceToDate?: string | null;
  balanceFromDate?: string | null;
  entries?: { id: number; ledger_name: string }[];
  chartLedgers?: { id: number; guid: string; name: string }[];
}

function mockPool(s: MockScenario) {
  const rows = (r: unknown[]) => ({ rows: r, rowCount: r.length, command: '', oid: 0, fields: [] });
  const queries: { text: string; values?: unknown[] }[] = [];
  const updates: { id: number; chart_ledger_id: number | null; match_status: string; match_note: string; matched_chart_extraction_id: number | null }[] = [];
  const associations: { entry_id: number; chart_extraction_id: number; chart_ledger_id: number | null; match_status: string }[] = [];

  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (text.includes('SELECT id, company_id FROM voucher_extractions')) {
      return rows(s.voucherExtractionExists === false ? [] : [{
        id: values![0], company_id: s.voucherCompanyId ?? 1,
      }]);
    }
    if (text.includes('SELECT id, company_id,') && text.includes('FROM chart_extractions')) {
      return rows(s.chartExtractionExists === false ? [] : [{
        id: values![0],
        company_id: s.chartCompanyId ?? 1,
        balance_from_date: s.balanceFromDate === undefined ? '2021-03-01' : s.balanceFromDate,
        balance_to_date: s.balanceToDate === undefined ? '2021-03-31' : s.balanceToDate,
        status: 'OK',
      }]);
    }
    if (text.includes('SELECT balance_to_date::text')) {
      return rows(s.chartExtractionExists === false ? [] : [{
        balance_to_date: s.balanceToDate === undefined ? '2021-03-31' : s.balanceToDate,
        company_id: s.chartCompanyId ?? 1,
      }]);
    }
    if (text.includes('SELECT DISTINCT ON (v.guid)')) {
      return rows(s.entries ?? []);
    }
    if (text.includes('FROM voucher_ledger_entries e') && text.includes('JOIN vouchers v')) {
      return rows(s.entries ?? []);
    }
    if (text.includes('FROM chart_ledgers WHERE extraction_id')) {
      return rows(s.chartLedgers ?? []);
    }
    if (typeof text === 'string' && text.trim().toUpperCase() === 'BEGIN') return rows([]);
    if (typeof text === 'string' && text.trim().toUpperCase() === 'COMMIT') return rows([]);
    if (typeof text === 'string' && text.trim().toUpperCase() === 'ROLLBACK') return rows([]);
    // Both writes below are bulk (one call, parallel arrays, for every matched entry at once) —
    // unzipped here back into one associations/updates entry per voucher_ledger_entry, so the
    // existing per-entry assertions below don't need to know the writes are now batched.
    if (text.includes('INSERT INTO voucher_entry_chart_matches')) {
      const [entryIds, chartExtractionId, chartLedgerIds, matchStatuses] =
        values as [number[], number, (number | null)[], string[]];
      entryIds.forEach((entryId, i) => {
        associations.push({
          entry_id: entryId,
          chart_extraction_id: chartExtractionId,
          chart_ledger_id: chartLedgerIds[i],
          match_status: matchStatuses[i],
        });
      });
      return rows([]);
    }
    if (text.includes('UPDATE voucher_ledger_entries')) {
      const [entryIds, chartLedgerIds, matchStatuses, matchNotes, chartExtractionId] =
        values as [number[], (number | null)[], string[], string[], number];
      entryIds.forEach((entryId, i) => {
        updates.push({
          id: entryId,
          chart_ledger_id: chartLedgerIds[i],
          match_status: matchStatuses[i],
          match_note: matchNotes[i],
          matched_chart_extraction_id: chartExtractionId,
        });
      });
      return rows([]);
    }
    return rows([]);
  };

  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, updates, associations, queries };
}

test('wrapper: nonexistent voucher extraction id throws, writes nothing', async () => {
  const { pool, updates } = mockPool({ voucherExtractionExists: false });
  await assert.rejects(() => matchVoucherExtractionLedgerEntries(pool, 999, 1), /voucher_extractions.id=999 does not exist/);
  assert.equal(updates.length, 0);
});

test('wrapper: nonexistent chart extraction id throws, writes nothing', async () => {
  const { pool, updates } = mockPool({ chartExtractionExists: false });
  await assert.rejects(() => matchVoucherExtractionLedgerEntries(pool, 1, 999), /chart_extractions.id=999 does not exist/);
  assert.equal(updates.length, 0);
});

test('wrapper: rejects extractions from different companies before writing any matches', async () => {
  const { pool, updates } = mockPool({ voucherCompanyId: 1, chartCompanyId: 2 });
  await assert.rejects(
    () => matchVoucherExtractionLedgerEntries(pool, 5, 42),
    /belong to different companies/,
  );
  assert.equal(updates.length, 0);
});

test('wrapper: matches every entry, persists per-chart outcomes and legacy fields, returns accurate counts', async () => {
  const { pool, updates, associations } = mockPool({
    entries: [
      { id: 1, ledger_name: 'Bank Charges' },
      { id: 2, ledger_name: 'Nonexistent' },
      { id: 3, ledger_name: 'Rent' },
    ],
    chartLedgers: [
      { id: 10, guid: 'g1', name: 'Bank Charges' },
      { id: 11, guid: 'g2', name: 'Rent' },
      { id: 12, guid: 'g3', name: 'Rent' },
    ],
    balanceToDate: '2021-03-31',
  });

  const result = await matchVoucherExtractionLedgerEntries(pool, 5, 42);
  assert.deepEqual(result, { attempted: 3, matched: 1, unmatched: 1, ambiguous: 1 });

  assert.equal(updates.length, 3);
  assert.deepEqual(associations.map((a) => [a.entry_id, a.chart_extraction_id, a.match_status]), [
    [1, 42, 'MATCHED'], [2, 42, 'UNMATCHED'], [3, 42, 'AMBIGUOUS'],
  ]);
  const byId = new Map(updates.map((u) => [u.id, u]));
  assert.equal(byId.get(1)!.chart_ledger_id, 10);
  assert.equal(byId.get(1)!.match_status, 'MATCHED');
  assert.equal(byId.get(1)!.matched_chart_extraction_id, 42);
  assert.match(byId.get(1)!.match_note, /chart extraction 42/);

  assert.equal(byId.get(2)!.chart_ledger_id, null);
  assert.equal(byId.get(2)!.match_status, 'UNMATCHED');
  assert.equal(byId.get(2)!.matched_chart_extraction_id, 42); // still recorded — an attempt was made, even though it failed

  assert.equal(byId.get(3)!.chart_ledger_id, null);
  assert.equal(byId.get(3)!.match_status, 'AMBIGUOUS');
  assert.equal(byId.get(3)!.matched_chart_extraction_id, 42);
});

test('wrapper: zero entries for this voucher extraction → zero writes, zero counts, no error', async () => {
  const { pool, updates } = mockPool({ entries: [], chartLedgers: [{ id: 10, guid: 'g1', name: 'Bank Charges' }] });
  const result = await matchVoucherExtractionLedgerEntries(pool, 5, 42);
  assert.deepEqual(result, { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 });
  assert.equal(updates.length, 0);
});

test('wrapper: repeating the same explicit match only updates the existing entries and preserves the same outcomes', async () => {
  const { pool, updates, associations } = mockPool({
    entries: [{ id: 1, ledger_name: 'Employee Salaries' }],
    chartLedgers: [{ id: 10, guid: 'salary-guid', name: 'Employee Salaries' }],
  });
  const first = await matchVoucherExtractionLedgerEntries(pool, 40, 499);
  const second = await matchVoucherExtractionLedgerEntries(pool, 40, 499);

  assert.deepEqual(first, { attempted: 1, matched: 1, unmatched: 0, ambiguous: 0 });
  assert.deepEqual(second, first);
  assert.equal(updates.length, 2);
  assert.equal(updates[0].id, updates[1].id);
  assert.equal(updates[0].match_status, updates[1].match_status);
  assert.equal(updates[0].matched_chart_extraction_id, updates[1].matched_chart_extraction_id);
  assert.deepEqual(associations.map((a) => a.chart_extraction_id), [499, 499]);
});

test('wrapper: matching another chart extraction preserves the earlier chart association', async () => {
  const { pool, updates, associations } = mockPool({
    entries: [{ id: 1, ledger_name: 'Owner Capital' }],
    chartLedgers: [{ id: 10, guid: 'capital-guid', name: 'Owner Capital' }],
  });
  await matchVoucherExtractionLedgerEntries(pool, 40, 500);
  await matchVoucherExtractionLedgerEntries(pool, 40, 503);

  assert.deepEqual(associations.map((a) => [a.entry_id, a.chart_extraction_id, a.chart_ledger_id]), [
    [1, 500, 10], [1, 503, 10],
  ]);
  assert.equal(updates.at(-1)?.matched_chart_extraction_id, 503);
});

test('new chart extraction matches saved in-range voucher entries across extractions, once per Tally voucher entry', async () => {
  const { pool, associations, queries } = mockPool({
    entries: [
      { id: 1, ledger_name: "Owner's Capital" },
      { id: 2, ledger_name: 'Missing Ledger' },
      { id: 3, ledger_name: 'Rent' },
    ],
    chartLedgers: [
      { id: 10, guid: 'capital-guid', name: "Owner's Capital" },
      { id: 11, guid: 'rent-a', name: 'Rent' },
      { id: 12, guid: 'rent-b', name: 'Rent' },
    ],
  });

  const result = await matchSavedVoucherEntriesForChartExtraction(pool, 503);

  assert.deepEqual(result, { attempted: 3, matched: 1, unmatched: 1, ambiguous: 1 });
  assert.deepEqual(associations.map((association) => [
    association.entry_id, association.chart_extraction_id, association.match_status,
  ]), [
    [1, 503, 'MATCHED'],
    [2, 503, 'UNMATCHED'],
    [3, 503, 'AMBIGUOUS'],
  ]);
  const savedVoucherQuery = queries.find((query) => query.text.includes('SELECT DISTINCT ON (v.guid)'));
  assert.ok(savedVoucherQuery);
  assert.match(savedVoucherQuery!.text, /vx\.company_id = \$1/);
  assert.match(savedVoucherQuery!.text, /vx\.status = 'OK'/);
  assert.match(savedVoucherQuery!.text, /v\.voucher_date BETWEEN \$2::date AND \$3::date/);
  assert.match(savedVoucherQuery!.text, /vx\.fetched_at DESC, vx\.id DESC/);
  assert.deepEqual(savedVoucherQuery!.values, [1, '2021-03-01', '2021-03-31']);
});

test('group-only chart extraction has no voucher period to match', async () => {
  const { pool, queries, associations } = mockPool({ balanceFromDate: null, balanceToDate: null });
  const result = await matchSavedVoucherEntriesForChartExtraction(pool, 503);

  assert.deepEqual(result, { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 });
  assert.equal(queries.some((query) => query.text.includes('SELECT DISTINCT ON (v.guid)')), false);
  assert.equal(associations.length, 0);
});
