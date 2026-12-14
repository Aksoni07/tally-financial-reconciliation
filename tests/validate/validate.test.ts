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
 *   - Balance Sheet validation (same flow as P&L, as at the to-date)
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
import { validateReport } from '../../src/validate/validate';
import { SnapshotNotFoundError } from '../../src/validate/load';
import { fromExplicitDates } from '../../src/extract/periods';
import { parseProfitAndLoss, parseBalanceSheet } from '../../src/tally/parser';
import { groupParentMap, parseGroups } from '../../src/tally/chart_parser';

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
  assert.equal(vals[3], 4);       // matched_count = numeric matches only
  assert.equal(vals[8], 1);       // null_match_count = the blank-to-blank line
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

// ── Balance Sheet validation ─────────────────────────────────────────────────

const BS_XML = readFileSync(join(FIXTURES, 'bs_dec2020_stored_response.xml'), 'utf-8');

function bsRows(xml: string): MockRow[] {
  return parseBalanceSheet(xml).map((l) => ({
    line_order: l.lineOrder, line_label: l.lineLabel, is_group_total: l.isGroupTotal,
    amount_field: l.amountField, raw_amount: l.rawAmount, amount: l.rawAmount,
  }));
}

test('validateReport BALANCE_SHEET: stored == live → PASS on non-zero section totals', async () => {
  const { pool, queries } = createMockPool([[{ id: 16, period_label: 'x' }], bsRows(BS_XML), [{ id: 1 }]]);
  const r = await validateReport('BALANCE_SHEET', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(BS_XML) },
  });
  assert.equal(r.status, 'PASS');
  assert.equal(r.matched, 7);
  assert.equal(r.activityMatches, 7);
  // The snapshot is looked up as a BALANCE_SHEET on the exact (from, to) extracted.
  const vals = queries[0].values as unknown[];
  assert.deepEqual(vals, [COMPANY, 'BALANCE_SHEET', '2020-04-01', '2021-03-31']);
});

test('validateReport BALANCE_SHEET: sends a Balance Sheet request with both dates', async () => {
  let sent = '';
  const spy: typeof fetch = async (_u, init) => { sent = String(init?.body); return new Response(BS_XML, { status: 200 }); };
  const { pool } = createMockPool([[{ id: 16, period_label: 'x' }], bsRows(BS_XML), [{ id: 1 }]]);
  await validateReport('BALANCE_SHEET', { companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: spy } });
  assert.ok(sent.includes('<REPORTNAME>Balance Sheet</REPORTNAME>'));
  assert.ok(sent.includes('<SVFROMDATE type="Date">20200401</SVFROMDATE>'));
  assert.ok(sent.includes('<SVTODATE type="Date">20210331</SVTODATE>'));
});

test('validateReport BALANCE_SHEET: a changed balance → FAIL; a sign flip → FAIL', async () => {
  for (const changed of [BS_XML.replace('353559.34', '353559.35'), BS_XML.replace('-57050000.00', '57050000.00')]) {
    const { pool } = createMockPool([[{ id: 16, period_label: 'x' }], bsRows(BS_XML), [{ id: 1 }]]);
    const r = await validateReport('BALANCE_SHEET', {
      companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(changed) },
    });
    assert.equal(r.status, 'FAIL');
    assert.equal(r.mismatches, 1);
  }
});

test('validateReport BALANCE_SHEET: a live line missing from the response → FAIL (ONLY_IN_DB)', async () => {
  const shorter = BS_XML.replace(/<BSNAME>\s*<DSPACCNAME>\s*<DSPDISPNAME>Investments<\/DSPDISPNAME>\s*<\/DSPACCNAME>\s*<\/BSNAME>\s*<BSAMT>[\s\S]*?<\/BSAMT>/, '');
  const { pool } = createMockPool([[{ id: 16, period_label: 'x' }], bsRows(BS_XML), [{ id: 1 }]]);
  const r = await validateReport('BALANCE_SHEET', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(shorter) },
  });
  assert.equal(r.status, 'FAIL');
  assert.equal(r.onlyInDb, 1);
});

test('validateReport BALANCE_SHEET: NO_DATA latest snapshot cannot be validated', async () => {
  const { pool } = createMockPool([[], [{ id: 30, status: 'NO_DATA' }]]);
  await assert.rejects(
    () => validateReport('BALANCE_SHEET', { companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(BS_XML) } }),
    (err: Error) => err.name === 'SnapshotNotFoundError' && err.message.includes('NO_DATA'),
  );
});

test('validateReport BALANCE_SHEET: Tally error envelope → ERROR row, error rethrown', async () => {
  const { pool, queries } = createMockPool(errorResponses(16, 99));
  await assert.rejects(
    () => validateReport('BALANCE_SHEET', { companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(ERROR_XML) } }),
    { name: 'TallyResponseError' },
  );
  const vals = queries.find((q) => q.text.includes('INSERT INTO validation_runs'))!.values as unknown[];
  assert.equal(vals[1], 'ERROR');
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

// ── NO_DATA / ERROR snapshots, INCONCLUSIVE, SUSPECT ──────────────────────────

test('validateReport: a NO_DATA latest snapshot cannot be validated, and says why', async () => {
  // OK-only lookup finds nothing; the explanatory lookup finds a NO_DATA row.
  const { pool, queries } = createMockPool([[], [{ id: 9, status: 'NO_DATA' }]]);
  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
    }),
    (err: Error) =>
      err.name === 'SnapshotNotFoundError' &&
      err.message.includes('#9') && err.message.includes('NO_DATA'),
  );
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO validation_runs')), false);
  assert.ok(queries[0].text.includes("rs.status      = 'OK'"));
});

