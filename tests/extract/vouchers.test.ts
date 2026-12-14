/**
 * Tests for voucher extraction (src/extract/vouchers.ts, voucher_store.ts).
 *
 * Real Dec 2020 responses are used as fixtures; the pool is a routing mock and
 * Tally is a canned fetch that answers by request type. No live calls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { extractVouchers } from '../../src/extract/vouchers';
import { fromExplicitDates } from '../../src/extract/periods';
import { buildVoucherCollectionRequest, buildVoucherTypesRequest } from '../../src/tally/requests';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const VOUCHERS = fx('vouchers_dec2020_full.xml');
const TYPES    = fx('voucher_types.xml');
const COMPANY  = 'Any Company';
const DEC      = fromExplicitDates('2020-12-01', '2020-12-31');

interface Rec { text: string; values?: unknown[] }

/** Answers each Tally request by its collection name. */
function tally(opts: { vouchers?: string; types?: string; sent?: string[] } = {}): typeof fetch {
  return async (_u, init) => {
    const body = String(init?.body);
    opts.sent?.push(body);
    if (body.includes('<TYPE>VoucherType</TYPE>')) return new Response(opts.types ?? TYPES, { status: 200 });
    return new Response(opts.vouchers ?? VOUCHERS, { status: 200 });
  };
}

function routingPool(failOn?: string) {
  const queries: Rec[] = [];
  let voucherId = 100;
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (failOn && text.includes(failOn)) throw new Error('simulated database failure');
    let rows: Record<string, unknown>[] = [];
    if (text.includes('INSERT INTO companies')) rows = [{ id: 1 }];
    else if (text.includes('INSERT INTO voucher_extractions')) rows = [{ id: 7 }];
    // Bulk insert (one call, parallel arrays for every voucher) — mimics RETURNING id, guid.
    else if (text.includes('INSERT INTO vouchers')) {
      const guids = values![1] as string[];
      rows = guids.map((guid) => ({ id: ++voucherId, guid }));
    }
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

/** Unzips the single bulk `INSERT INTO vouchers` call's parallel-array values back into one
 *  plain object per voucher, in column order, so tests can assert by name instead of index. */
function voucherRows(queries: Rec[]): Record<string, unknown>[] {
  const values = queries.find((q) => q.text.includes('INSERT INTO vouchers'))?.values as unknown[] | undefined;
  if (!values) return [];
  const [, guid, masterId, voucherDate, voucherType, parentType, voucherNumber, narration,
    isCancelled, isOptional, affectsAccounts, inRequestedRange, entriesBalance] = values as [
    number, string[], unknown[], string[], string[], unknown[], unknown[], unknown[],
    boolean[], boolean[], unknown[], boolean[], boolean[],
  ];
  return guid.map((g, i) => ({
    guid: g, masterId: masterId[i], voucherDate: voucherDate[i], voucherType: voucherType[i],
    parentType: parentType[i], voucherNumber: voucherNumber[i], narration: narration[i],
    isCancelled: isCancelled[i], isOptional: isOptional[i], affectsAccounts: affectsAccounts[i],
    inRequestedRange: inRequestedRange[i], entriesBalance: entriesBalance[i],
  }));
}

/** Same unzipping for the single bulk `INSERT INTO voucher_ledger_entries` call. */
function entryRows(queries: Rec[]): Record<string, unknown>[] {
  const values = queries.find((q) => q.text.includes('INSERT INTO voucher_ledger_entries'))?.values as unknown[] | undefined;
  if (!values) return [];
  const [voucherId, entryOrder, ledgerName, rawLedgerName, rawAmount, amount, isDeemedPositive] = values as [
    number[], number[], string[], string[], unknown[], unknown[], unknown[],
  ];
  return voucherId.map((v, i) => ({
    voucherId: v, entryOrder: entryOrder[i], ledgerName: ledgerName[i], rawLedgerName: rawLedgerName[i],
    rawAmount: rawAmount[i], amount: amount[i], isDeemedPositive: isDeemedPositive[i],
  }));
}

/** Same unzipping for the single bulk `INSERT INTO voucher_inventory_entries` call. */
function inventoryRows(queries: Rec[]): Record<string, unknown>[] {
  const values = queries.find((q) => q.text.includes('INSERT INTO voucher_inventory_entries'))?.values as unknown[] | undefined;
  if (!values) return [];
  const [voucherId, entryOrder, stockItemName, rawStockItemName, rate, rawAmount, amount,
    actualQty, billedQty, discountPercent, isDeemedPositive] = values as [
    number[], number[], string[], string[], unknown[], unknown[], unknown[], unknown[], unknown[], unknown[], unknown[],
  ];
  return voucherId.map((v, i) => ({
    voucherId: v, entryOrder: entryOrder[i], stockItemName: stockItemName[i], rawStockItemName: rawStockItemName[i],
    rate: rate[i], rawAmount: rawAmount[i], amount: amount[i], actualQty: actualQty[i], billedQty: billedQty[i],
    discountPercent: discountPercent[i], isDeemedPositive: isDeemedPositive[i],
  }));
}

// ── Requests ─────────────────────────────────────────────────────────────────

test('voucher request: asks for the direct ledger entries plus display-only inventory fields, and types date parameters', () => {
  const x = buildVoucherCollectionRequest('20201201', '20201231');
  assert.ok(x.includes('<SVFROMDATE type="Date">20201201</SVFROMDATE>'));
  assert.ok(x.includes('<SVTODATE type="Date">20201231</SVTODATE>'));
  assert.ok(x.includes('AllLedgerEntries.LedgerName'));
  assert.ok(x.includes('AllLedgerEntries.Amount'));
  // The overlapping lists would double count the same money.
  assert.ok(!/(^|[^l])LedgerEntries\./.test(x.replace(/AllLedgerEntries/g, '')));
  // Inventory fields are fetched for display only — stored in their own table, never summed
  // into entriesBalance or any other reconciliation check (see migration 012's comment).
  assert.ok(x.includes('AllInventoryEntries.StockItemName'));
  assert.ok(x.includes('AllInventoryEntries.Rate'));
  assert.ok(x.includes('AllInventoryEntries.Amount'));
  assert.ok(x.includes('AllInventoryEntries.ActualQty'));
  assert.ok(x.includes('AllInventoryEntries.BilledQty'));
});

test('voucher-type request: name and parent, no dates', () => {
  const x = buildVoucherTypesRequest();
  assert.ok(x.includes('<FETCH>Name, Parent</FETCH>'));
  assert.ok(!x.includes('SVFROMDATE'));
});

// ── Success ──────────────────────────────────────────────────────────────────

test('extractVouchers: stores every returned voucher, classified, with its direct entries only', async () => {
  const sent: string[] = [];
  const { pool, queries } = routingPool();
  const r = await extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally({ sent }) } });

  assert.equal(r.status, 'OK');
  assert.equal(r.total, 42);
  assert.equal(r.posting, 21);
  assert.equal(r.nonPosting, 21);
  assert.equal(r.unknownType, 0);
  assert.equal(r.unbalanced, 0);
  assert.equal(r.entryCount, 108);
  assert.equal(voucherRows(queries).length, 42);
  assert.equal(entryRows(queries).length, 108);
  assert.equal(r.periodCheck, 'ALL_WITHIN_REQUESTED');
  assert.deepEqual([r.observedFrom, r.observedTo].map((d) => d!.slice(0, 7)), ['2020-12', '2020-12']);
  assert.equal(queries.filter((q) => q.text === 'COMMIT').length, 1);
});

