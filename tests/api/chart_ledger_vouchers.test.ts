/**
 * Tests for GET /api/chart-ledgers/:id/vouchers (Phase C1c) — src/api/app.ts.
 * Mocked pool; no live Tally/PostgreSQL.
 */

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

const LEDGER_ROW = { guid: 'guid-bank', name: 'Bank Charges', extraction_id: 42, company_id: 2, company_name: 'Venkateshwara Traders' };

const VOUCHER_ROW = {
  voucher_id: 55, voucher_extraction_id: 4, voucher_date: '2020-12-15', voucher_type: 'Journal',
  voucher_number: 'JV-1', narration: 'Bank charges', is_cancelled: false, is_optional: false,
  affects_accounts: true, entries_balance: true,
  entry_id: 101, entry_order: 1, ledger_name: 'Bank Charges', raw_ledger_name: 'Bank Charges',
  raw_amount: '-6000.00', amount: '-6000.00', is_deemed_positive: true,
  match_note: 'matched against chart extraction 42 (ledger names as of 2021-03-31). A single chart snapshot does not prove ledger names remained unchanged throughout the financial year this voucher belongs to; this match reflects only the chosen extraction.',
};

test('GET /api/chart-ledgers/:id/vouchers: returns matched vouchers, newest first', async () => {
  const { pool } = sequencedPool([[LEDGER_ROW], [{ count: '1' }], [VOUCHER_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/vouchers`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.chartLedgerId, 10);
    assert.equal(body.chartLedgerName, 'Bank Charges');
    assert.equal(body.chartExtractionId, 42);
    assert.equal(body.companyId, 2);
    assert.equal(body.total, 1);
    assert.equal(body.vouchers[0].voucherId, 55);
    assert.equal(body.vouchers[0].entry.amount, '-6000.00');
    assert.match(body.vouchers[0].entry.matchNote, /chart extraction 42/);
  });
});

test('GET /api/chart-ledgers/:id/vouchers: 404 for an unknown chart ledger id', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/999999/vouchers`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/chart-ledgers/:id/vouchers: 400 for a non-integer id', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/not-a-number/vouchers`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/chart-ledgers/:id/vouchers: an empty result is a 200 with total 0, not a 404', async () => {
  const { pool } = sequencedPool([[LEDGER_ROW], [{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/vouchers`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 0);
    assert.deepEqual(body.vouchers, []);
  });
});

test('GET /api/chart-ledgers/:id/vouchers: limit/offset are clamped and passed through', async () => {
  const { pool, queries } = sequencedPool([[LEDGER_ROW], [{ count: '1' }], [VOUCHER_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/vouchers?limit=5&offset=15`);
    assert.equal(res.status, 200);
    const mainQuery = queries[2];
    assert.deepEqual(mainQuery.values?.slice(2), [5, 15]);
  });
});

test('GET /api/chart-ledgers/:id/vouchers: an out-of-range limit is clamped, never passed through raw', async () => {
  const { pool, queries } = sequencedPool([[LEDGER_ROW], [{ count: '1' }], [VOUCHER_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/vouchers?limit=99999`);
    assert.equal(res.status, 200);
    const mainQuery = queries[2];
    assert.equal(mainQuery.values?.[2], 100); // clampInt's own max
  });
});

test('GET /api/chart-ledgers/:id/vouchers?month=...: passes the month through to the store function', async () => {
  const { pool, queries } = sequencedPool([[LEDGER_ROW], [{ count: '1' }], [VOUCHER_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/vouchers?month=2020-12-01`);
    assert.equal(res.status, 200);
    const mainQuery = queries[2];
    assert.ok(mainQuery.text.includes("date_trunc('month', v.voucher_date)"));
    assert.ok(mainQuery.values?.includes('2020-12-01'));
  });
});

test('GET /api/chart-ledgers/:id/vouchers?month=...: 400 for a malformed month, never silently ignored', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/vouchers?month=2020-12`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/chart-ledgers/:id/voucher-months: returns the same ledger grouped by calendar month', async () => {
  const MONTH_ROW = { month: '2020-12-01', voucher_count: '5', debit_total: '255.00', credit_total: '77964.40' };
  const { pool } = sequencedPool([[LEDGER_ROW], [MONTH_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/10/voucher-months`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.chartLedgerId, 10);
    assert.equal(body.chartLedgerName, 'Bank Charges');
    assert.deepEqual(body.months, [
      { month: '2020-12-01', voucherCount: 5, debitTotal: '255.00', creditTotal: '77964.40' },
    ]);
  });
});

test('GET /api/chart-ledgers/:id/voucher-months: 404 for an unknown chart ledger id', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/999999/voucher-months`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/chart-ledgers/:id/voucher-months: 400 for a non-integer id', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-ledgers/not-a-number/voucher-months`);
    assert.equal(res.status, 400);
  });
});
