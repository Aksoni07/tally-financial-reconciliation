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

const SUMMARY_ROW = {
  id: 57, company_name: 'Venkateshwara Traders', report_type: 'PROFIT_AND_LOSS',
  from_date: '2021-01-01', to_date: '2021-01-31', period_label: '2021-01-01 to 2021-01-31',
  fetched_at: '2026-10-28 10:00:00', status: 'OK', period_status: 'UNVERIFIED',
};

// ── GET /api/snapshots ────────────────────────────────────────────────────────

test('GET /api/snapshots: returns summaries and total, newest first, no filters by default', async () => {
  const { pool, queries } = sequencedPool([[{ count: '1' }], [SUMMARY_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.snapshots[0].id, 57);
    assert.equal(body.snapshots[0].companyName, 'Venkateshwara Traders');
    assert.ok(!queries[1].text.includes('WHERE'));
  });
});

test('GET /api/snapshots: applies companyName/reportType/status query filters', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(
      `${baseUrl}/api/snapshots?companyName=Acme&reportType=BALANCE_SHEET&status=ERROR`,
    );
    assert.equal(res.status, 200);
    assert.deepEqual(queries[1].values?.slice(0, 3), ['Acme', 'BALANCE_SHEET', 'ERROR']);
  });
});

test('GET /api/snapshots: rejects an invalid reportType', async () => {
  await withServer({ pool: sequencedPool([]).pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots?reportType=CASH_FLOW`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/snapshots: rejects an invalid status', async () => {
  await withServer({ pool: sequencedPool([]).pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots?status=WEIRD`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/snapshots: clamps limit to [1,100] and defaults offset to 0', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    await fetch(`${baseUrl}/api/snapshots?limit=9999`);
    const values = queries[1].values as unknown[];
    assert.equal(values[values.length - 2], 100); // clamped limit
    assert.equal(values[values.length - 1], 0);    // default offset
  });
});

// ── GET /api/snapshots/companies ──────────────────────────────────────────────

test('GET /api/snapshots/companies: returns distinct company names, and is not shadowed by /:id', async () => {
  const { pool } = sequencedPool([[{ name: 'Venkateshwara Traders' }]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/companies`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.companies, ['Venkateshwara Traders']);
  });
});

// ── GET /api/snapshots/:id ─────────────────────────────────────────────────────

test('GET /api/snapshots/:id: returns metadata, lines, detail lines, and mismatches', async () => {
  const lineRow = {
    line_order: 1, line_label: 'Sales Accounts', is_group_total: true,
    amount_field: 'BSMAINAMT', raw_amount: '80114.00', amount: '80114.00',
  };
  const detailRow = {
    detail_order: 1, parent_line_order: 1, parent_label: 'Sales Accounts',
    line_label: 'Ledger A', raw_label: 'Ledger A', amount_field: 'PLSUBAMT',
    raw_amount: '63822.00', amount: '63822.00',
  };
  const { pool, queries } = sequencedPool([
    [{ ...SUMMARY_ROW, period_status: 'SUSPECT', period_note: 'legacy warning', error_message: null }],
    [lineRow],
    [detailRow],
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/57`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.id, 57);
    assert.equal(body.companyName, 'Venkateshwara Traders');
    assert.equal('periodStatus' in body, false);
    assert.equal('periodNote' in body, false);
    assert.equal(body.lines.length, 1);
    assert.equal(body.lines[0].lineLabel, 'Sales Accounts');
    assert.equal(body.detailLines.length, 1);
    assert.equal(body.detailMismatches.length, 1);
    assert.equal(body.detailMismatches[0].parentLabel, 'Sales Accounts');
    assert.equal(body.detailMismatches[0].difference, '-16292.00');
    assert.equal(queries[0].values?.[0], 57);
  });
});

test('GET /api/snapshots/:id: reports asOfDate only for a Balance Sheet', async () => {
  const bsSummary = { ...SUMMARY_ROW, report_type: 'BALANCE_SHEET', period_note: null, error_message: null };
  const { pool } = sequencedPool([[bsSummary], [], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/57`);
    const body = await res.json();
    assert.equal(body.asOfDate, '2021-01-31');
  });
});

test('GET /api/snapshots/:id: 404 for an id that does not exist', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/999999`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.match(body.error.message, /999999/);
  });
});

test('GET /api/snapshots/:id: 400 for a non-numeric id', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/abc`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/snapshots/:id: an ERROR snapshot with no lines reports empty arrays, not a crash', async () => {
  const errorSummary = { ...SUMMARY_ROW, status: 'ERROR', period_note: null, error_message: 'Tally unreachable' };
  const { pool } = sequencedPool([[errorSummary], [], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/57`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.status, 'ERROR');
    assert.equal(body.errorMessage, 'Tally unreachable');
    assert.deepEqual(body.lines, []);
    assert.deepEqual(body.detailMismatches, []);
  });
});