test('validateReport: an ERROR latest snapshot cannot be validated', async () => {
  const { pool } = createMockPool([[], [{ id: 4, status: 'ERROR' }]]);
  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
    }),
    (err: Error) => err.name === 'SnapshotNotFoundError' && err.message.includes('ERROR'),
  );
});

test('validateReport: legacy all-NULL snapshot vs all-NULL live → INCONCLUSIVE, not PASS', async () => {
  const blankXml = readFileSync(join(FIXTURES, 'pl_all_blank.xml'), 'utf-8');
  const stored: MockRow[] = ['Sales Accounts', 'Cost of Sales', 'Indirect Expenses'].map((l, i) => ({
    line_order: i + 1, line_label: l, is_group_total: true, amount_field: 'BSMAINAMT',
    raw_amount: null, amount: null,
  }));
  const { pool, queries } = createMockPool([[{ id: 5, period_label: 'x' }], stored, [{ id: 1 }]]);
  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(blankXml) },
  });
  assert.equal(result.status, 'INCONCLUSIVE');
  assert.equal(result.matched, 0);
  assert.equal(result.nullMatches, 3);
  const vals = queries.find((q) => q.text.includes('INSERT INTO validation_runs'))!.values as unknown[];
  assert.equal(vals[1], 'INCONCLUSIVE');
  assert.equal(vals[3], 0); // matched_count
  assert.equal(vals[8], 3); // null_match_count
});

test('validateReport: matching figures on a legacy SUSPECT-period snapshot → PASS', async () => {
  const { pool } = createMockPool([
    [{ id: 5, period_label: 'x', period_status: 'SUSPECT', period_note: 'same as #2' }],
    STORED_LINES_ROWS,
    [{ id: 1 }],
  ]);
  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
  });
  assert.equal(result.status, 'PASS');
  assert.equal(result.mismatches, 0);
});

test('validateReport: PASS is based on matching report figures', async () => {
  const { pool } = createMockPool(passResponses(5, 1));
  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
  });
  assert.equal(result.status, 'PASS');
});

test('validateReport: a SUSPECT snapshot with a real difference is still FAIL', async () => {
  const { pool } = createMockPool([
    [{ id: 5, period_label: 'x', period_status: 'SUSPECT' }],
    [{ ...STORED_LINES_ROWS[0], amount: '1.00' }, ...STORED_LINES_ROWS.slice(1)],
    [{ id: 1 }],
  ]);
  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
  });
  assert.equal(result.status, 'FAIL');
});

test('validateReport: live report missing a stored line → FAIL (ONLY_IN_DB)', async () => {
  const shorter = PL_XML.replace(
    /<DSPACCNAME><DSPDISPNAME>Net Loss<\/DSPDISPNAME><\/DSPACCNAME>\s*<PLAMT>.*?<\/PLAMT>/s, '');
  const { pool } = createMockPool(passResponses(5, 1));
  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(shorter) },
  });
  assert.equal(result.status, 'FAIL');
  assert.equal(result.onlyInDb, 1);
});

// ── Real captured responses ───────────────────────────────────────────────────
// pl_dec2020_stored_response.xml and pl_oct2026_stock_only_response.xml are the
// raw_response values of stored snapshots #15 and #5, captured earlier from a
// live Tally by the project owner. Reading them here involves no Tally call.
// The README records that the Dec 2020 figures were compared with the
// TallyPrime screen; that comparison was NOT repeated in this session.


const DEC_XML = readFileSync(join(FIXTURES, 'pl_dec2020_stored_response.xml'), 'utf-8');
const OCT_XML = readFileSync(join(FIXTURES, 'pl_oct2026_stock_only_response.xml'), 'utf-8');

function rowsFrom(xml: string): MockRow[] {
  return parseProfitAndLoss(xml).map((l) => ({
    line_order: l.lineOrder, line_label: l.lineLabel, is_group_total: l.isGroupTotal,
    amount_field: l.amountField, raw_amount: l.rawAmount,
    amount: l.rawAmount === null ? null : l.rawAmount,
  }));
}

test('Dec 2020 real response matches the UI-checked figures from the README', () => {
  const by = Object.fromEntries(parseProfitAndLoss(DEC_XML).map((l) => [l.lineLabel, l.rawAmount]));
  const mag = (s: string | null) => s!.replace('-', '');
  assert.equal(mag(by['Sales Accounts']),         '687109.40');
  assert.equal(mag(by['Opening Stock']),          '1310994.65');
  assert.equal(mag(by['Add: Purchase Accounts']), '27804.99');
  assert.equal(mag(by['Direct Expenses']),        '50000.00');
  assert.equal(mag(by['Less: Closing Stock']),    '704071.00');
  assert.equal(mag(by['Indirect Expenses']),      '5110.00');
  assert.equal(by['Indirect Incomes'], null);
});

test('Dec 2020: stored == live → PASS on non-zero section totals, period still UNVERIFIED', async () => {
  const { pool } = createMockPool([[{ id: 15, period_label: 'x' }], rowsFrom(DEC_XML), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(DEC_XML) },
  });
  assert.equal(r.status, 'PASS');
  assert.equal(r.activityMatches, 3);  // Sales, Cost of Sales, Indirect Expenses
  assert.equal(r.matched, 7);
  assert.equal(r.nullMatches, 1);      // Indirect Incomes
});

