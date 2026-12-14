/**
 * Integration tests for extractReport's wiring of chart-of-accounts linking
 * and ledger matching (src/extract/extract.ts, step 5) — the part that was
 * deliberately left unwired in the first B1 pass and is now wired in.
 *
 * All DB interaction is mocked; no live Tally or PostgreSQL required. The
 * mock models just enough of chart_extractions/chart_ledgers/chart_groups
 * to drive linkSnapshotToChartExtraction / matchSnapshotDetailLines exactly
 * as they query a real database (see src/extract/chart_link.ts,
 * chart_match.ts for the exact SQL these branches mirror).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { extractReport } from '../../src/extract/extract';
import { fromExplicitDates } from '../../src/extract/periods';

const COMPANY = 'Any Company';
const DEC_2020 = fromExplicitDates('2020-12-01', '2020-12-31');

/** A minimal exploded P&L response: one summary line, two detail lines. */
function explodedXml(opts: { secondLedgerName?: string } = {}): string {
  const second = opts.secondLedgerName ?? 'Mystery Ledger';
  return `<ENVELOPE>
    <DSPACCNAME><DSPDISPNAME>Sales Accounts</DSPDISPNAME></DSPACCNAME>
    <PLAMT><PLSUBAMT></PLSUBAMT><BSMAINAMT>1000.00</BSMAINAMT></PLAMT>
    <BSNAME><DSPACCNAME><DSPDISPNAME>Sales</DSPDISPNAME></DSPACCNAME></BSNAME>
    <BSAMT><BSSUBAMT>600.00</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>
    <BSNAME><DSPACCNAME><DSPDISPNAME>${second}</DSPDISPNAME></DSPACCNAME></BSNAME>
    <BSAMT><BSSUBAMT>400.00</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>
  </ENVELOPE>`;
}

interface Rec { text: string; values?: unknown[] }
type Row = Record<string, unknown>;

interface MockOpts {
  snapshotId?: number;
  /** The chart_extractions row that would satisfy the exact balance_to_date lookup, or null for none available. */
  chartExtraction?: { id: number } | null;
  /** chart_ledgers (joined with chart_groups) belonging to that extraction. */
  ledgers?: { id: number; guid: string; name: string; parent_group_name: string | null }[];
  /** chart_groups belonging to that extraction, for group matching (B2.1). */
  groups?: { id: number; guid: string; name: string }[];
  toDate?: string;
  /** Detail lines as they would be read back from report_detail_lines for matching. */
  detailLines?: { detail_order: number; line_label: string; parent_label: string }[];
  /** Summary (report_lines) rows as they would be read back for group matching. */
  summaryLines?: { line_order: number; line_label: string; is_group_total: boolean }[];
}

function mockPool(opts: MockOpts = {}) {
  const queries: Rec[] = [];
  const snapshotId = opts.snapshotId ?? 50;
  const rows = (r: Row[]) => ({ rows: r, rowCount: r.length, command: '', oid: 0, fields: [] });

  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });

    if (text.includes('INSERT INTO companies')) return rows([{ id: 1 }]);
    if (text.includes('INSERT INTO report_snapshots')) return rows([{ id: snapshotId }]);

    // chart_link.ts
    if (text.includes('SELECT company_id, to_date::text')) {
      return rows([{ company_id: 1, to_date: opts.toDate ?? '2020-12-31', chart_extraction_id: null, chart_link_status: 'NOT_REQUESTED' }]);
    }
    if (text.includes('FROM chart_extractions') && text.includes('WHERE company_id')) {
      return rows(opts.chartExtraction ? [{ id: opts.chartExtraction.id }] : []);
    }

    // chart_match.ts
    if (text.includes('SELECT chart_extraction_id FROM report_snapshots')) {
      return rows([{ chart_extraction_id: opts.chartExtraction?.id ?? null }]);
    }
    if (text.includes('FROM report_detail_lines WHERE snapshot_id') && text.includes('ORDER BY detail_order')) {
      return rows((opts.detailLines ?? []) as unknown as Row[]);
    }
    if (text.includes('FROM chart_ledgers cl')) {
      return rows((opts.ledgers ?? []) as unknown as Row[]);
    }

    // chart_group_match.ts (B2.1)
    if (text.includes('SELECT line_order, line_label, is_group_total')) {
      return rows((opts.summaryLines ?? []) as unknown as Row[]);
    }
    if (text.includes('SELECT id, guid, name FROM chart_groups')) {
      return rows((opts.groups ?? []) as unknown as Row[]);
    }

    return rows([]); // BEGIN / COMMIT / line & detail inserts / UPDATEs — none need a return value here
  };

  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