test('extractVouchers: the stored requests are exactly what was sent to Tally', async () => {
  const sent: string[] = [];
  const { pool, queries } = routingPool();
  await extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally({ sent }) } });
  const ins = queries.find((q) => q.text.includes('INSERT INTO voucher_extractions'))!.values as unknown[];
  // [company_id, from_date, to_date, raw_request, voucher_types_request]
  assert.deepEqual([ins[1], ins[2]], ['2020-12-01', '2020-12-31']);
  assert.deepEqual(sent, [ins[3], ins[4]]);
});

test('extractVouchers: order of writes — PENDING first, vouchers before the UPDATE, one COMMIT', async () => {
  const { pool, queries } = routingPool();
  await extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally() } });
  const t = queries.map((q) => q.text);
  const pending = t.findIndex((x) => x.includes('INSERT INTO voucher_extractions'));
  const begin = t.indexOf('BEGIN');
  const lastEntry = t.map((x, i) => (x.includes('INSERT INTO voucher_ledger_entries') ? i : -1)).filter((i) => i >= 0).pop()!;
  const update = t.findIndex((x) => x.includes('UPDATE voucher_extractions') && x.includes('period_check'));
  assert.ok(pending < begin && begin < lastEntry && lastEntry < update);
});

test('extractVouchers: voucher and entry rows carry the right values', async () => {
  const { pool, queries } = routingPool();
  await extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally() } });
  const rows = voucherRows(queries);
  const order = rows.find((v) => v.voucherType === 'Sales Order')!;
  assert.deepEqual(
    [order.parentType, order.affectsAccounts, order.inRequestedRange, order.entriesBalance],
    ['Sales Order', false, true, true],
  );
  const sales = rows.find((v) => v.voucherType === 'Sales')!;
  assert.deepEqual([sales.parentType, sales.affectsAccounts], ['Sales', true]);
  const journal = rows.find((v) => v.voucherType === 'Journal')!;
  assert.equal(journal.narration, 'Recurrent Rent expenses');
  const entry = entryRows(queries)[0];
  assert.deepEqual(
    [entry.entryOrder, entry.ledgerName, entry.rawLedgerName, entry.rawAmount, entry.amount, entry.isDeemedPositive],
    [1, 'Sunday to Monday', 'Sunday to Monday\r\n', '-7800.00', '-7800.00', true],
  );
});