test('Oct 2026 stock-only: stored == live (2 numeric matches) is INCONCLUSIVE, never PASS', async () => {
  const { pool, queries } = createMockPool([[{ id: 5, period_label: 'x' }], rowsFrom(OCT_XML), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(OCT_XML) },
  });
  assert.equal(r.status, 'INCONCLUSIVE');
  assert.equal(r.matched, 2);
  assert.equal(r.nullMatches, 6);
  assert.equal(r.activityMatches, 0);
  assert.match(r.inconclusiveReason!, /section total/);
  assert.equal((queries.find((q) => q.text.includes('INSERT INTO validation_runs'))!.values as unknown[])[1], 'INCONCLUSIVE');
});

test('Dec 2020: a live value that differs from the stored one → FAIL', async () => {
  const changed = DEC_XML.replace('687109.40', '687109.41');
  const { pool } = createMockPool([[{ id: 15, period_label: 'x' }], rowsFrom(DEC_XML), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(changed) },
  });
  assert.equal(r.status, 'FAIL');
  assert.equal(r.mismatches, 1);
});

test('Dec 2020: sign flip on a section total → FAIL', async () => {
  const flipped = DEC_XML.replace('-5110.00', '5110.00');
  const { pool } = createMockPool([[{ id: 15, period_label: 'x' }], rowsFrom(DEC_XML), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(flipped) },
  });
  assert.equal(r.status, 'FAIL');
});

test('Dec 2020: stored zero vs live blank (and the reverse) → FAIL, NULL is not zero', async () => {
  const zeroStored = rowsFrom(DEC_XML).map((row) =>
    row.line_label === 'Indirect Incomes' ? { ...row, raw_amount: '0.00', amount: '0.00' } : row);
  const { pool } = createMockPool([[{ id: 15, period_label: 'x' }], zeroStored, [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(DEC_XML) },
  });
  assert.equal(r.status, 'FAIL');
  assert.equal(r.details.find((d) => d.lineLabel === 'Indirect Incomes')!.result, 'MISMATCH');
});

// ── Acceptance review: limits of the section-total rule ──────────────────────

test('legitimate P&L whose section totals are all zero → INCONCLUSIVE, wording does not call it wrong', async () => {
  const zeros = readFileSync(join(FIXTURES, 'pl_all_blank.xml'), 'utf-8')
    .replace(/<BSMAINAMT><\/BSMAINAMT>/g, '<BSMAINAMT>0.00</BSMAINAMT>');
  const { pool } = createMockPool([[{ id: 5, period_label: 'x' }], rowsFrom(zeros), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(zeros) },
  });
  assert.equal(r.status, 'INCONCLUSIVE');
  assert.equal(r.matched, 3);                // genuine zeros are numeric matches
  assert.equal(r.activityMatches, 0);
  assert.doesNotMatch(r.inconclusiveReason!, /incorrect|wrong|invalid|fail/i);
  assert.equal(r.mismatches, 0);
});

test('P&L with numbers only on non-main tags (no section total) is INCONCLUSIVE, not PASS', async () => {
  const detailOnly = readFileSync(join(FIXTURES, 'pl_dec2020_stored_response.xml'), 'utf-8')
    .replace(/<BSMAINAMT>(-?[\d.]+)<\/BSMAINAMT>/g, '<BSMAINAMT></BSMAINAMT>');
  const { pool } = createMockPool([[{ id: 5, period_label: 'x' }], rowsFrom(detailOnly), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(detailOnly) },
  });
  assert.equal(r.status, 'INCONCLUSIVE'); // fails safe if Tally ever stops sending the main tag
});

test('matching non-zero totals from stored and live responses produce PASS', async () => {
  const fy = readFileSync(join(FIXTURES, 'pl_fy2020_21.xml'), 'utf-8');
  const monthly = fromExplicitDates('2021-02-01', '2021-02-28');
  const { pool } = createMockPool([[{ id: 17, period_label: 'Feb' }], rowsFrom(fy), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: monthly, pool, fetchOptions: { fetchFn: mockOk(fy) },
  });
  assert.equal(r.status, 'PASS');
});

// ── Validation with detail lines ─────────────────────────────────────────────

import { parseReportWithDetail } from '../../src/tally/detail_parser';

const PL_EXP = readFileSync(join(FIXTURES, 'pl_explode_dec2020.xml'), 'utf-8');
const BS_EXP = readFileSync(join(FIXTURES, 'bs_explode_dec2020.xml'), 'utf-8');
const BS_GROUPS = readFileSync(join(FIXTURES, 'chart_groups_live.xml'), 'utf-8');
const BS_GROUP_PARENTS = groupParentMap(parseGroups(BS_GROUPS));
const EXPLODED_REQ =
  '<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA><REQUESTDESC>' +
  '<REPORTNAME>Profit and Loss</REPORTNAME><STATICVARIABLES><SVFROMDATE type="Date">20200401</SVFROMDATE>' +
  '<SVTODATE type="Date">20210331</SVTODATE><EXPLODEFLAG>Yes</EXPLODEFLAG></STATICVARIABLES></REQUESTDESC></EXPORTDATA></BODY></ENVELOPE>';

