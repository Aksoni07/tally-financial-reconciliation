/**
 * Tests for src/extract/extract.ts (extraction orchestrator).
 *
 * No live Tally or PostgreSQL required:
 *   - Tally calls are intercepted via FetchReportOptions.fetchFn
 *   - DB operations use the same mock pool pattern as store.test.ts
 *
 * What is tested here
 * ───────────────────
 *   - PENDING snapshot is created before the Tally call
 *   - Successful extraction: lines stored, snapshot marked OK
 *   - Tally connection failure: snapshot marked ERROR with null rawResponse
 *   - Tally parse failure: snapshot marked ERROR with rawResponse stored
 *   - DB finalize failure: ROLLBACK triggered; failSnapshot called
 *   - Repeated extractions create separate snapshots (not duplicates)
 *   - Null amounts and negative amounts flow through correctly
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { extractReport } from '../../src/extract/extract';
import { fromExplicitDates } from '../../src/extract/periods';
import { readFileSync } from 'fs';
import { join } from 'path';

// ── Fixture helpers ───────────────────────────────────────────────────────────

const FIXTURES = join(__dirname, '../fixtures');

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf-8');
}

// ── Mock pool factory (same pattern as store.test.ts) ────────────────────────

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

  const connect = async () => ({
    query,
    release: () => {},
  });

  const pool = { query, connect } as unknown as Pool;
  return { pool, queries };
}

// ── Mock Tally fetch helpers ──────────────────────────────────────────────────

function mockOk(body: string): typeof fetch {
  return async () => new Response(body, { status: 200 });
}

function mockFailNetwork(): typeof fetch {
  return async () => {
    throw new Error('ECONNREFUSED connect ECONNREFUSED 127.0.0.1:9000');
  };
}

// ── Shared fixtures ───────────────────────────────────────────────────────────

const TEST_PERIOD = fromExplicitDates('2020-04-01', '2021-03-31');
const COMPANY     = 'Test Trading Co';

// Responses for a successful P&L extraction:
//   [0] company upsert     → { id: 1 }
//   [1] snapshot insert    → { id: 10 }
//   [2] BEGIN              → []
//   [3..N-2] line inserts  → []  (5 lines in fixture)
//   [N-1] UPDATE OK        → []
//   [N]   COMMIT           → []
function successResponses(snapshotId: number, lineCount: number): MockRow[][] {
  return [
    [{ id: 1 }],          // company upsert
    [{ id: snapshotId }], // snapshot insert
    [],                   // BEGIN
    ...Array(lineCount).fill([]), // line inserts
    [],                   // UPDATE OK
    [],                   // COMMIT
  ];
}

// Responses for the ERROR path (only the 2 auto-committed queries + 1 fail UPDATE):
function errorResponses(snapshotId: number): MockRow[][] {
  return [
    [{ id: 1 }],          // company upsert
    [{ id: snapshotId }], // snapshot insert
    [],                   // failSnapshot UPDATE
  ];
}

// ── Successful P&L extraction ─────────────────────────────────────────────────

test('extractReport P&L: returns correct snapshotId and lineCount', async () => {
  const plXml = fixture('pl_fy2020_21.xml'); // 5 lines
  const { pool } = createMockPool(successResponses(10, 5));

  const result = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  assert.equal(result.snapshotId, 10);
  assert.equal(result.lineCount,  5);
  assert.equal(result.reportType, 'PROFIT_AND_LOSS');
});

test('extractReport P&L: PENDING snapshot is created before Tally call', async () => {
  let pendingCreatedAt = -1;
  let tallyCallAt      = -1;
  let callCount        = 0;

  const trackingPool = {
    query: async (text: string, values?: unknown[]) => {
      callCount++;
      if (text.includes('INSERT INTO report_snapshots')) {
        pendingCreatedAt = callCount;
      }
      if (text.includes('INSERT INTO companies')) return { rows: [{ id: 1 }], rowCount: 1, command: '', oid: 0, fields: [] };
      if (text.includes('INSERT INTO report_snapshots')) return { rows: [{ id: 1 }], rowCount: 1, command: '', oid: 0, fields: [] };
      return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
    },
    connect: async () => ({
      query: async (text: string) => {
        callCount++;
        return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
      },
      release: () => {},
    }),
  } as unknown as Pool;

  const plXml = fixture('pl_fy2020_21.xml');
  const spyFetch: typeof fetch = async () => {
    tallyCallAt = callCount + 1; // next call after this
    return new Response(plXml, { status: 200 });
  };

  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool: trackingPool,
    fetchOptions: { fetchFn: spyFetch },
  });

  assert.ok(
    pendingCreatedAt > 0,
    'PENDING snapshot insert should have been called',
  );
  assert.ok(
    pendingCreatedAt < tallyCallAt,
    `PENDING (at call ${pendingCreatedAt}) must come before Tally fetch (at call ${tallyCallAt})`,
  );
});

test('extractReport P&L: UPDATE sets status=OK after successful parse', async () => {
  const plXml = fixture('pl_fy2020_21.xml');
  const { pool, queries } = createMockPool(successResponses(10, 5));

  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  const updateQuery = queries.find((q) => q.text.includes('UPDATE report_snapshots'));
  assert.ok(updateQuery, 'final UPDATE not found');
  assert.equal((updateQuery!.values as unknown[])[2], 'OK');
});

test('extractReport P&L: stores rawResponse in OK update', async () => {
  const plXml = fixture('pl_fy2020_21.xml');
  const { pool, queries } = createMockPool(successResponses(10, 5));

  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  const updateQuery = queries.find((q) => q.text.includes('UPDATE report_snapshots'));
  assert.ok(updateQuery, 'final UPDATE not found');
  const vals = updateQuery!.values as unknown[];
  assert.equal(vals[1], plXml); // raw_response stored
});

// ── Successful Balance Sheet extraction ───────────────────────────────────────

test('extractReport Balance Sheet: returns correct snapshotId and lineCount', async () => {
  const bsXml = fixture('bs_fy2020_21.xml'); // 5 lines
  const { pool } = createMockPool(successResponses(20, 5));

  const result = await extractReport('BALANCE_SHEET', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool,
    fetchOptions: { fetchFn: mockOk(bsXml) },
  });

  assert.equal(result.snapshotId, 20);
  assert.equal(result.lineCount,  5);
  assert.equal(result.reportType, 'BALANCE_SHEET');
});

for (const sample of [
  {
    name: 'October 31, 2026',
    xml: fixture('bs_ashish_oct2026.xml'),
    fromDate: '2026-10-01',
    toDate: '2026-10-31',
    bankAmount: '-90000.00',
  },
  {
    name: 'November 3, 2026',
    xml: fixture('bs_ashish_nov2026.xml'),
    fromDate: '2026-11-01',
    toDate: '2026-11-03',
    bankAmount: '-108000.00',
  },
]) {
  test(`extractReport Balance Sheet detail: persists ${sample.name} hierarchy and exact Tally amounts`, async () => {
    const queries: RecordedQuery[] = [];
    const query = async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      const rows = text.includes('INSERT INTO companies') ? [{ id: 1 }]
        : text.includes('INSERT INTO report_snapshots') ? [{ id: 401 }]
          : [];
      return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
    };
    const pool = {
      query,
      connect: async () => ({ query, release: () => {} }),
    } as unknown as Pool;
    const groupsXml = fixture('chart_groups_live.xml');
    const sent: string[] = [];
    const fetchFn: typeof fetch = async (_url, init) => {
      const request = String(init?.body ?? '');
      sent.push(request);
      return new Response(request.includes('<REPORTNAME>Balance Sheet</REPORTNAME>') ? sample.xml : groupsXml, {
        status: 200,
      });
    };

    await extractReport('BALANCE_SHEET', {
      companyName: COMPANY,
      period: fromExplicitDates(sample.fromDate, sample.toDate),
      pool,
      detail: true,
      fetchOptions: { fetchFn },
    });

    const reportLines = queries
      .filter((q) => q.text.includes('INSERT INTO report_lines'))
      .map((q) => q.values as unknown[]);
    const details = queries
      .filter((q) => q.text.includes('INSERT INTO report_detail_lines'))
      .map((q) => q.values as unknown[]);
    const currentAssets = reportLines.find((v) => v[2] === 'Current Assets')!;
    const bankAccount = details.find((v) => v[4] === 'Bank Accounts')!;
    const cashGroup = details.find((v) => v[4] === 'Cash-in-Hand')!;
    const debtors = details.find((v) => v[4] === 'Sundry Debtors')!;

    assert.equal(sent.length, 2);
    assert.ok(sent[1].includes(`<SVCURRENTCOMPANY>${COMPANY}</SVCURRENTCOMPANY>`));
    assert.equal(currentAssets[5], sample.name.startsWith('October') ? '-162000.00' : '-228000.00');
    assert.equal(reportLines.some((v) => v[2] === 'Cash-in-Hand'), false);
    assert.equal(cashGroup[3], 'Current Assets');
    assert.equal(cashGroup[2], currentAssets[1]);
    assert.equal(cashGroup[6], 'BSSUBAMT');
    assert.equal(cashGroup[7], null);
    assert.equal(debtors[3], 'Current Assets');
    assert.equal(bankAccount[3], 'Current Assets');
    assert.equal(bankAccount[2], currentAssets[1]);
    assert.equal(bankAccount[6], 'BSSUBAMT');
    assert.equal(bankAccount[7], sample.bankAmount);
    assert.equal(bankAccount[8], sample.bankAmount);
  });
}

// ── Tally connection failure ───────────────────────────────────────────────────

test('extractReport: Tally connection failure → snapshot ERROR, error rethrown', async () => {
  const { pool, queries } = createMockPool(errorResponses(11));

  await assert.rejects(
    () => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY,
      period: TEST_PERIOD,
      pool,
      fetchOptions: { fetchFn: mockFailNetwork() },
    }),
    { name: 'TallyConnectionError' },
  );

  const errorUpdate = queries.find(
    (q) => q.text.includes('UPDATE report_snapshots') && q.text.includes('ERROR'),
  );
  assert.ok(errorUpdate, 'UPDATE with status=ERROR not found after connection failure');
  const vals = errorUpdate!.values as unknown[];
  assert.ok(
    (vals[1] as string).includes('ECONNREFUSED'),
    'error_message should contain ECONNREFUSED',
  );
  assert.equal(vals[2], null, 'raw_response should be null when fetch never returned');
});

// ── Tally error envelope ──────────────────────────────────────────────────────

test('extractReport: Tally RESPONSE error → snapshot ERROR with rawResponse', async () => {
  const errorXml = fixture('error_unknown_request.xml');
  const { pool, queries } = createMockPool(errorResponses(12));

  await assert.rejects(
    () => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY,
      period: TEST_PERIOD,
      pool,
      fetchOptions: { fetchFn: mockOk(errorXml) },
    }),
    { name: 'TallyResponseError' },
  );

  const errorUpdate = queries.find(
    (q) => q.text.includes('UPDATE report_snapshots') && q.text.includes('ERROR'),
  );
  assert.ok(errorUpdate, 'UPDATE with status=ERROR not found');
  const vals = errorUpdate!.values as unknown[];
  // rawResponse should be the Tally error XML body
  assert.equal(vals[2], errorXml);
});

// ── Parse failure (bad XML structure) ─────────────────────────────────────────

test('extractReport: parse failure → snapshot ERROR, rawResponse stored', async () => {
  const garbage = '<ENVELOPE><BODY><NOTCOLLECTION/></BODY></ENVELOPE>';
  const { pool, queries } = createMockPool(errorResponses(13));

  await assert.rejects(
    () => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY,
      period: TEST_PERIOD,
      pool,
      fetchOptions: { fetchFn: mockOk(garbage) },
    }),
    { name: 'TallyParseError' },
  );

  const errorUpdate = queries.find(
    (q) => q.text.includes('UPDATE report_snapshots') && q.text.includes('ERROR'),
  );
  assert.ok(errorUpdate, 'UPDATE with status=ERROR not found after parse failure');
  const vals = errorUpdate!.values as unknown[];
  // rawResponse was received before parsing — it should be stored
  assert.equal(vals[2], garbage);
});

// ── Repeated extractions ──────────────────────────────────────────────────────

test('extractReport: repeated calls create separate snapshots', async () => {
  const plXml = fixture('pl_fy2020_21.xml');

  // First extraction
  const { pool: pool1, queries: q1 } = createMockPool(successResponses(1, 5));
  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: TEST_PERIOD, pool: pool1,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  // Second extraction (same params)
  const { pool: pool2, queries: q2 } = createMockPool(successResponses(2, 5));
  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: TEST_PERIOD, pool: pool2,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  // Each run inserted a snapshot independently
  const inserts1 = q1.filter((q) => q.text.includes('INSERT INTO report_snapshots'));
  const inserts2 = q2.filter((q) => q.text.includes('INSERT INTO report_snapshots'));
  assert.equal(inserts1.length, 1);
  assert.equal(inserts2.length, 1);
});

// ── Null and negative amount handling ─────────────────────────────────────────

test('extractReport P&L: null rawAmount is inserted as NULL (not zero)', async () => {
  const plXml = fixture('pl_fy2020_21.xml'); // line 4 has empty PLSUBAMT → null
  const { pool, queries } = createMockPool(successResponses(10, 5));

  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  const lineInserts = queries.filter((q) => q.text.includes('INSERT INTO report_lines'));
  // Line 4 (index 3) has rawAmount = null
  const line4vals = lineInserts[3].values as unknown[];
  assert.equal(line4vals[5], null, 'raw_amount should be null');
  assert.equal(line4vals[6], null, 'amount should be null');
});

test('extractReport P&L: negative amounts are stored with sign intact', async () => {
  const plXml = fixture('pl_fy2020_21.xml'); // line 2: rawAmount = '-20580889.95'
  const { pool, queries } = createMockPool(successResponses(10, 5));

  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY,
    period: TEST_PERIOD,
    pool,
    fetchOptions: { fetchFn: mockOk(plXml) },
  });

  const lineInserts = queries.filter((q) => q.text.includes('INSERT INTO report_lines'));
  const line2vals   = lineInserts[1].values as unknown[];
  assert.equal(line2vals[5], '-20580889.95'); // raw_amount
  assert.equal(line2vals[6], '-20580889.95'); // amount (trimmed, same value)
});