test('extractVouchers: stock item allocations are stored in their own table, never counted in entryCount/unbalanced', async () => {
  const invXml = fx('vouchers_inventory_sample.xml');
  const { pool, queries } = routingPool();
  const r = await extractVouchers({
    companyName: COMPANY, period: fromExplicitDates('2021-02-01', '2021-02-01'), pool,
    fetchOptions: { fetchFn: tally({ vouchers: invXml }) },
  });

  assert.equal(r.status, 'OK');
  assert.equal(r.total, 2); // Sales #100 (2 stock items) + Receipt #57 (none)
  assert.equal(r.entryCount, 5); // ledger entries only: 3 (Sales: Alfa Provisions/GST Sales/IGST) + 2 (Receipt)
  assert.equal(r.unbalanced, 0);

  const invRows = inventoryRows(queries);
  assert.equal(invRows.length, 2); // only the Sales voucher's two stock items; Receipt contributes none
  assert.deepEqual(
    [invRows[0].stockItemName, invRows[0].rate, invRows[0].amount, invRows[0].actualQty, invRows[0].billedQty, invRows[0].discountPercent],
    ['Garcia Vega Cigars', '2400.00/Pcs', '48000.00', '20 Pcs', '20 Pcs', '0'],
  );
  assert.deepEqual(
    [invRows[1].stockItemName, invRows[1].rate, invRows[1].amount, invRows[1].discountPercent],
    ['Dutch Masters Cigars', '3500.00/Pcs', '70000.00', '2'],
  );
});

// ── The period seen in the voucher dates ─────────────────────────────────────

test('extractVouchers: a request narrower than what Tally returned → WIDER_THAN_REQUESTED, all stored and flagged', async () => {
  const { pool, queries } = routingPool();
  const r = await extractVouchers({
    companyName: COMPANY, period: fromExplicitDates('2020-12-01', '2020-12-15'), pool,
    fetchOptions: { fetchFn: tally() },   // the canned answer is all of December
  });
  assert.equal(r.periodCheck, 'WIDER_THAN_REQUESTED');
  assert.equal(r.total, 42);                         // nothing is discarded
  assert.ok(r.inRange > 0 && r.inRange < 42 && r.outside === 42 - r.inRange);
  const flags = voucherRows(queries).map((v) => v.inRequestedRange);
  assert.equal(flags.filter((f) => f === true).length, r.inRange);
  assert.equal(flags.filter((f) => f === false).length, r.outside);
  assert.match(r.periodNote, /dated outside the requested range/);
});

// ── No data and errors ───────────────────────────────────────────────────────

test('extractVouchers: no vouchers → NO_DATA (stored, not OK)', async () => {
  const empty = '<ENVELOPE><BODY><DATA><COLLECTION ISCMPDEPTYPE="Yes"></COLLECTION></DATA></BODY></ENVELOPE>';
  const { pool, queries } = routingPool();
  const r = await extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally({ vouchers: empty }) } });
  assert.equal(r.status, 'NO_DATA');
  assert.equal(r.periodCheck, 'EMPTY');
  const upd = queries.find((q) => q.text.includes('UPDATE voucher_extractions') && q.text.includes('period_check'))!.values as unknown[];
  assert.equal(upd[1], 'NO_DATA');
});

const errorUpdate = (q: Rec[]): unknown[] =>
  q.find((x) => x.text.includes("status                 = 'ERROR'"))!.values as unknown[];