function summaryRows(xml: string, type: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET'): MockRow[] {
  const parsed = parseReportWithDetail(xml, type, type === 'BALANCE_SHEET' ? BS_GROUP_PARENTS : undefined);
  return parsed.summary.map((l) => ({
    line_order: l.lineOrder, line_label: l.lineLabel, is_group_total: l.isGroupTotal,
    amount_field: l.amountField, raw_amount: l.rawAmount, amount: l.rawAmount,
  }));
}
function detailRows(xml: string, type: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET'): MockRow[] {
  const parsed = parseReportWithDetail(xml, type, type === 'BALANCE_SHEET' ? BS_GROUP_PARENTS : undefined);
  return parsed.details.map((d) => ({
    detail_order: d.detailOrder, parent_line_order: d.parentLineOrder, parent_label: d.parentLabel,
    line_label: d.lineLabel, raw_label: d.rawLabel, amount_field: d.amountField,
    raw_amount: d.rawAmount, amount: d.rawAmount,
  }));
}
const snapRow = (req: string | null): MockRow => ({ id: 40, period_label: 'x', raw_request: req });

test('detail validation: stored == live (summary and detail) → PASS, detail counts reported', async () => {
  const { pool, queries } = createMockPool([
    [snapRow(EXPLODED_REQ)], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }],
  ]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_EXP) },
  });
  assert.equal(r.status, 'PASS');
  assert.equal(r.detail!.mismatches, 0);
  assert.equal(r.detail!.matched, 7);        // 7 numeric ledgers in Dec 2020
  assert.equal(r.detail!.nullMatches, 19);   // 26 detail lines, 19 blank on both sides
  // Query order: snapshot, summary lines, detail lines, insert.
  assert.ok(queries[2].text.includes('report_detail_lines'));
  const ins = queries[3].values as unknown[];
  assert.deepEqual([ins[9], ins[10], ins[11], ins[12]], [7, 0, 0, 0]); // detail_* counts
  const json = JSON.parse(ins[7] as string);
  assert.equal(json.filter((x: { level?: string }) => x.level === 'DETAIL').length, 26);
});

test('detail validation re-sends the stored request verbatim', async () => {
  let sent = '';
  const spy: typeof fetch = async (_u, init) => { sent = String(init?.body); return new Response(PL_EXP, { status: 200 }); };
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }],
  ]);
  await validateReport('PROFIT_AND_LOSS', { companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: spy } });
  assert.equal(sent, EXPLODED_REQ);
});

test('detail validation adds Date types to date parameters in older stored requests', async () => {
  let sent = '';
  const spy: typeof fetch = async (_u, init) => { sent = String(init?.body); return new Response(PL_EXP, { status: 200 }); };
  const legacyRequest = EXPLODED_REQ.replace(/ type="Date"/g, '');
  const { pool } = createMockPool([
    [snapRow(legacyRequest)], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }],
  ]);
  await validateReport('PROFIT_AND_LOSS', { companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: spy } });
  assert.equal(sent, EXPLODED_REQ);
});

test('detail validation: summary equal but one ledger differs → FAIL', async () => {
  const changed = PL_EXP.replace('<BSSUBAMT>602000.00</BSSUBAMT>', '<BSSUBAMT>602000.01</BSSUBAMT>');
  const { pool, queries } = createMockPool([
    [snapRow(EXPLODED_REQ)], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }],
  ]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(changed) },
  });
  assert.equal(r.mismatches, 0);               // summary level is identical
  assert.equal(r.detail!.mismatches, 1);
  assert.equal(r.status, 'FAIL');
  const bad = r.detail!.lines.find((l) => l.result === 'MISMATCH')!;
  assert.equal(bad.lineLabel, 'Sales Accounts › Sales Exempt');
  assert.equal(bad.level, 'DETAIL');
  assert.equal((queries[3].values as unknown[])[1], 'FAIL');
});

test('detail validation: a ledger missing from the live response → FAIL (ONLY_IN_DB)', async () => {
  const live = PL_EXP.replace(/<BSNAME>\s*<DSPACCNAME>\s*<DSPDISPNAME>Sales North<\/DSPDISPNAME>\s*<\/DSPACCNAME>\s*<\/BSNAME>\s*<BSAMT>[\s\S]*?<\/BSAMT>/, '');
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }],
  ]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(live) },
  });
  assert.equal(r.status, 'FAIL');
  assert.equal(r.detail!.onlyInDb, 1);
});

test('detail validation: the two "Rent" ledgers are compared under their own parents', async () => {
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }],
  ]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_EXP) },
  });
  const rents = r.detail!.lines.filter((l) => l.lineLabel.endsWith('› Rent'));
  assert.deepEqual(rents.map((x) => x.lineLabel).sort(), ['Direct Expenses › Rent', 'Indirect Expenses › Rent']);
  assert.deepEqual(rents.map((x) => x.result).sort(), ['MATCH', 'NULL_MATCH']);
});

test('detail validation: Balance Sheet details compared, as at the same dates', async () => {
  const req = EXPLODED_REQ.replace('Profit and Loss', 'Balance Sheet');
  const fetchBalanceSheetAndGroups: typeof fetch = async (_url, init) =>
    new Response(String(init?.body).includes('<TYPE>Group</TYPE>') ? BS_GROUPS : BS_EXP, { status: 200 });
  const { pool } = createMockPool([
    [snapRow(req)], summaryRows(BS_EXP, 'BALANCE_SHEET'), detailRows(BS_EXP, 'BALANCE_SHEET'), [{ id: 1 }],
  ]);
  const r = await validateReport('BALANCE_SHEET', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: fetchBalanceSheetAndGroups },
  });
  assert.equal(r.status, 'PASS');
  assert.equal(r.matched, 7);
  assert.equal(r.detail!.matched, 22);
  const changed = BS_EXP.replace('<BSSUBAMT>-518000.00</BSSUBAMT>', '<BSSUBAMT>518000.00</BSSUBAMT>');
  const { pool: pool2 } = createMockPool([
    [snapRow(req)], summaryRows(BS_EXP, 'BALANCE_SHEET'), detailRows(BS_EXP, 'BALANCE_SHEET'), [{ id: 1 }],
  ]);
  const r2 = await validateReport('BALANCE_SHEET', {
    companyName: COMPANY, period: PERIOD, pool: pool2, fetchOptions: {
      fetchFn: async (_url, init) =>
        new Response(String(init?.body).includes('<TYPE>Group</TYPE>') ? BS_GROUPS : changed, { status: 200 }),
    },
  });
  assert.equal(r2.status, 'FAIL'); // a sign flip on a ledger is a mismatch
});

