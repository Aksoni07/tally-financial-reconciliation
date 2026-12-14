/**
 * Tests for src/extract/store.ts
 *
 * No live PostgreSQL required. All tests use a mock pool that records the
 * SQL text and parameters sent to it and returns preset row arrays.
 *
 * Mock design
 * ───────────
 * createMockPool() returns a minimal object that satisfies the pg.Pool
 * interface as used by store.ts:
 *
 *   pool.query(text, values)  — for auto-committed queries
 *   pool.connect()            — for transactions (returns a mock PoolClient)
 *   client.query(text, values)
 *   client.release()
 *
 * All query calls share a single sequential response queue: the first
 * response in the array is consumed by the first query, the second by the
 * second, and so on. For operations that do not use the returned rows (BEGIN,
 * COMMIT, INSERT without RETURNING), provide an empty array [] in the queue.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import {
  createPendingSnapshot,
  finalizeSnapshot,
  failSnapshot,
  findOkSnapshot,
  listSnapshots,
  listSnapshotCompanies,
  getSnapshotById,
} from '../../src/extract/store';
import { RawReportLine } from '../../src/tally/types';

// ── Mock pool factory ─────────────────────────────────────────────────────────

type MockRow = Record<string, unknown>;

interface RecordedQuery {
  text: string;
  values?: unknown[];
}

function createMockPool(responses: MockRow[][] = []) {
  const queries: RecordedQuery[] = [];
  let idx = 0;

  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    const rows = responses[idx++] ?? [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };

  // pool.connect() returns a client that shares the same query recorder.
  const connect = async () => ({
    query,
    release: () => { /* no-op */ },
  });

  const pool = { query, connect } as unknown as Pool;
  return { pool, queries };
}

// ── Sample data ───────────────────────────────────────────────────────────────

const SAMPLE_PARAMS = {
  companyName: 'Acme Trading Co',
  reportType:  'PROFIT_AND_LOSS' as const,
  fromDate:    '2024-04-01',
  toDate:      '2025-03-31',
  periodLabel: '2024-04-01 to 2025-03-31',
  rawRequest:  '<ENVELOPE><HEADER/></ENVELOPE>',
};

const SAMPLE_LINES: RawReportLine[] = [
  {
    lineOrder:    1,
    lineLabel:    'Gross Profit b/f',
    isGroupTotal: true,
    amountField:  'BSMAINAMT',
    rawAmount:    '15828135.60',
  },
  {
    lineOrder:    2,
    lineLabel:    'Indirect Expenses',
    isGroupTotal: true,
    amountField:  'BSMAINAMT',
    rawAmount:    '-20580889.95',
  },
  {
    lineOrder:    3,
    lineLabel:    'Travelling Expenses',
    isGroupTotal: false,
    amountField:  'PLSUBAMT',
    rawAmount:    null,           // empty amount → NULL in DB
  },
];

// ── createPendingSnapshot ─────────────────────────────────────────────────────

test('createPendingSnapshot: issues exactly two queries', async () => {
  const { pool, queries } = createMockPool([
    [{ id: 1 }],   // company upsert
    [{ id: 99 }],  // snapshot insert
  ]);
  await createPendingSnapshot(pool, SAMPLE_PARAMS);
  assert.equal(queries.length, 2);
});

test('createPendingSnapshot: first query upserts company by tally_name', async () => {
  const { pool, queries } = createMockPool([
    [{ id: 1 }],
    [{ id: 99 }],
  ]);
  await createPendingSnapshot(pool, SAMPLE_PARAMS);
  const sql = queries[0].text;
  assert.ok(sql.includes('INSERT INTO companies'), `expected INSERT INTO companies, got: ${sql}`);
  assert.ok(sql.includes('ON CONFLICT'), 'expected ON CONFLICT clause');
  assert.deepEqual(queries[0].values, ['Acme Trading Co']);
});

test('createPendingSnapshot: second query inserts snapshot with PENDING status', async () => {
  const { pool, queries } = createMockPool([
    [{ id: 1 }],
    [{ id: 99 }],
  ]);
  await createPendingSnapshot(pool, SAMPLE_PARAMS);
  const sql = queries[1].text;
  assert.ok(sql.includes('INSERT INTO report_snapshots'), `got: ${sql}`);
  // company_id from first query result, then reportType, dates, label, rawRequest
  const vals = queries[1].values as unknown[];
  assert.equal(vals[0], 1);                        // company_id
  assert.equal(vals[1], 'PROFIT_AND_LOSS');
  assert.equal(vals[2], '2024-04-01');             // fromDate
  assert.equal(vals[3], '2025-03-31');             // toDate
  assert.equal(vals[4], '2024-04-01 to 2025-03-31'); // periodLabel
  assert.equal(vals[5], SAMPLE_PARAMS.rawRequest);
});

