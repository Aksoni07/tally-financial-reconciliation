/**
 * Tests for POST/GET /api/stock-extractions and GET /api/snapshots/:id/stock — src/api/app.ts.
 * Mocked pool; no live Tally/PostgreSQL. Mirrors tests/api/chart_extractions.test.ts's structure
 * for the analogous chart-of-accounts routes, simplified since stock extraction has no
 * auto-chaining into anything else.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

const COMPANY = 'Venkateshwara Traders';
const COMPANY_LIST_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <COMPANY><NAME TYPE="String">${COMPANY}</NAME></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;
const OTHER_COMPANY_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <COMPANY><NAME TYPE="String">Someone Else</NAME></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;
const ONE_ITEM_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <STOCKITEM NAME="Test Item">
    <GUID>g-1</GUID><PARENT>Primary</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID>
    <BASEUNITS>Pcs</BASEUNITS>
    <OPENINGBALANCE>10 Pcs</OPENINGBALANCE><OPENINGVALUE>-100.00</OPENINGVALUE>
    <CLOSINGBALANCE>5 Pcs</CLOSINGBALANCE><CLOSINGVALUE>-50.00</CLOSINGVALUE>
  </STOCKITEM>
</COLLECTION></DATA></BODY></ENVELOPE>`;

function stockPool(): { pool: Pool; queries: { text: string; values?: unknown[] }[] } {
  const queries: { text: string; values?: unknown[] }[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    let rows: Record<string, unknown>[] = [];
    if (text.includes('INSERT INTO companies')) rows = [{ id: 1 }];
    else if (text.includes('INSERT INTO stock_extractions')) rows = [{ id: 42 }];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const clientQuery = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
  };
  return {
    pool: { query, connect: async () => ({ query: clientQuery, release: () => {} }) } as unknown as Pool,
    queries,
  };
}

const STOCK_EXTRACTION_ROW = {
  id: 42, company_name: COMPANY, balance_from_date: '2020-04-01', balance_to_date: '2020-10-02',
  status: 'OK', error_message: null, item_count: 1,
};
const STOCK_ITEM_ROW = {
  id: 1, guid: 'g-1', name: 'Test Item', parent_stock_group_name: 'Primary', base_units: 'Pcs',
  raw_opening_qty: '10 Pcs', opening_value: '-100.00', raw_closing_qty: '5 Pcs', closing_value: '-50.00',
};

function detailPool(options: { extraction?: Record<string, unknown> | null; items?: Record<string, unknown>[] } = {}): { pool: Pool } {
  const query = async (text: string) => {
    if (text.includes('FROM stock_extractions se') && text.includes('JOIN companies')) {
      return {
        rows: options.extraction === null ? [] : [options.extraction ?? STOCK_EXTRACTION_ROW],
        rowCount: 0, command: '', oid: 0, fields: [],
      };
    }
    if (text.includes('FROM stock_items')) {
      const rows = options.extraction === null ? [] : (options.items ?? [STOCK_ITEM_ROW]);
      return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
    }
    return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
  };
  return { pool: { query } as unknown as Pool };
}

const SNAPSHOT_ROW = {
  id: 57, report_type: 'PROFIT_AND_LOSS', status: 'OK', from_date: '2020-04-01', to_date: '2020-10-02',
  company_name: COMPANY, chart_link_status: 'LINKED', chart_extraction_id: 106,
  chart_extraction_status: 'OK', chart_balance_from_date: '2020-04-01', chart_balance_to_date: '2020-10-02',
};

function snapshotStockPool(options: {
  snapshot?: Record<string, unknown> | null;
  stockExtraction?: { id: number; item_count: number | null } | null;
  items?: Record<string, unknown>[];
} = {}): { pool: Pool } {
  const query = async (text: string) => {
    if (text.includes('FROM report_snapshots rs')) {
      return { rows: options.snapshot === null ? [] : [options.snapshot ?? SNAPSHOT_ROW], rowCount: 0, command: '', oid: 0, fields: [] };
    }
    if (text.includes('FROM report_lines rl')) {
      return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
    }
    if (text.includes('FROM stock_extractions se') && text.includes('JOIN companies c ON c.id = se.company_id') && text.includes('se.balance_from_date')) {
      const found = options.stockExtraction === undefined ? { id: 42, item_count: 1 } : options.stockExtraction;
      return { rows: found === null ? [] : [{ id: found.id, item_count: found.item_count }], rowCount: found ? 1 : 0, command: '', oid: 0, fields: [] };
    }
    if (text.includes('FROM stock_extractions se') && text.includes('JOIN companies') && text.includes('se.id = $1')) {
      return { rows: [STOCK_EXTRACTION_ROW], rowCount: 1, command: '', oid: 0, fields: [] };
    }
    if (text.includes('FROM stock_items')) {
      return { rows: options.items ?? [STOCK_ITEM_ROW], rowCount: 0, command: '', oid: 0, fields: [] };
    }
    return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] };
  };
  return { pool: { query } as unknown as Pool };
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

// ── POST /api/stock-extractions ───────────────────────────────────────────────

test('POST /api/stock-extractions: extracts and stores a new stock-item snapshot', async () => {
  const { pool, queries } = stockPool();
  let fetchCount = 0;
  const tallyFetchFn: typeof fetch = async (_url, init) => {
    const request = String(init?.body ?? '');
    if (fetchCount++ === 0) return new Response(COMPANY_LIST_XML, { status: 200 });
    if (request.includes('<TYPE>StockItem</TYPE>')) return new Response(ONE_ITEM_XML, { status: 200 });
    return new Response(COMPANY_LIST_XML, { status: 200 });
  };
  await withServer({ pool, tallyFetchFn }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/stock-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: COMPANY, fromDate: '2020-04-01', toDate: '2020-10-02' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.extractionId, 42);
    assert.equal(body.status, 'OK');
    assert.equal(body.itemCount, 1);
  });
  assert.ok(queries.some((q) => q.text.includes('INSERT INTO stock_extractions')));
  assert.ok(queries.some((q) => q.text.includes('INSERT INTO stock_items')));
});

test('POST /api/stock-extractions: rejects an invalid body before contacting Tally or the database', async () => {
  const { pool, queries } = stockPool();
  let fetchCount = 0;
  await withServer({
    pool,
    tallyFetchFn: async () => { fetchCount++; return new Response(COMPANY_LIST_XML, { status: 200 }); },
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/stock-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: COMPANY, fromDate: '2020-10-02', toDate: '2020-04-01' }),
    });
    assert.equal(res.status, 400);
  });
  assert.equal(fetchCount, 0);
  assert.equal(queries.length, 0);
});

test('POST /api/stock-extractions: refuses extraction when a different company is loaded', async () => {
  const { pool, queries } = stockPool();
  await withServer({
    pool,
    tallyFetchFn: async () => new Response(OTHER_COMPANY_XML, { status: 200 }),
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/stock-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: COMPANY, fromDate: '2020-04-01', toDate: '2020-10-02' }),
    });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error.message, /only company loaded/);
  });
  assert.equal(queries.length, 0);
});

// ── GET /api/stock-extractions/:id ────────────────────────────────────────────

test('GET /api/stock-extractions/:id: returns the extraction detail with its items', async () => {
  const { pool } = detailPool();
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/stock-extractions/42`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.id, 42);
    assert.equal(body.companyName, COMPANY);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].name, 'Test Item');
    assert.equal(body.items[0].openingValue, '-100.00');
    assert.equal(body.items[0].closingValue, '-50.00');
  });
});

test('GET /api/stock-extractions/:id: 404 for an extraction that does not exist', async () => {
  const { pool } = detailPool({ extraction: null });
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/stock-extractions/999`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/stock-extractions/:id: 400 for a non-positive id', async () => {
  const { pool } = detailPool();
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/stock-extractions/0`);
    assert.equal(res.status, 400);
  });
});

// ── GET /api/snapshots/:id/stock ──────────────────────────────────────────────

test('GET /api/snapshots/:id/stock: an already-extracted window returns its items', async () => {
  const { pool } = snapshotStockPool();
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/57/stock`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.companyName, COMPANY);
    assert.equal(body.fromDate, '2020-04-01');
    assert.equal(body.toDate, '2020-10-02');
    assert.equal(body.stockExtractionId, 42);
    assert.ok(Array.isArray(body.items));
  });
});

test('GET /api/snapshots/:id/stock: no matching extraction yet returns a clear "not extracted" state', async () => {
  const { pool } = snapshotStockPool({ stockExtraction: null });
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/57/stock`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.stockExtractionId, null);
    assert.equal(body.items, null);
  });
});

test('GET /api/snapshots/:id/stock: 404 for a snapshot that does not exist', async () => {
  const { pool } = snapshotStockPool({ snapshot: null });
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/snapshots/999/stock`);
    assert.equal(res.status, 404);
  });
});