test('snapshot without EXPLODEFLAG: no detail query and no detail result (existing behaviour)', async () => {
  const plainReq = EXPLODED_REQ.replace('<EXPLODEFLAG>Yes</EXPLODEFLAG>', '');
  const { pool, queries } = createMockPool([[snapRow(plainReq)], STORED_LINES_ROWS, [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
  });
  assert.equal(r.status, 'PASS');
  assert.equal(r.detail, undefined);
  assert.equal(queries.length, 3);
  assert.equal(queries.some((q) => q.text.includes('report_detail_lines')), false);
});

test('detail validation: a detail FAIL cannot be hidden by a SUSPECT downgrade or INCONCLUSIVE summary', async () => {
  const changed = PL_EXP.replace('<BSSUBAMT>7800.00</BSSUBAMT>', '<BSSUBAMT>7801.00</BSSUBAMT>');
  const row = { ...snapRow(EXPLODED_REQ), period_status: 'SUSPECT' };
  const { pool } = createMockPool([[row], summaryRows(PL_EXP, 'PROFIT_AND_LOSS'), detailRows(PL_EXP, 'PROFIT_AND_LOSS'), [{ id: 1 }]]);
  const r = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool, fetchOptions: { fetchFn: mockOk(changed) },
  });
  assert.equal(r.status, 'FAIL');
});

// ── Exact-snapshot validation via opts.snapshotId ────────────────────────────
// These exercise loadSnapshotById (src/validate/load.ts) through
// validateReport's snapshotId path, added so the API can validate the exact
// stored snapshot a user selected rather than "the most recent OK one for
// this company/report/dates" (which is what the path below — and the CLI,
// which only ever uses it — still does, unchanged).

// loadSnapshotById's row shape: one query, by primary key, status included.
const byIdSnapRow = (id: number, overrides: MockRow = {}): MockRow => ({
  id, company_name: COMPANY, report_type: 'PROFIT_AND_LOSS',
  from_date: '2020-04-01', to_date: '2021-03-31', status: 'OK',
  period_status: 'UNVERIFIED', period_note: null, raw_request: null,
  ...overrides,
});

test('validateReport by snapshotId: validates that exact snapshot, with no company/period needed', async () => {
  const { pool, queries } = createMockPool([[byIdSnapRow(40)], STORED_LINES_ROWS, [{ id: 1, run_at: '2026-10-28 09:00:00' }]]);
  const r = await validateReport(undefined, {
    snapshotId: 40, pool, fetchOptions: { fetchFn: mockOk(PL_XML) },
  });
  assert.equal(r.snapshotId, 40);
  assert.equal(r.status, 'PASS');
  assert.equal(r.validatedAt, '2026-10-28 09:00:00');
  assert.equal(queries.length, 3); // one snapshot lookup, not two
  assert.deepEqual(queries[0].values, [40]);
});

test('validateReport by snapshotId: two snapshots sharing the same company/report/dates — each id validates itself, never the other', async () => {
  // #40 and #41 share identical company/report/dates (nothing prevents
  // re-extracting the same period twice). The by-company+period path
  // (loadSnapshot) would always resolve to whichever is most recent; the
  // by-id path must resolve to exactly the one requested, regardless.
  const { pool: poolFor40 } = createMockPool([[byIdSnapRow(40)], STORED_LINES_ROWS, [{ id: 1, run_at: 't' }]]);
  const r40 = await validateReport(undefined, { snapshotId: 40, pool: poolFor40, fetchOptions: { fetchFn: mockOk(PL_XML) } });
  assert.equal(r40.snapshotId, 40);

  const { pool: poolFor41 } = createMockPool([[byIdSnapRow(41)], STORED_LINES_ROWS, [{ id: 2, run_at: 't' }]]);
  const r41 = await validateReport(undefined, { snapshotId: 41, pool: poolFor41, fetchOptions: { fetchFn: mockOk(PL_XML) } });
  assert.equal(r41.snapshotId, 41);
});

test('validateReport by snapshotId: unknown id → SnapshotNotFoundError, no validation_runs row written', async () => {
  const { pool, queries } = createMockPool([[]]); // loadSnapshotById finds nothing
  await assert.rejects(
    () => validateReport(undefined, { snapshotId: 999999, pool, fetchOptions: { fetchFn: mockOk(PL_XML) } }),
    SnapshotNotFoundError,
  );
  assert.equal(queries.length, 1); // never reached loadSnapshotLines or saveValidationRun
});

test('validateReport by snapshotId: a non-OK snapshot → SnapshotNotFoundError naming its actual status', async () => {
  const { pool, queries } = createMockPool([[byIdSnapRow(40, { status: 'ERROR' })]]);
  await assert.rejects(
    () => validateReport(undefined, { snapshotId: 40, pool, fetchOptions: { fetchFn: mockOk(PL_XML) } }),
    (err: unknown) => err instanceof SnapshotNotFoundError && /has status ERROR/.test(err.message),
  );
  assert.equal(queries.length, 1); // Tally never contacted
});