test('createPendingSnapshot: returns the snapshot id from DB', async () => {
  const { pool } = createMockPool([
    [{ id: 5 }],
    [{ id: 42 }],
  ]);
  const id = await createPendingSnapshot(pool, SAMPLE_PARAMS);
  assert.equal(id, 42);
});

test('createPendingSnapshot: null periodLabel is passed through as null', async () => {
  const { pool, queries } = createMockPool([
    [{ id: 1 }],
    [{ id: 1 }],
  ]);
  await createPendingSnapshot(pool, { ...SAMPLE_PARAMS, periodLabel: null });
  const vals = queries[1].values as unknown[];
  assert.equal(vals[4], null);
});

// ── finalizeSnapshot ──────────────────────────────────────────────────────────

test('finalizeSnapshot: opens transaction with BEGIN', async () => {
  // responses: BEGIN, line1, line2, line3, UPDATE, COMMIT
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  assert.ok(
    queries[0].text.trim().toUpperCase() === 'BEGIN',
    `first query should be BEGIN, got: ${queries[0].text}`,
  );
});

test('finalizeSnapshot: inserts one row per line', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  // queries: BEGIN(0), line1(1), line2(2), line3(3), UPDATE(4), COMMIT(5)
  const insertQueries = queries.filter((q) =>
    q.text.includes('INSERT INTO report_lines'),
  );
  assert.equal(insertQueries.length, SAMPLE_LINES.length);
});

test('finalizeSnapshot: line INSERT contains correct values', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  const line1 = queries[1]; // second query after BEGIN
  const vals  = line1.values as unknown[];
  assert.equal(vals[0], 99);                   // snapshot_id
  assert.equal(vals[1], 1);                    // line_order
  assert.equal(vals[2], 'Gross Profit b/f');   // line_label
  assert.equal(vals[3], true);                 // is_group_total
  assert.equal(vals[4], 'BSMAINAMT');          // amount_field
  assert.equal(vals[5], '15828135.60');        // raw_amount (verbatim)
  assert.equal(vals[6], '15828135.60');        // amount (trimmed)
});

test('finalizeSnapshot: negative amount sign is preserved', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  const line2vals = queries[2].values as unknown[];
  assert.equal(line2vals[5], '-20580889.95'); // raw_amount
  assert.equal(line2vals[6], '-20580889.95'); // amount
});

test('finalizeSnapshot: null rawAmount → null amount in DB', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  const line3vals = queries[3].values as unknown[];
  assert.equal(line3vals[5], null); // raw_amount
  assert.equal(line3vals[6], null); // amount
});

test('finalizeSnapshot: UPDATE sets status=OK and stores rawResponse', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  const rawResponse = '<ENVELOPE>ok</ENVELOPE>';
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, rawResponse);
  const updateQuery = queries.find((q) => q.text.includes('UPDATE report_snapshots'));
  assert.ok(updateQuery, 'expected an UPDATE report_snapshots query');
  const vals = updateQuery!.values as unknown[];
  assert.equal(vals[0], 99);           // snapshot id
  assert.equal(vals[1], rawResponse);  // raw_response
  assert.equal(vals[2], 'OK');          // status defaults to OK
  assert.equal(vals[3], 'UNVERIFIED');  // period is never claimed as verified
  assert.equal(vals[5], null);          // no error_message on OK
});

test('finalizeSnapshot: NO_DATA outcome is written with its reason, not OK', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>', {
    status: 'NO_DATA', periodStatus: 'UNVERIFIED', periodNote: 'note', message: 'all blank',
  });
  const vals = queries.find((q) => q.text.includes('UPDATE report_snapshots'))!.values as unknown[];
  assert.equal(vals[2], 'NO_DATA');
  assert.equal(vals[4], 'note');
  assert.equal(vals[5], 'all blank');
});

test('finalizeSnapshot: commits transaction', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  const last = queries[queries.length - 1];
  assert.ok(
    last.text.trim().toUpperCase() === 'COMMIT',
    `last query should be COMMIT, got: ${last.text}`,
  );
});

