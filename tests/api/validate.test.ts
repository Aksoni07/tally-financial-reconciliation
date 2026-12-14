import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

// ── Mock pool: queued responses consumed in call order ───────────────────────

function sequencedPool(responses: Record<string, unknown>[][]): { pool: Pool; queries: { text: string; values?: unknown[] }[] } {
  const queries: { text: string; values?: unknown[] }[] = [];
  let idx = 0;
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    const rows = responses[idx++] ?? [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  return { pool: { query } as unknown as Pool, queries };
}

function neverQueriedPool(): Pool {
  return { query: async () => { throw new Error('pool.query should not have been called'); } } as unknown as Pool;
}

async function withServer(
  deps: Parameters<typeof createApp>[0],
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = createApp(deps);
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// loadSnapshotById's row shape (src/validate/load.ts): one query, by primary key.
const SNAPSHOT_ROW = {
  id: 57, company_name: 'Venkateshwara Traders', report_type: 'PROFIT_AND_LOSS',
  from_date: '2021-01-01', to_date: '2021-01-31', status: 'OK',
  period_status: 'UNVERIFIED', period_note: '',
  raw_request: '<ENVELOPE><REQUEST/></ENVELOPE>',
};

const STORED_LINE_MATCH = {
  line_order: 1, line_label: 'Sales Accounts', is_group_total: true,
  amount_field: 'BSMAINAMT', raw_amount: '1000.00', amount: '1000.00',
};

const RUN_ROW = { id: 900, run_at: '2026-10-28 10:00:00' };

const PL_MATCH_XML = `<ENVELOPE>
  <DSPACCNAME><DSPDISPNAME>Sales Accounts</DSPDISPNAME></DSPACCNAME>
  <PLAMT><PLSUBAMT></PLSUBAMT><BSMAINAMT>1000.00</BSMAINAMT></PLAMT>
</ENVELOPE>`;

const PL_MISMATCH_XML = `<ENVELOPE>
  <DSPACCNAME><DSPDISPNAME>Sales Accounts</DSPDISPNAME></DSPACCNAME>
  <PLAMT><PLSUBAMT></PLSUBAMT><BSMAINAMT>2000.00</BSMAINAMT></PLAMT>
</ENVELOPE>`;

function mockFetch(body: string): typeof fetch {
  return async () => new Response(body, { status: 200 });
}
function mockFetchNetworkError(): typeof fetch {
  return async () => { throw new Error('ECONNREFUSED'); };
}

async function postValidate(baseUrl: string, snapshotId: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/validate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshotId }),
  });
}

// ── Input validation ─────────────────────────────────────────────────────────

test('POST /api/validate: missing snapshotId → 400, DB never touched', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await postValidate(baseUrl, undefined);
    assert.equal(res.status, 400);
  });
});

test('POST /api/validate: non-numeric snapshotId → 400', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 'abc');
    assert.equal(res.status, 400);
  });
});

// ── Eligibility — resolved by loadSnapshotById in one query ──────────────────

test('POST /api/validate: unknown snapshot id → 404', async () => {
  const { pool, queries } = sequencedPool([[]]); // loadSnapshotById finds nothing
  await withServer({ pool }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 999999);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.match(body.error.message, /No snapshot found with id 999999/);
    assert.equal(queries.length, 1); // one query, not two
  });
});

test('POST /api/validate: a non-OK snapshot (e.g. ERROR) → 409, Tally never contacted', async () => {
  const { pool, queries } = sequencedPool([[{ ...SNAPSHOT_ROW, status: 'ERROR' }]]);
  await withServer({ pool, tallyFetchFn: mockFetchNetworkError() }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 57);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.match(body.error.message, /has status ERROR/);
    assert.equal(queries.length, 1); // resolved and rejected by the one query
  });
});

// ── Successful validation ─────────────────────────────────────────────────────