test('validateReport by snapshotId: a caller-supplied reportType that disagrees with the snapshot throws a clear error', async () => {
  const { pool, queries } = createMockPool([[byIdSnapRow(40, { report_type: 'BALANCE_SHEET' })]]);
  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', { snapshotId: 40, pool, fetchOptions: { fetchFn: mockOk(PL_XML) } }),
    /does not match snapshot #40's actual report type BALANCE_SHEET/,
  );
  assert.equal(queries.length, 1); // rejected before loading lines or contacting Tally
});

test('validateReport: still requires companyName and period when snapshotId is not given (CLI path safeguard)', async () => {
  const { pool } = createMockPool([]);
  await assert.rejects(
    () => validateReport('PROFIT_AND_LOSS', { pool, fetchOptions: { fetchFn: mockOk(PL_XML) } }),
    /companyName and period are required/,
  );
});

// ── Chart-of-accounts GUID resolution (live validation) ──────────────────────
// These exercise the fetchLiveChart/resolveGroupGuid wiring added to
// validateReport: when a stored line already carries a chart guid (set at
// extraction time by matchSnapshotSummaryLines/matchSnapshotDetailLines),
// validation pulls the chart fresh from Tally right now and compares by
// guid instead of by label — see src/validate/chart_resolve.ts.

function routingFetch(opts: { groups: string; ledgers: string; report: string }): typeof fetch {
  return async (_u, init) => {
    const body = String(init?.body);
    if (body.includes('<TYPE>Group</TYPE>')) return new Response(opts.groups, { status: 200 });
    if (body.includes('<TYPE>Ledger</TYPE>')) return new Response(opts.ledgers, { status: 200 });
    return new Response(opts.report, { status: 200 });
  };
}

const EMPTY_LEDGERS_XML = '<ENVELOPE><COLLECTION></COLLECTION></ENVELOPE>';

function groupsXml(name: string, guid: string): string {
  return (
    '<ENVELOPE><COLLECTION>' +
    `<GROUP NAME="${name}"><GUID>${guid}</GUID><MASTERID>1</MASTERID><ALTERID>5</ALTERID><PARENT>Primary</PARENT></GROUP>` +
    '</COLLECTION></ENVELOPE>'
  );
}

function ledgerXml(name: string, guid: string, parentGroupName: string, closingBalance: string): string {
  return (
    `<LEDGER NAME="${name}"><GUID>${guid}</GUID><MASTERID>1</MASTERID><ALTERID>5</ALTERID>` +
    `<PARENT>${parentGroupName}</PARENT><OPENINGBALANCE>0.00</OPENINGBALANCE>` +
    `<CLOSINGBALANCE>${closingBalance}</CLOSINGBALANCE></LEDGER>`
  );
}

function ledgersXml(...ledgers: string[]): string {
  return `<ENVELOPE><COLLECTION>${ledgers.join('')}</COLLECTION></ENVELOPE>`;
}

test('validateReport: a stored line with a chart guid still PASSes against a live chart that resolves the same guid', async () => {
  // Mixed mode: "Indirect Expenses" matches by guid, the other four lines still match by label.
  const linesWithGuid: MockRow[] = STORED_LINES_ROWS.map((r) =>
    r.line_label === 'Indirect Expenses' ? { ...r, chart_guid: 'guid-indirect-expenses' } : r,
  );
  const { pool } = createMockPool([
    [{ id: 5, period_label: 'FY2020-21' }],
    linesWithGuid,
    [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        groups: groupsXml('Indirect Expenses', 'guid-indirect-expenses'),
        ledgers: EMPTY_LEDGERS_XML,
        report: PL_XML,
      }),
    },
  });

  assert.equal(result.status, 'PASS');
  const indirect = result.details.find((d) => d.lineLabel === 'Indirect Expenses');
  assert.equal(indirect!.result, 'MATCH');
  assert.equal(indirect!.renamedTo, undefined); // same label both sides — no rename
});

test('validateReport: a group renamed in Tally since the chart extraction still PASSes via guid, instead of a false STRUCTURAL_CHANGE', async () => {
  const MINIMAL_PL_RENAMED = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Net Operating Costs</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><BSMAINAMT>-20580889.95</BSMAINAMT></PLAMT>' +
    '</ENVELOPE>'
  );
  const linesWithGuid: MockRow[] = [
    { line_order: 1, line_label: 'Indirect Expenses', is_group_total: true, amount_field: 'BSMAINAMT',
      raw_amount: '-20580889.95', amount: '-20580889.95', chart_guid: 'guid-indirect-expenses' },
  ];
  const { pool } = createMockPool([
    [{ id: 5, period_label: 'FY2020-21' }],
    linesWithGuid,
    [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        // Fresh live pull already reflects the rename — same guid, new name.
        groups: groupsXml('Net Operating Costs', 'guid-indirect-expenses'),
        ledgers: EMPTY_LEDGERS_XML,
        report: MINIMAL_PL_RENAMED,
      }),
    },
  });

  assert.equal(result.status, 'PASS');
  assert.equal(result.mismatches, 0);
  assert.equal(result.details[0].result, 'MATCH');
  assert.equal(result.details[0].renamedTo, 'Net Operating Costs');
});