test('finalizeSnapshot: rolls back and rethrows on INSERT failure', async () => {
  // Make the first INSERT throw by using a pool that errors mid-sequence.
  let callCount = 0;
  const failingQuery = async (text: string, values?: unknown[]) => {
    callCount++;
    if (callCount === 2) { // second call = first line INSERT
      throw new Error('duplicate key value violates unique constraint');
    }
    return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
  };
  const rollbackCalls: string[] = [];
  const failingPool = {
    connect: async () => ({
      query: async (text: string, values?: unknown[]) => {
        if (text.trim().toUpperCase() === 'ROLLBACK') {
          rollbackCalls.push('ROLLBACK');
        }
        return failingQuery(text, values);
      },
      release: () => {},
    }),
  } as unknown as Pool;

  await assert.rejects(
    () => finalizeSnapshot(failingPool, 99, SAMPLE_LINES, '<raw/>'),
    { message: /duplicate key/ },
  );
  assert.equal(rollbackCalls.length, 1, 'ROLLBACK should be called exactly once');
});

// ── failSnapshot ──────────────────────────────────────────────────────────────

test('failSnapshot: issues exactly one UPDATE query', async () => {
  const { pool, queries } = createMockPool([[]]);
  await failSnapshot(pool, 99, 'Connection refused', null);
  assert.equal(queries.length, 1);
  assert.ok(queries[0].text.includes('UPDATE report_snapshots'), `got: ${queries[0].text}`);
});

test('failSnapshot: sets status=ERROR with error message', async () => {
  const { pool, queries } = createMockPool([[]]);
  await failSnapshot(pool, 99, 'Tally timed out', null);
  const vals = queries[0].values as unknown[];
  assert.equal(vals[0], 99);
  assert.equal(vals[1], 'Tally timed out');
  assert.equal(vals[2], null); // rawResponse
  assert.ok(
    queries[0].text.includes('ERROR'),
    `UPDATE should set status to ERROR, got: ${queries[0].text}`,
  );
});

test('failSnapshot: stores rawResponse when available', async () => {
  const { pool, queries } = createMockPool([[]]);
  const body = '<ENVELOPE><RESPONSE>Error</RESPONSE></ENVELOPE>';
  await failSnapshot(pool, 77, 'Tally error', body);
  const vals = queries[0].values as unknown[];
  assert.equal(vals[2], body);
});

test('failSnapshot: stores null rawResponse when not available', async () => {
  const { pool, queries } = createMockPool([[]]);
  await failSnapshot(pool, 77, 'ECONNREFUSED', null);
  const vals = queries[0].values as unknown[];
  assert.equal(vals[2], null);
});

// ── finalizeSnapshot with detail lines ───────────────────────────────────────

test('finalizeSnapshot: detail lines are inserted after summary lines and before the UPDATE', async () => {
  const { pool, queries } = createMockPool(new Array(12).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>', undefined, [
    { detailOrder: 1, parentLineOrder: 1, parentLabel: 'Gross Profit b/f', lineLabel: 'Ledger A', rawLabel: 'Ledger A\r\n', amountField: 'BSSUBAMT', rawAmount: '1,234.50' },
    { detailOrder: 2, parentLineOrder: 1, parentLabel: 'Gross Profit b/f', lineLabel: 'Ledger B', rawLabel: 'Ledger B', amountField: 'BSSUBAMT', rawAmount: null },
  ]);
  const texts = queries.map((q) => q.text);
  const detIdx = texts.map((t, i) => (t.includes('INSERT INTO report_detail_lines') ? i : -1)).filter((i) => i >= 0);
  assert.equal(detIdx.length, 2);
  const lastLine = texts.map((t, i) => (t.includes('INSERT INTO report_lines') ? i : -1)).filter((i) => i >= 0).pop()!;
  assert.ok(detIdx[0] > lastLine);
  assert.ok(texts.findIndex((t) => t.includes('UPDATE report_snapshots')) > detIdx[1]);
  const a = queries[detIdx[0]].values as unknown[];
  assert.deepEqual(a, [99, 1, 1, 'Gross Profit b/f', 'Ledger A', 'Ledger A\r\n', 'BSSUBAMT', '1,234.50', '1234.50']);
  const b = queries[detIdx[1]].values as unknown[];
  assert.deepEqual([b[7], b[8]], [null, null]);
});

test('finalizeSnapshot: without detail lines no detail insert is issued', async () => {
  const { pool, queries } = createMockPool(new Array(6).fill([]));
  await finalizeSnapshot(pool, 99, SAMPLE_LINES, '<raw/>');
  assert.equal(queries.some((q) => q.text.includes('report_detail_lines')), false);
});

// ── findOkSnapshot ────────────────────────────────────────────────────────────