// ── Successful association during the normal workflow ──────────────────────

test('chart link + ledger match + group match: successful association, MATCHED and UNMATCHED both recorded at both levels', async () => {
  const { pool, queries } = mockPool({
    chartExtraction: { id: 7 },
    ledgers: [{ id: 101, guid: 'g-sales', name: 'Sales', parent_group_name: 'Sales Accounts' }],
    groups: [{ id: 201, guid: 'g-sales-accounts', name: 'Sales Accounts' }],
    detailLines: [
      { detail_order: 1, line_label: 'Sales', parent_label: 'Sales Accounts' },
      { detail_order: 2, line_label: 'Mystery Ledger', parent_label: 'Sales Accounts' },
    ],
    summaryLines: [{ line_order: 1, line_label: 'Sales Accounts', is_group_total: true }],
  });

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.equal(r.status, 'OK');
  assert.deepEqual(r.chartLink, { status: 'LINKED', chartExtractionId: 7 });
  assert.deepEqual(r.chartMatch, { attempted: 2, matched: 1, unmatched: 1, ambiguous: 0 });
  assert.deepEqual(r.chartGroupMatch, { attempted: 1, matched: 1, unmatched: 0, ambiguous: 0 });
  const groupUpdate = queries.find((q) => q.text.includes('UPDATE report_lines') && q.text.includes('SET chart_group_id'));
  assert.deepEqual(groupUpdate!.values, [50, 1, 201, 'MATCHED', null]);
  assert.equal(r.chartLinkError, null);

  // The snapshot's OWN link was written, and the match writes went to the
  // two detail lines of THIS snapshot only.
  const linkUpdate = queries.find((q) => q.text.includes("chart_extraction_id = $2, chart_link_status = 'LINKED'"));
  assert.deepEqual(linkUpdate!.values, [50, 7]);
  const matchUpdates = queries.filter((q) => q.text.includes('UPDATE report_detail_lines') && q.text.includes('SET chart_ledger_id'));
  assert.equal(matchUpdates.length, 2);
  assert.deepEqual(matchUpdates[0].values, [50, 1, 101, null, 'MATCHED', null]);
  assert.equal(matchUpdates[1].values![4], 'UNMATCHED');
});

// ── No available chart extraction ───────────────────────────────────────────

test('chart link: no chart extraction for this company/date → NO_EXTRACTION_AVAILABLE; matching still runs (C-3) and records an accurate reason, report is still OK', async () => {
  const { pool } = mockPool({ chartExtraction: null });

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.equal(r.status, 'OK'); // the P&L result itself is entirely unaffected
  assert.deepEqual(r.chartLink, { status: 'NO_EXTRACTION_AVAILABLE', chartExtractionId: null });
  // Remediation of audit finding C-3: matching is no longer gated on link
  // status — both wrappers run, and (since there is nothing to match
  // against here) both report zero attempted, same shape as before, but
  // now actually executed rather than skipped.
  assert.deepEqual(r.chartMatch, { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 });
  assert.deepEqual(r.chartGroupMatch, { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 });
  assert.equal(r.chartLinkError, null);
  assert.equal(r.chartMatchError, null);
  assert.equal(r.chartGroupMatchError, null);
});

// ── Ambiguous ledger case flows through end to end ──────────────────────────

test('chart link + ledger match: an AMBIGUOUS ledger is counted and never linked', async () => {
  const { pool } = mockPool({
    chartExtraction: { id: 7 },
    // "Sales" exists twice, under two different parents — neither matches
    // this report's parent label ("Sales Accounts"), so it stays ambiguous.
    ledgers: [
      { id: 101, guid: 'g-sales-1', name: 'Sales', parent_group_name: 'Indirect Incomes' },
      { id: 102, guid: 'g-sales-2', name: 'Sales', parent_group_name: 'Direct Incomes' },
    ],
    detailLines: [{ detail_order: 1, line_label: 'Sales', parent_label: 'Sales Accounts' }],
  });

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.deepEqual(r.chartMatch, { attempted: 1, matched: 0, unmatched: 0, ambiguous: 1 });
});

test('group match: an AMBIGUOUS group (duplicate name) is counted and never linked', async () => {
  const { pool } = mockPool({
    chartExtraction: { id: 7 },
    groups: [
      { id: 201, guid: 'g-sales-accounts-1', name: 'Sales Accounts' },
      { id: 202, guid: 'g-sales-accounts-2', name: 'Sales Accounts' },
    ],
    summaryLines: [{ line_order: 1, line_label: 'Sales Accounts', is_group_total: true }],
    detailLines: [],
  });

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.deepEqual(r.chartGroupMatch, { attempted: 1, matched: 0, unmatched: 0, ambiguous: 1 });
});