test('POST /api/validate: matching live data → PASS, requestedSnapshotId equals the real snapshotId', async () => {
  const { pool, queries } = sequencedPool([
    [SNAPSHOT_ROW],       // loadSnapshotById (one query, not two)
    [STORED_LINE_MATCH],  // loadSnapshotLines
    [RUN_ROW],            // saveValidationRun
  ]);
  await withServer({ pool, tallyFetchFn: mockFetch(PL_MATCH_XML) }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 57);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.requestedSnapshotId, 57);
    assert.equal(body.snapshotId, 57);
    assert.equal(body.snapshotId, body.requestedSnapshotId);
    assert.equal(body.validationRunId, 900);
    assert.equal(body.validatedAt, '2026-10-28 10:00:00');
    assert.equal(body.status, 'PASS');
    assert.equal(body.matched, 1);
    assert.equal(body.activityMatches, 1);
    assert.equal(body.details[0].result, 'MATCH');
    assert.equal(queries.length, 3); // exactly one snapshot lookup, not a separate pre-check + validateReport lookup
    assert.deepEqual(queries[0].values, [57]);
  });
});

test('POST /api/validate: a genuine amount difference → FAIL with the mismatch visible in details', async () => {
  const { pool } = sequencedPool([[SNAPSHOT_ROW], [STORED_LINE_MATCH], [RUN_ROW]]);
  await withServer({ pool, tallyFetchFn: mockFetch(PL_MISMATCH_XML) }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 57);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.status, 'FAIL');
    assert.equal(body.mismatches, 1);
    assert.equal(body.details[0].result, 'MISMATCH');
    assert.equal(body.details[0].storedAmount, '1000.00');
    assert.equal(body.details[0].liveAmount, '2000.00');
  });
});

// ── Duplicate-snapshot scenario: the exact selected row is validated ─────────

test('POST /api/validate: two OK snapshots share the same company/report/dates — selecting either validates that exact one', async () => {
  // Snapshot #57 and #58 share identical company, report type, and dates —
  // nothing prevents re-extracting the same period twice. Selecting #58
  // (the OLDER one by fetched_at, which the old company+period lookup would
  // never pick) must still validate exactly #58, not #57.
  const SNAPSHOT_58 = { ...SNAPSHOT_ROW, id: 58 };

  const run58 = sequencedPool([[SNAPSHOT_58], [STORED_LINE_MATCH], [{ id: 901, run_at: '2026-10-28 09:00:00' }]]);
  await withServer({ pool: run58.pool, tallyFetchFn: mockFetch(PL_MATCH_XML) }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 58);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.requestedSnapshotId, 58);
    assert.equal(body.snapshotId, 58); // not 57, even though #57 shares company/report/dates
  });

  const run57 = sequencedPool([[SNAPSHOT_ROW], [STORED_LINE_MATCH], [RUN_ROW]]);
  await withServer({ pool: run57.pool, tallyFetchFn: mockFetch(PL_MATCH_XML) }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 57);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.requestedSnapshotId, 57);
    assert.equal(body.snapshotId, 57); // not 58
  });
});

// ── Tally failures ────────────────────────────────────────────────────────────

test('POST /api/validate: Tally unreachable during validation → 503, not a false pass', async () => {
  const { pool } = sequencedPool([[SNAPSHOT_ROW], [STORED_LINE_MATCH], [RUN_ROW]]);
  await withServer({ pool, tallyFetchFn: mockFetchNetworkError() }, async (baseUrl) => {
    const res = await postValidate(baseUrl, 57);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.ok(typeof body.error.message === 'string');
    assert.ok(!('status' in body) || body.status !== 'PASS');
  });
});

// ── Duplicate-submission protection ───────────────────────────────────────────

test('POST /api/validate: a second concurrent request for the same snapshot is rejected', async () => {
  let resolveFirst: (() => void) | undefined;
  const slowFetch: typeof fetch = async () => {
    await new Promise<void>((resolve) => { resolveFirst = resolve; });
    return new Response(PL_MATCH_XML, { status: 200 });
  };
  const { pool } = sequencedPool([[SNAPSHOT_ROW], [STORED_LINE_MATCH], [RUN_ROW]]);

  await withServer({ pool, tallyFetchFn: slowFetch }, async (baseUrl) => {
    const firstReq = postValidate(baseUrl, 57);

    await new Promise((r) => setTimeout(r, 50));

    const secondRes = await postValidate(baseUrl, 57);
    assert.equal(secondRes.status, 409);

    resolveFirst?.();
    const firstRes = await firstReq;
    assert.equal(firstRes.status, 200);
  });
});