test('extractVouchers: malformed voucher data → ERROR, raw response kept, nothing stored as OK', async () => {
  const bad = VOUCHERS.replace('>-7800.00</AMOUNT>', '>-78x00.00</AMOUNT>');
  assert.notEqual(bad, VOUCHERS); // the corruption really happened
  const { pool, queries } = routingPool();
  await assert.rejects(
    () => extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally({ vouchers: bad }) } }),
    { name: 'TallyParseError' },
  );
  const e = errorUpdate(queries);
  assert.match(e[1] as string, /invalid numeric amount/);
  assert.equal(e[2], bad);
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO vouchers')), false);
  assert.equal(queries.some((q) => q.text.includes('period_check')), false);
});

test('extractVouchers: HTTP failure and Tally error envelope → ERROR', async () => {
  for (const fetchFn of [
    (async () => new Response('boom', { status: 500, statusText: 'Server Error' })) as typeof fetch,
    (async () => new Response(fx('error_unknown_request.xml'), { status: 200 })) as typeof fetch,
  ]) {
    const { pool, queries } = routingPool();
    await assert.rejects(() => extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn } }));
    assert.ok(queries.some((q) => q.text.includes("status                 = 'ERROR'")));
  }
});

test('extractVouchers: a duplicate voucher GUID in the response → ERROR (would double count)', async () => {
  const [first] = VOUCHERS.match(/<VOUCHER REMOTEID[\s\S]*?<\/VOUCHER>/)!;
  const dup = VOUCHERS.replace('</COLLECTION>', `${first}</COLLECTION>`);
  const { pool, queries } = routingPool();
  await assert.rejects(
    () => extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally({ vouchers: dup }) } }),
    /appears twice/,
  );
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO vouchers')), false);
});

test('extractVouchers: the voucher-type master failing keeps the voucher response for debugging', async () => {
  const fetchFn: typeof fetch = async (_u, init) => {
    const body = String(init?.body);
    if (body.includes('<TYPE>VoucherType</TYPE>')) throw new Error('ECONNRESET');
    return new Response(VOUCHERS, { status: 200 });
  };
  const { pool, queries } = routingPool();
  await assert.rejects(() => extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn } }), { name: 'TallyConnectionError' });
  const e = errorUpdate(queries);
  assert.equal(e[2], VOUCHERS);   // raw voucher response
  assert.equal(e[3], null);       // no types response
});

test('extractVouchers: a failing insert rolls the whole extraction back and ends as ERROR, never OK', async () => {
  const { pool, queries } = routingPool('INSERT INTO voucher_ledger_entries');
  await assert.rejects(
    () => extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally() } }),
    /simulated database failure/,
  );
  const t = queries.map((q) => q.text);
  assert.ok(t.includes('ROLLBACK'));
  assert.ok(!t.includes('COMMIT'));
  assert.ok(!t.some((x) => x.includes('UPDATE voucher_extractions') && x.includes('period_check')));
  assert.ok(t.some((x) => x.includes("status                 = 'ERROR'")));
});

test('extractVouchers: an unknown voucher type gets affects_accounts NULL, not a guess', async () => {
  const types = '<ENVELOPE><BODY><DATA><COLLECTION><VOUCHERTYPE NAME="Sales"><PARENT>Sales</PARENT></VOUCHERTYPE></COLLECTION></DATA></BODY></ENVELOPE>';
  const { pool, queries } = routingPool();
  const r = await extractVouchers({ companyName: COMPANY, period: DEC, pool, fetchOptions: { fetchFn: tally({ types }) } });
  assert.equal(r.posting, 7);        // only the Sales vouchers are known
  assert.equal(r.nonPosting, 0);
  assert.equal(r.unknownType, 35);
  const nulls = voucherRows(queries).filter((v) => v.affectsAccounts === null);
  assert.equal(nulls.length, 35);
});

// ── Foreign-currency vouchers ────────────────────────────────────────────────

test('extractVouchers: foreign-currency entries are stored with the verbatim expression and the base amount', async () => {
  const fxml = readFileSync(join(__dirname, '../fixtures/vouchers_forex_jan2021.xml'), 'utf-8');
  const { pool, queries } = routingPool();
  const r = await extractVouchers({
    companyName: COMPANY, period: fromExplicitDates('2021-01-01', '2021-01-31'), pool,
    fetchOptions: { fetchFn: tally({ vouchers: fxml }) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.total, 4);
  assert.equal(r.unbalanced, 0);   // the base-currency amounts balance
  assert.equal(r.posting, 2);      // Sales and Receipt post; the order and the delivery note do not
  const e = entryRows(queries)[0];
  assert.ok((e.rawAmount as string).includes('@'));
  assert.equal(e.amount, '-16758.82');
});