// ── detail: false is completely unaffected (backward compatibility) ────────

test('without detail, chart linking is never attempted: no new queries, chartLink/chartMatch are null', async () => {
  const { pool, queries } = mockPool({ chartExtraction: { id: 7 } });

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }).clone() },
  });

  assert.equal(r.chartLink, null);
  assert.equal(r.chartMatch, null);
  assert.equal(r.chartLinkError, null);
  assert.equal(queries.some((q) => q.text.includes('FROM chart_extractions')), false);
  assert.equal(queries.some((q) => q.text.includes('FROM chart_ledgers')), false);
});

// ── A failure in the linking step never fails the report itself ────────────

test('a thrown error during linking is captured in chartLinkError, never fails the extraction or the snapshot', async () => {
  const { pool, queries } = mockPool({ chartExtraction: { id: 7 } });
  const originalQuery = (pool as unknown as { query: typeof pool.query }).query;
  let failNext = true;
  (pool as unknown as { query: typeof pool.query }).query = (async (text: string, values?: unknown[]) => {
    if (failNext && text.includes('FROM chart_extractions') && text.includes('WHERE company_id')) {
      failNext = false;
      throw new Error('simulated transient DB error');
    }
    return originalQuery(text, values);
  }) as typeof pool.query;

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.equal(r.status, 'OK'); // the report extraction succeeded regardless
  assert.equal(r.chartLink, null);
  assert.match(r.chartLinkError!, /simulated transient DB error/);
  // The snapshot was never marked ERROR because of this.
  assert.equal(queries.some((q) => q.text.includes("status        = 'ERROR'")), false);
});

// ── Historical snapshots are never retroactively touched ───────────────────

test('two separate extractions each link only their own snapshot; neither touches the other', async () => {
  const run1 = mockPool({ snapshotId: 61, chartExtraction: { id: 7 }, detailLines: [] });
  const r1 = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool: run1.pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  const run2 = mockPool({ snapshotId: 62, chartExtraction: { id: 7 }, detailLines: [] });
  const r2 = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool: run2.pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.equal(r1.snapshotId, 61);
  assert.equal(r2.snapshotId, 62);
  const link1 = run1.queries.find((q) => q.text.includes("chart_link_status = 'LINKED'"));
  const link2 = run2.queries.find((q) => q.text.includes("chart_link_status = 'LINKED'"));
  assert.equal(link1!.values![0], 61);
  assert.equal(link2!.values![0], 62);
  // Each run's own mock pool only ever saw its own snapshot id.
  assert.ok(run1.queries.every((q) => !q.values || q.values[0] !== 62));
  assert.ok(run2.queries.every((q) => !q.values || q.values[0] !== 61));
});

// ── Independent fault isolation between linking, ledger matching, and group matching (C-4) ──

test('a failure in ledger matching never prevents group matching from running, and is recorded in its own error field', async () => {
  const { pool, queries } = mockPool({
    chartExtraction: { id: 7 },
    groups: [{ id: 201, guid: 'g-sales-accounts', name: 'Sales Accounts' }],
    summaryLines: [{ line_order: 1, line_label: 'Sales Accounts', is_group_total: true }],
  });
  const basePool = pool as unknown as { query: (text: string, values?: unknown[]) => Promise<unknown> };
  const originalQuery = basePool.query;
  basePool.query = (async (text: string, values?: unknown[]) => {
    if (text.includes('FROM chart_ledgers cl')) {
      throw new Error('simulated ledger-matching failure');
    }
    return originalQuery(text, values);
  }) as typeof basePool.query;

  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: async () => new Response(explodedXml(), { status: 200 }) },
  });

  assert.equal(r.status, 'OK'); // the underlying P&L extraction is entirely unaffected
  assert.deepEqual(r.chartLink, { status: 'LINKED', chartExtractionId: 7 }); // linking itself succeeded
  assert.equal(r.chartMatch, null); // ledger matching failed and produced no result
  assert.match(r.chartMatchError!, /simulated ledger-matching failure/);
  assert.equal(r.chartLinkError, null); // the failure belongs to ledger matching, not linking
  // Group matching ran to completion regardless — proof it was not suppressed.
  assert.deepEqual(r.chartGroupMatch, { attempted: 1, matched: 1, unmatched: 0, ambiguous: 0 });
  assert.equal(r.chartGroupMatchError, null);
  assert.ok(queries.some((q) => q.text.includes('SELECT id, guid, name FROM chart_groups'))); // group matching's own query did run
});