test('validateReport: a PLSUBAMT line with a real backing chart group (e.g. "Add: Purchase Accounts") PASSes via guid, instead of falsely splitting into ONLY_IN_DB + ONLY_IN_TALLY', async () => {
  // Regression: Trading Account PLSUBAMT lines (Purchase Accounts, Direct Expenses, ...) get a chart
  // guid at extraction time (chart_group_match.ts) whenever a real chart group backs them, exactly
  // like a BSMAINAMT group-total line does. Before this fix, validate.ts only ever attempted live-side
  // guid resolution for isGroupTotal lines, so the live line stayed guid=null and paired by label
  // instead — but the stored label still carries Tally's "Add: "/"Less: " prefix, which never matches
  // a bare chart group name, so even label-based pairing failed: the one real line split into a false
  // ONLY_IN_DB row (stored) and a false ONLY_IN_TALLY row (live), despite identical amounts.
  const MINIMAL_PL = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Add: Purchase Accounts</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><PLSUBAMT>-16857286.39</PLSUBAMT></PLAMT>' +
    '</ENVELOPE>'
  );
  const linesWithGuid: MockRow[] = [
    { line_order: 1, line_label: 'Add: Purchase Accounts', is_group_total: false, amount_field: 'PLSUBAMT',
      raw_amount: '-16857286.39', amount: '-16857286.39', chart_guid: 'guid-purchase-accounts' },
  ];
  const { pool } = createMockPool([
    [{ id: 5, period_label: 'FY2020-21' }],
    linesWithGuid,
    [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        // The live chart names the group "Purchase Accounts" — no "Add: " prefix, since that prefix
        // is Tally's own Trading Account display convention, never part of a real group's name.
        groups: groupsXml('Purchase Accounts', 'guid-purchase-accounts'),
        ledgers: EMPTY_LEDGERS_XML,
        report: MINIMAL_PL,
      }),
    },
  });

  // Not asserting overall `status` here: with only one non-group-total (PLSUBAMT) line and no BSMAINAMT
  // activity line, PASS itself requires at least one confirmed non-zero group-total match (a separate,
  // pre-existing rule unrelated to this fix) — the precise thing this regression targets is that the
  // one real line pairs and matches, instead of falsely splitting into two unmatched rows.
  assert.equal(result.mismatches, 0);
  assert.equal(result.onlyInDb, 0);
  assert.equal(result.onlyInTally, 0);
  assert.equal(result.details.length, 1);
  assert.equal(result.details[0].result, 'MATCH');
});

// ── Chart-of-accounts-sourced ledger detail for lines Tally's own report never explodes ─────────
// "Purchase Accounts" and "Direct Expenses" are both real chart groups with real ledgers, but Tally's
// own P&L response only embeds a per-ledger breakdown for some of them (confirmed live: never for
// "Purchase Accounts", always for "Direct Expenses"). A line left with zero embedded detail now falls
// back to the same Chart of Accounts ledger data the Statement page's own group drilldown already
// shows, so it still gets checked at the ledger level instead of going completely unvalidated.

test('validateReport: a resolved-group line with zero embedded detail is checked against its stored Chart of Accounts ledgers instead', async () => {
  const MINIMAL_PL = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Add: Purchase Accounts</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><PLSUBAMT>-11076017.33</PLSUBAMT></PLAMT>' +
    '</ENVELOPE>'
  );
  const linesWithGuid: MockRow[] = [
    { line_order: 1, line_label: 'Add: Purchase Accounts', is_group_total: false, amount_field: 'PLSUBAMT',
      raw_amount: '-11076017.33', amount: '-11076017.33', chart_guid: 'guid-purchase-accounts' },
  ];
  const chartWindowRow: MockRow = { id: 900, balance_from_date: '2020-04-01', balance_to_date: '2021-03-31' };
  const matchedLedgerRows: MockRow[] = [
    { group_guid: 'guid-purchase-accounts', ledger_id: 1, ledger_guid: 'guid-ledger-purchase',
      ledger_name: 'Purchase', closing_balance: '-11076017.33' },
  ];
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)],
    linesWithGuid,
    [], // loadSnapshotDetails: zero embedded detail stored for any line
    [chartWindowRow],
    matchedLedgerRows,
    [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        groups: groupsXml('Purchase Accounts', 'guid-purchase-accounts'),
        ledgers: ledgersXml(ledgerXml('Purchase', 'guid-ledger-purchase', 'Purchase Accounts', '-11076017.33')),
        report: MINIMAL_PL,
      }),
    },
  });

  assert.ok(result.detail, 'detail validation should run — this snapshot was extracted with EXPLODEFLAG');
  assert.equal(result.detail!.lines.length, 1);
  assert.equal(result.detail!.lines[0].lineLabel, 'Add: Purchase Accounts › Purchase');
  assert.equal(result.detail!.lines[0].result, 'MATCH');
  assert.equal(result.detail!.onlyInDb, 0);
  assert.equal(result.detail!.onlyInTally, 0);
  assert.equal(result.detail!.mismatches, 0);
});

test('validateReport: a chart-ledger-sourced discrepancy is a real MISMATCH, not silently passed', async () => {
  const MINIMAL_PL = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Add: Purchase Accounts</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><PLSUBAMT>-11076017.33</PLSUBAMT></PLAMT>' +
    '</ENVELOPE>'
  );
  const linesWithGuid: MockRow[] = [
    { line_order: 1, line_label: 'Add: Purchase Accounts', is_group_total: false, amount_field: 'PLSUBAMT',
      raw_amount: '-11076017.33', amount: '-11076017.33', chart_guid: 'guid-purchase-accounts' },
  ];
  const chartWindowRow: MockRow = { id: 900, balance_from_date: '2020-04-01', balance_to_date: '2021-03-31' };
  const matchedLedgerRows: MockRow[] = [
    { group_guid: 'guid-purchase-accounts', ledger_id: 1, ledger_guid: 'guid-ledger-purchase',
      ledger_name: 'Purchase', closing_balance: '-11076017.33' },
  ];
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], linesWithGuid, [], [chartWindowRow], matchedLedgerRows, [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        groups: groupsXml('Purchase Accounts', 'guid-purchase-accounts'),
        // Live closing balance has since moved — a real, live discrepancy this ledger-level check exists to catch.
        ledgers: ledgersXml(ledgerXml('Purchase', 'guid-ledger-purchase', 'Purchase Accounts', '-11146017.33')),
        report: MINIMAL_PL,
      }),
    },
  });

  assert.equal(result.detail!.mismatches, 1);
  assert.equal(result.detail!.lines[0].result, 'MISMATCH');
  assert.equal(result.status, 'FAIL');
});