test('findOkSnapshot: returns the matching snapshot when one exists', async () => {
  const { pool, queries } = createMockPool([
    [{ id: 7, fetched_at: '2026-10-28 10:00:00' }],
  ]);
  const found = await findOkSnapshot(pool, {
    companyName: 'Acme Trading Co',
    reportType: 'PROFIT_AND_LOSS',
    fromDate: '2024-04-01',
    toDate: '2025-03-31',
  });
  assert.deepEqual(found, { id: 7, fetchedAt: '2026-10-28 10:00:00' });
  assert.ok(queries[0].text.includes("status      = 'OK'"));
  assert.deepEqual(queries[0].values, ['Acme Trading Co', 'PROFIT_AND_LOSS', '2024-04-01', '2025-03-31']);
});

test('findOkSnapshot: returns null when nothing matches', async () => {
  const { pool } = createMockPool([[]]);
  const found = await findOkSnapshot(pool, {
    companyName: 'Acme Trading Co',
    reportType: 'BALANCE_SHEET',
    fromDate: '2024-04-01',
    toDate: '2025-03-31',
  });
  assert.equal(found, null);
});

// ── listSnapshots ─────────────────────────────────────────────────────────────

const SUMMARY_ROW = {
  id: 57, company_name: 'Venkateshwara Traders', report_type: 'PROFIT_AND_LOSS',
  from_date: '2021-01-01', to_date: '2021-01-31', period_label: '2021-01-01 to 2021-01-31',
  fetched_at: '2026-10-28 10:00:00', status: 'OK', period_status: 'UNVERIFIED',
};

test('listSnapshots: returns summaries and the total count', async () => {
  const { pool, queries } = createMockPool([
    [{ count: '3' }],
    [SUMMARY_ROW],
  ]);
  const result = await listSnapshots(pool, {}, 20, 0);
  assert.equal(result.total, 3);
  assert.deepEqual(result.snapshots, [{
    id: 57, companyName: 'Venkateshwara Traders', reportType: 'PROFIT_AND_LOSS',
    fromDate: '2021-01-01', toDate: '2021-01-31', periodLabel: '2021-01-01 to 2021-01-31',
    fetchedAt: '2026-10-28 10:00:00', status: 'OK',
  }]);
  // No filters → no WHERE clause.
  assert.ok(!queries[1].text.includes('WHERE'));
});

test('listSnapshots: applies company/reportType/status filters as parameterized conditions', async () => {
  const { pool, queries } = createMockPool([[{ count: '0' }], []]);
  await listSnapshots(pool, { companyName: 'Acme', reportType: 'BALANCE_SHEET', status: 'ERROR' }, 10, 5);
  const text = queries[1].text;
  assert.ok(text.includes('c.tally_name = $1'));
  assert.ok(text.includes('rs.report_type = $2'));
  assert.ok(text.includes('rs.status = $3'));
  assert.deepEqual(queries[1].values, ['Acme', 'BALANCE_SHEET', 'ERROR', 10, 5]);
});

test('listSnapshots: orders by fetched_at descending (most recent first)', async () => {
  const { pool, queries } = createMockPool([[{ count: '1' }], [SUMMARY_ROW]]);
  await listSnapshots(pool);
  assert.ok(queries[1].text.includes('ORDER BY rs.fetched_at DESC'));
});

// ── listSnapshotCompanies ────────────────────────────────────────────────────

test('listSnapshotCompanies: returns distinct company names with stored snapshots', async () => {
  const { pool } = createMockPool([
    [{ name: 'Acme Trading Co' }, { name: 'Venkateshwara Traders' }],
  ]);
  const companies = await listSnapshotCompanies(pool);
  assert.deepEqual(companies, ['Acme Trading Co', 'Venkateshwara Traders']);
});

// ── getSnapshotById ───────────────────────────────────────────────────────────

test('getSnapshotById: excludes legacy period warnings from returned metadata', async () => {
  const { pool, queries } = createMockPool([
    [{ ...SUMMARY_ROW, period_note: 'legacy warning', error_message: null }],
  ]);
  const snapshot = await getSnapshotById(pool, 57);
  assert.deepEqual(snapshot, {
    id: 57, companyName: 'Venkateshwara Traders', reportType: 'PROFIT_AND_LOSS',
    fromDate: '2021-01-01', toDate: '2021-01-31', periodLabel: '2021-01-01 to 2021-01-31',
    fetchedAt: '2026-10-28 10:00:00', status: 'OK', errorMessage: null,
  });
  assert.deepEqual(queries[0].values, [57]);
});

test('getSnapshotById: returns null (not throw) for an id that does not exist', async () => {
  const { pool } = createMockPool([[]]);
  const snapshot = await getSnapshotById(pool, 99999);
  assert.equal(snapshot, null);
});
