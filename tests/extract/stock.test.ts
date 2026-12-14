/**
 * Tests for stock-item extraction (src/extract/stock.ts, stock_store.ts). A real Stock Item
 * response is used as a fixture; the pool is a routing mock and Tally is a canned fetch. No live
 * calls. Mirrors tests/extract/chart.test.ts's structure for the analogous chart-of-accounts
 * extraction.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { extractStockItems } from '../../src/extract/stock';
import { buildStockItemCollectionRequest } from '../../src/tally/requests';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const STOCK_ITEMS = fx('stock_items_live.xml');
const COMPANY = 'Any Company';
const WINDOW = {
  fromDate: '2020-04-01', toDate: '2020-10-02',
  fromDateTally: '20200401', toDateTally: '20201002',
};

interface Rec { text: string; values?: unknown[] }

function tally(opts: { items?: string } = {}): typeof fetch {
  return async () => new Response(opts.items ?? STOCK_ITEMS, { status: 200 });
}

function routingPool(failOn?: string) {
  const queries: Rec[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (failOn && text.includes(failOn)) throw new Error('simulated database failure');
    let rows: Record<string, unknown>[] = [];
    if (text.includes('INSERT INTO companies')) rows = [{ id: 1 }];
    else if (text.includes('INSERT INTO stock_extractions')) rows = [{ id: 9 }];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

// ── Request ──────────────────────────────────────────────────────────────────

test('stock item request: carries the date window, asks for both opening and closing qty/value', () => {
  const x = buildStockItemCollectionRequest('20200401', '20201002');
  assert.ok(x.includes('<SVFROMDATE type="Date">20200401</SVFROMDATE>'));
  assert.ok(x.includes('<SVTODATE type="Date">20201002</SVTODATE>'));
  assert.ok(x.includes('<TYPE>StockItem</TYPE>'));
  assert.ok(x.includes('OpeningBalance, OpeningValue, ClosingBalance, ClosingValue'));
});

test('stock item request can be scoped to the requested company', () => {
  const x = buildStockItemCollectionRequest('20200401', '20201002', 'Ashish & Sons');
  assert.ok(x.includes('<SVCURRENTCOMPANY>Ashish &amp; Sons</SVCURRENTCOMPANY>'));
});

// ── Success ──────────────────────────────────────────────────────────────────

test('successful extraction: 158 real stock items, bulk-inserted in one call', async () => {
  const { pool, queries } = routingPool();
  const r = await extractStockItems({
    companyName: COMPANY,
    balanceWindow: WINDOW,
    pool,
    fetchOptions: { fetchFn: tally() },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.itemCount, 158);

  const pendingInsert = queries.find((q) => q.text.includes('INSERT INTO stock_extractions'));
  assert.ok(pendingInsert);
  assert.deepEqual(pendingInsert!.values, [1, '2020-04-01', '2020-10-02', buildStockItemCollectionRequest('20200401', '20201002', COMPANY)]);

  // One bulk INSERT for every item, not one per item.
  const itemInserts = queries.filter((q) => q.text.includes('INSERT INTO stock_items'));
  assert.equal(itemInserts.length, 1);
  const guids = itemInserts[0].values![1] as string[];
  assert.equal(guids.length, 158);
  assert.equal(new Set(guids).size, 158);

  // [extraction_id, stock_item_response, item_count] — status itself is a literal 'OK' in the
  // SQL, not a parameter (the ERROR case goes through failStockExtraction instead).
  const finalUpdate = queries.find((q) => q.text.includes('UPDATE stock_extractions'));
  assert.ok(finalUpdate);
  assert.equal(finalUpdate!.values![1], STOCK_ITEMS);
  assert.equal(finalUpdate!.values![2], 158);
});

test('a real item\'s opening/closing qty (raw text) and value (parsed decimal) round-trip through the bulk insert', async () => {
  const { pool, queries } = routingPool();
  await extractStockItems({
    companyName: COMPANY, balanceWindow: WINDOW, pool, fetchOptions: { fetchFn: tally() },
  });
  const values = queries.find((q) => q.text.includes('INSERT INTO stock_items'))!.values as unknown[];
  // [extraction_id, guid[], master_id[], alter_id[], name[], raw_name[], parent_stock_group_name[],
  //  base_units[], raw_opening_qty[], raw_opening_value[], opening_value[],
  //  raw_closing_qty[], raw_closing_value[], closing_value[]]
  const names = values[4] as string[];
  const idx = names.indexOf('50-50 Biscuits');
  assert.ok(idx >= 0);
  assert.equal((values[8] as string[])[idx], '500 Pcs');   // raw_opening_qty
  assert.equal((values[10] as string[])[idx], '-8500.00'); // opening_value
  assert.equal((values[11] as string[])[idx], '1205 Pcs'); // raw_closing_qty
  assert.equal((values[13] as string[])[idx], '-12276.29'); // closing_value
});

test('zero stock items (empty collection) finalizes OK with no stock_items insert', async () => {
  const empty = '<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>';
  const { pool, queries } = routingPool();
  const r = await extractStockItems({
    companyName: COMPANY, balanceWindow: WINDOW, pool, fetchOptions: { fetchFn: tally({ items: empty }) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.itemCount, 0);
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO stock_items')), false);
});

// ── Failure ──────────────────────────────────────────────────────────────────

test('Tally connection failure marks the extraction ERROR and rethrows', async () => {
  const { pool, queries } = routingPool();
  const failFetch: typeof fetch = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(
    extractStockItems({ companyName: COMPANY, balanceWindow: WINDOW, pool, fetchOptions: { fetchFn: failFetch } }),
  );
  const errorUpdate = queries.find((q) => q.text.includes("status              = 'ERROR'"));
  assert.ok(errorUpdate);
});

test('a database failure during finalize leaves the extraction PENDING (caller must failStockExtraction)', async () => {
  const { pool } = routingPool('INSERT INTO stock_items');
  await assert.rejects(
    extractStockItems({ companyName: COMPANY, balanceWindow: WINDOW, pool, fetchOptions: { fetchFn: tally() } }),
  );
});