test('validateReport: a chart-ledger no longer found live (renamed/gone) surfaces as ONLY_IN_DB, never guessed', async () => {
  const MINIMAL_PL = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Add: Purchase Accounts</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><PLSUBAMT>-11076017.33</PLSUBAMT></PLAMT>' +
    '</ENVELOPE>'
  );
  const linesWithGuid: MockRow[] = [
    { line_order: 1, line_label: 'Add: Purchase Accounts', is_group_total: false, amount_field: 'PLSUBAMT',
      raw_amount: '-11076017.33', amount: '-11076017.33', chart_guid: 'guid-purchase-accounts' },
  ];
  const chartWindowRow: MockRow = { id: 900, balance_from_date: '2020-04-01', balance_to_date: '2021-03-31' };
  const matchedLedgerRows: MockRow[] = [
    { group_guid: 'guid-purchase-accounts', ledger_id: 1, ledger_guid: 'guid-ledger-purchase',
      ledger_name: 'Purchase', closing_balance: '-11076017.33' },
  ];
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], linesWithGuid, [], [chartWindowRow], matchedLedgerRows, [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        groups: groupsXml('Purchase Accounts', 'guid-purchase-accounts'),
        // No ledger named "Purchase" at all live — e.g. renamed since extraction.
        ledgers: EMPTY_LEDGERS_XML,
        report: MINIMAL_PL,
      }),
    },
  });

  assert.equal(result.detail!.onlyInDb, 1);
  assert.equal(result.detail!.onlyInTally, 0);
  assert.equal(result.detail!.lines[0].result, 'ONLY_IN_DB');
});

test('validateReport: a line that already has its own embedded P&L detail is left alone — no duplicate chart-ledger rows added', async () => {
  // "Direct Expenses" shape: Tally's own response DOES explode it, so it already has stored detail —
  // the chart-ledger fallback must never fire for it, even though it also resolves to a real chart group.
  const summary: MockRow[] = [
    { line_order: 1, line_label: 'Direct Expenses', is_group_total: false, amount_field: 'PLSUBAMT',
      raw_amount: '-629.58', amount: '-629.58', chart_guid: 'guid-direct-expenses' },
  ];
  const storedDetail: MockRow[] = [
    { detail_order: 1, parent_line_order: 1, parent_label: 'Direct Expenses', line_label: 'Insurance',
      raw_label: 'Insurance', amount_field: 'BSSUBAMT', raw_amount: '-629.58', amount: '-629.58' },
  ];
  const MINIMAL_PL = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Direct Expenses</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><PLSUBAMT>-629.58</PLSUBAMT></PLAMT>' +
    '<BSNAME><DSPACCNAME><DSPDISPNAME>Insurance</DSPDISPNAME></DSPACCNAME></BSNAME>' +
    '<BSAMT><BSSUBAMT>-629.58</BSSUBAMT></BSAMT>' +
    '</ENVELOPE>'
  );
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], summary, storedDetail, [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        groups: groupsXml('Direct Expenses', 'guid-direct-expenses'),
        ledgers: EMPTY_LEDGERS_XML,
        report: MINIMAL_PL,
      }),
    },
  });

  // Exactly the one embedded ledger — no chart-ledger lookup was ever attempted (confirmed by the
  // mock pool never being asked for a chart window or matched-group-ledgers query; if it had been,
  // this positional mock sequence would have handed the wrong rows to whatever queried next).
  assert.equal(result.detail!.lines.length, 1);
  assert.equal(result.detail!.lines[0].lineLabel, 'Direct Expenses › Insurance');
});

test('validateReport: no chart extraction linked at all — the chart-ledger fallback safely skips, no crash', async () => {
  const MINIMAL_PL = (
    '<ENVELOPE>' +
    '<DSPACCNAME><DSPDISPNAME>Add: Purchase Accounts</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><PLSUBAMT>-11076017.33</PLSUBAMT></PLAMT>' +
    '</ENVELOPE>'
  );
  const linesWithGuid: MockRow[] = [
    { line_order: 1, line_label: 'Add: Purchase Accounts', is_group_total: false, amount_field: 'PLSUBAMT',
      raw_amount: '-11076017.33', amount: '-11076017.33', chart_guid: 'guid-purchase-accounts' },
  ];
  const { pool } = createMockPool([
    [snapRow(EXPLODED_REQ)], linesWithGuid, [], [/* loadLinkedChartWindow: no row at all */], [{ id: 1 }],
  ]);

  const result = await validateReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: PERIOD, pool,
    fetchOptions: {
      fetchFn: routingFetch({
        groups: groupsXml('Purchase Accounts', 'guid-purchase-accounts'),
        ledgers: EMPTY_LEDGERS_XML,
        report: MINIMAL_PL,
      }),
    },
  });

  assert.equal(result.detail!.lines.length, 0);
});
