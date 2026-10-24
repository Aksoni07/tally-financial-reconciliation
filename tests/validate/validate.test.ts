/**
 * Tests for src/validate/validate.ts (validation orchestrator).
 *
 * No live Tally or PostgreSQL required:
 *   - Tally calls are intercepted via ValidateOptions.fetchOptions.fetchFn
 *   - DB operations use the same mock pool pattern as extract.test.ts
 *
 * What is tested
 * ──────────────
 *   - PASS: stored and live lines identical
 *   - FAIL: one stored amount differs from live
 *   - SnapshotNotFoundError: no OK snapshot in DB
 *   - TallyConnectionError: Tally unreachable → ERROR validation_runs row
 *   - TallyResponseError: Tally returns error envelope → ERROR row
 *   - UnsupportedReportTypeError: BALANCE_SHEET throws immediately
 *   - Correct query sequence and parameter values
 *   - validation_runs INSERT receives correct counts and status
 *
 * Empty live-report guard (0 lines from parser with stored lines present)
 * ────────────────────────────────────────────────────────────────────────
 * The current parseProfitAndLoss implementation cannot return 0 lines for
 * any well-formed XML: it throws TallyParseError if DSPACCNAME/PLAMT arrays
 * are absent. A genuine empty collection would also trigger TallyParseError.
 * The guard is therefore defensive code for hypothetical future parser
 * behaviour. It is not tested here because there is no way to reach it
 * through the public API without mocking the parser itself.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { validateReport, UnsupportedReportTypeError } from '../../src/validate/validate';
import { SnapshotNotFoundError } from '../../src/validate/load';
import { fromExplicitDates } from '../../src/extract/periods';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FIXTURES  = join(__dirname, '../fixtures');
const PL_XML    = readFileSync(join(FIXTURES, 'pl_fy2020_21.xml'), 'utf-8');
const ERROR_XML = readFileSync(join(FIXTURES, 'error_unknown_request.xml'), 'utf-8');

// ── Mock pool factory ─────────────────────────────────────────────────────────

type MockRow = Record<string, unknown>;

interface RecordedQuery {
  text:    string;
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

  const pool = { query } as unknown as Pool;
  return { pool, queries };
}

// ── Shared fixtures ───────────────────────────────────────────────────────────

const PERIOD  = fromExplicitDates('2020-04-01', '2021-03-31');
const COMPANY = 'Test Trading Co';

// DB rows returned by loadSnapshotLines for pl_fy2020_21.xml
// (5 lines matching the fixture XML exactly).
const STORED_LINES_ROWS: MockRow[] = [
  { line_order: 1, line_label: 'Gross Profit b/f',    is_group_total: true,  amount_field: 'BSMAINAMT', raw_amount: '15828135.60',   amount: '15828135.60'   },
  { line_order: 2, line_label: 'Indirect Expenses',   is_group_total: true,  amount_field: 'BSMAINAMT', raw_amount: '-20580889.95',  amount: '-20580889.95'  },
  { line_order: 3, line_label: 'Office Expenses',     is_group_total: false, amount_field: 'PLSUBAMT',  raw_amount: '-681732.00',    amount: '-681732.00'    },
  { line_order: 4, line_label: 'Travelling Expenses', is_group_total: false, amount_field: 'PLSUBAMT',  raw_amount: null,            amount: null            },
  { line_order: 5, line_label: 'Net Loss',            is_group_total: true,  amount_field: 'BSMAINAMT', raw_amount: '-5434486.35',   amount: '-5434486.35'   },
];

// Response sequence for a full successful validation:
//   [0] loadSnapshot query     → [{id: snapshotId, period_label: ...}]
//   [1] loadSnapshotLines query → 5 line rows
//   [2] saveValidationRun INSERT → [{id: runId}]
function passResponses(snapshotId: number, runId: number): MockRow[][] {
  return [
    [{ id: snapshotId, period_label: 'FY2020-21' }],
    STORED_LINES_ROWS,
    [{ id: runId }],
  ];
}

// Response sequence for a validation that finds no OK snapshot.
function notFoundResponses(): MockRow[][] {
  return [
    [], // loadSnapshot returns 0 rows → SnapshotNotFoundError
  ];
}

// Response sequence for a validation where Tally call fails:
//   [0] loadSnapshot   → snapshot row
//   [1] loadSnapshotLines → 5 line rows
//   [2] saveValidationRun → ERROR row
function errorResponses(snapshotId: number, runId: number): MockRow[][] {
  return [
    [{ id: snapshotId, period_label: 'FY2020-21' }],
    STORED_LINES_ROWS,
    [{ id: runId }],
  ];
}

// ── Fetch mocks ───────────────────────────────────────────────────────────────

function mockOk(body: string): typeof fetch {
  return async () => new Response(body, { status: 200 });
}

function mockNetworkFailure(): typeof fetch {
  return async () => { throw new Error('ECONNREFUSED connect ECONNREFUSED 127.0.0.1:9000'); };
}

// ── PASS scenario ─────────────────────────────────────────────────────────────

test('validateReport P&L: returns PASS when stored and live lines match', async () => {
  const { pool } = createMockPool(passResponses(5, 1));

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  assert.equal(result.status,          'PASS');
  assert.equal(result.snapshotId,      5);
  assert.equal(result.validationRunId, 1);
  // 4 numeric matches + 1 null-to-null (Travelling Expenses).
  assert.equal(result.matched,         4);
  assert.equal(result.nullMatches,     1);
  assert.equal(result.mismatches,      0);
  assert.equal(result.onlyInDb,        0);
  assert.equal(result.onlyInTally,     0);
});

test('validateReport P&L: detail contains MATCH or NULL_MATCH per line on PASS', async () => {
  const { pool } = createMockPool(passResponses(5, 1));

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  assert.equal(result.details.length, 5);
  // Every line is consistent; null-to-null (Travelling Expenses) is NULL_MATCH.
  assert.ok(result.details.every((d) => d.result === 'MATCH' || d.result === 'NULL_MATCH'));
  // Exactly one line has no amount on either side.
  const nullMatched = result.details.filter((d) => d.result === 'NULL_MATCH');
  assert.equal(nullMatched.length, 1);
  assert.equal(nullMatched[0].lineLabel, 'Travelling Expenses');
});

// ── FAIL scenario ─────────────────────────────────────────────────────────────

test('validateReport P&L: returns FAIL when one amount differs', async () => {
  // Modify stored lines: change Gross Profit b/f to a wrong amount.
  const altLines: MockRow[] = [
    { line_order: 1, line_label: 'Gross Profit b/f',    is_group_total: true,  amount_field: 'BSMAINAMT', raw_amount: '15000000.00',   amount: '15000000.00'   },
    { line_order: 2, line_label: 'Indirect Expenses',   is_group_total: true,  amount_field: 'BSMAINAMT', raw_amount: '-20580889.95',  amount: '-20580889.95'  },
    { line_order: 3, line_label: 'Office Expenses',     is_group_total: false, amount_field: 'PLSUBAMT',  raw_amount: '-681732.00',    amount: '-681732.00'    },
    { line_order: 4, line_label: 'Travelling Expenses', is_group_total: false, amount_field: 'PLSUBAMT',  raw_amount: null,            amount: null            },
    { line_order: 5, line_label: 'Net Loss',            is_group_total: true,  amount_field: 'BSMAINAMT', raw_amount: '-5434486.35',   amount: '-5434486.35'   },
  ];
  const { pool } = createMockPool([
    [{ id: 5, period_label: 'FY2020-21' }],
    altLines,
    [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  assert.equal(result.status,      'FAIL');
  assert.equal(result.mismatches,  1);
  assert.equal(result.matched,     3); // 3 numeric matches; Travelling Expenses is NULL_MATCH
  assert.equal(result.nullMatches, 1);

  const mismatch = result.details.find((d) => d.result === 'MISMATCH');
  assert.ok(mismatch);
  assert.equal(mismatch!.lineLabel,    'Gross Profit b/f');
  assert.equal(mismatch!.storedAmount, '15000000.00');
  assert.equal(mismatch!.liveAmount,   '15828135.60');
});

// ── validation_runs INSERT correctness ────────────────────────────────────────

test('validateReport P&L: saveValidationRun receives correct values on PASS', async () => {
  const { pool, queries } = createMockPool(passResponses(5, 1));

  await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  const insertQuery = queries.find((q) => q.text.includes('INSERT INTO validation_runs'));
  assert.ok(insertQuery, 'INSERT INTO validation_runs not found');

  const vals = insertQuery!.values as unknown[];
  assert.equal(vals[0], 5);       // snapshot_id
  assert.equal(vals[1], 'PASS');  // status
  assert.equal(vals[2], null);    // error_message
  assert.equal(vals[3], 5);       // matched_count = numeric(4) + null-to-null(1)
  assert.equal(vals[4], 0);       // mismatch_count
  assert.equal(vals[5], 0);       // only_in_db_count
  assert.equal(vals[6], 0);       // only_in_tally_count
  // detail_json: should be a non-empty JSON string
  assert.ok(typeof vals[7] === 'string');
  const detail = JSON.parse(vals[7] as string);
  assert.equal(detail.length, 5);
});

test('validateReport P&L: saveValidationRun receives PASS/FAIL status correctly', async () => {
  const altLines: MockRow[] = [
    { ...STORED_LINES_ROWS[0], amount: '15000000.00' }, // mismatch
    ...STORED_LINES_ROWS.slice(1),
  ];
  const { pool, queries } = createMockPool([
    [{ id: 5, period_label: 'FY2020-21' }],
    altLines,
    [{ id: 1 }],
  ]);

  await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  const insertQuery = queries.find((q) => q.text.includes('INSERT INTO validation_runs'));
  const vals = insertQuery!.values as unknown[];
  assert.equal(vals[1], 'FAIL');
  assert.equal(vals[4], 1); // mismatch_count
});

// ── SnapshotNotFoundError ─────────────────────────────────────────────────────

test('validateReport: throws SnapshotNotFoundError when no OK snapshot', async () => {
  const { pool, queries } = createMockPool(notFoundResponses());

  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: PERIOD, pool,
      fetchOptions: { fetchFn: mockOk(PL_XML) },
    }),
    { name: 'SnapshotNotFoundError' },
  );

  // No validation_runs row written (snapshot not found → nothing to validate)
  const insertQuery = queries.find((q) => q.text.includes('INSERT INTO validation_runs'));
  assert.equal(insertQuery, undefined);
});

// ── TallyConnectionError ──────────────────────────────────────────────────────

test('validateReport: Tally connection failure → ERROR row, error rethrown', async () => {
  const { pool, queries } = createMockPool(errorResponses(5, 99));

  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: PERIOD, pool,
      fetchOptions: { fetchFn: mockNetworkFailure() },
    }),
    { name: 'TallyConnectionError' },
  );

  const insertQuery = queries.find((q) => q.text.includes('INSERT INTO validation_runs'));
  assert.ok(insertQuery, 'ERROR validation_runs row should have been written');

  const vals = insertQuery!.values as unknown[];
  assert.equal(vals[1], 'ERROR');
  assert.ok((vals[2] as string).includes('ECONNREFUSED'));
  assert.equal(vals[3], 0); // matched_count
  assert.equal(vals[7], '[]'); // detail_json
});

// ── TallyResponseError ────────────────────────────────────────────────────────

test('validateReport: Tally error envelope → ERROR row, TallyResponseError rethrown', async () => {
  const { pool, queries } = createMockPool(errorResponses(5, 99));

  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: PERIOD, pool,
      fetchOptions: { fetchFn: mockOk(ERROR_XML) },
    }),
    { name: 'TallyResponseError' },
  );

  const insertQuery = queries.find((q) => q.text.includes('INSERT INTO validation_runs'));
  assert.ok(insertQuery);
  const vals = insertQuery!.values as unknown[];
  assert.equal(vals[1], 'ERROR');
});

// ── UnsupportedReportTypeError ────────────────────────────────────────────────

test('validateReport: BALANCE_SHEET throws UnsupportedReportTypeError immediately', async () => {
  // No DB or Tally calls should be made
  const { pool, queries } = createMockPool([]);

  await assert.rejects(
    () => validateReport('BALANCE_SHEET', {
      companyName: COMPANY, period: PERIOD, pool,
      fetchOptions: { fetchFn: mockOk('') },
    }),
    { name: 'UnsupportedReportTypeError' },
  );

  // No queries should have been issued
  assert.equal(queries.length, 0);
});

// ── Query sequence verification ───────────────────────────────────────────────

test('validateReport: issues correct queries in correct order on PASS', async () => {
  const { pool, queries } = createMockPool(passResponses(5, 1));

  await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  // 3 queries: loadSnapshot, loadSnapshotLines, saveValidationRun
  assert.equal(queries.length, 3);

  assert.ok(
    queries[0].text.includes('report_snapshots') && queries[0].text.includes('companies'),
    'first query should join report_snapshots and companies',
  );
  assert.ok(
    queries[1].text.includes('report_lines'),
    'second query should select from report_lines',
  );
  assert.ok(
    queries[2].text.includes('INSERT INTO validation_runs'),
    'third query should insert into validation_runs',
  );
});

test('validateReport: loadSnapshot passes correct params (company, type, dates)', async () => {
  const { pool, queries } = createMockPool(passResponses(5, 1));

  await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: { fetchFn: mockOk(PL_XML) },
  });

  const vals = queries[0].values as unknown[];
  assert.equal(vals[0], COMPANY);
  assert.equal(vals[1], 'PROFIT_AND_LOSS');
  assert.equal(vals[2], '2020-04-01');
  assert.equal(vals[3], '2021-03-31');
});
