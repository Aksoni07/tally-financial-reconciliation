import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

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

const COUNT_ROW = { count: '1' };
const RUN_ROW = {
  id: 900, snapshot_id: 57, company_name: 'Venkateshwara Traders', report_type: 'PROFIT_AND_LOSS',
  from_date: '2021-01-01', to_date: '2021-01-31', period_label: '2021-01-01 to 2021-01-31',
  run_at: '2026-10-28 10:00:00', status: 'PASS', error_message: null,
  matched_count: 5, null_match_count: 2, mismatch_count: 0, only_in_db_count: 0, only_in_tally_count: 0,
  detail_matched_count: 7, detail_mismatch_count: 0, detail_only_in_db_count: 0, detail_only_in_tally_count: 0,
};

test('GET /api/validation-runs: invalid reportType → 400', async () => {
  await withServer({ pool: sequencedPool([]).pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs?reportType=NOT_REAL`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/validation-runs: invalid status → 400', async () => {
  await withServer({ pool: sequencedPool([]).pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs?status=NOT_REAL`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/validation-runs: no filters → returns runs joined with snapshot context', async () => {
  const { pool, queries } = sequencedPool([[COUNT_ROW], [RUN_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.runs.length, 1);
    assert.equal(body.runs[0].id, 900);
    assert.equal(body.runs[0].snapshotId, 57);
    assert.equal(body.runs[0].companyName, 'Venkateshwara Traders');
    assert.equal(body.runs[0].status, 'PASS');
    assert.equal(body.runs[0].matchedCount, 5);
    assert.equal(queries.length, 2); // one count query, one list query
  });
});

test('GET /api/validation-runs: empty history → empty array, not an error', async () => {
  const { pool } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 0);
    assert.deepEqual(body.runs, []);
  });
});

test('GET /api/validation-runs: companyName/status filters are passed through as query parameters', async () => {
  const { pool, queries } = sequencedPool([[COUNT_ROW], [RUN_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs?companyName=Venkateshwara+Traders&status=PASS&limit=5&offset=0`);
    assert.equal(res.status, 200);
    assert.deepEqual(queries[0].values, ['Venkateshwara Traders', 'PASS']);
    assert.deepEqual(queries[1].values, ['Venkateshwara Traders', 'PASS', 5, 0]);
  });
});

test('GET /api/validation-runs: a DB failure → 500, not a fabricated empty list', async () => {
  const pool = { query: async () => { throw new Error('connection lost'); } } as unknown as Pool;
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs`);
    assert.equal(res.status, 500);
  });
});

// ── GET /api/validation-runs/:id ─────────────────────────────────────────────
// Reads one run's own stored detail_json verbatim — never re-runs validation,
// never calls Tally. A single query (no count query, unlike the list route).

const RUN_DETAIL_ROW = {
  ...RUN_ROW,
  period_status: 'SUSPECT',
  period_note: 'legacy warning',
  detail_json: [
    { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00' },
  ],
};

test('GET /api/validation-runs/:id: non-numeric id → 400', async () => {
  await withServer({ pool: sequencedPool([]).pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs/not-a-number`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/validation-runs/:id: unknown run id → 404', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs/999999`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/validation-runs/:id: returns the stored run verbatim, exactly one query (no re-validation)', async () => {
  const { pool, queries } = sequencedPool([[RUN_DETAIL_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs/900`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.id, 900);
    assert.equal(body.snapshotId, 57);
    assert.equal(body.companyName, 'Venkateshwara Traders');
    assert.equal(body.status, 'PASS');
    assert.equal('periodStatus' in body, false);
    assert.equal('periodNote' in body, false);
    assert.equal(body.details.length, 1);
    assert.equal(body.details[0].lineLabel, 'Sales Accounts');
    // Exactly one SELECT ran — no write, no second query that could imply a
    // fresh Tally fetch or comparison happened.
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0].values, [900]);
  });
});

test('GET /api/validation-runs/:id: a DB failure → 500', async () => {
  const pool = { query: async () => { throw new Error('connection lost'); } } as unknown as Pool;
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/validation-runs/900`);
    assert.equal(res.status, 500);
  });
});
