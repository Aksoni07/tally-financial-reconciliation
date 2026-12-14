/**
 * Tests for the Phase 6 read functions in src/extract/voucher_store.ts:
 * listVoucherExtractions, getVoucherExtractionById, listVouchers, getVoucherById.
 *
 * Same mock-pool pattern as tests/extract/store.test.ts: a sequential queue
 * of row arrays, consumed in call order. No live PostgreSQL required.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import {
  listVoucherExtractions, getVoucherExtractionById, listVouchers, getVoucherById,
} from '../../src/extract/voucher_store';

type MockRow = Record<string, unknown>;

interface RecordedQuery { text: string; values?: unknown[] }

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

// ── listVoucherExtractions ────────────────────────────────────────────────────

const EXTRACTION_ROW = {
  id: 4, company_name: 'Venkateshwara Traders', from_date: '2020-04-01', to_date: '2021-03-31',
  fetched_at: '2026-10-27 11:02:29', status: 'OK', voucher_count: 736, period_check: 'ALL_WITHIN_REQUESTED',
};

test('listVoucherExtractions: returns summaries and total, no filter → no WHERE clause', async () => {
  const { pool, queries } = createMockPool([[{ count: '4' }], [EXTRACTION_ROW]]);
  const result = await listVoucherExtractions(pool);
  assert.equal(result.total, 4);
  assert.deepEqual(result.extractions[0], {
    id: 4, companyName: 'Venkateshwara Traders', fromDate: '2020-04-01', toDate: '2021-03-31',
    fetchedAt: '2026-10-27 11:02:29', status: 'OK', voucherCount: 736, periodCheck: 'ALL_WITHIN_REQUESTED',
  });
  assert.ok(!queries[1].text.includes('WHERE'));
});

test('listVoucherExtractions: filters by companyName as a parameterized condition', async () => {
  const { pool, queries } = createMockPool([[{ count: '0' }], []]);
  await listVoucherExtractions(pool, { companyName: 'Acme' }, 10, 5);
  assert.ok(queries[1].text.includes('c.tally_name = $1'));
  assert.deepEqual(queries[1].values, ['Acme', 10, 5]);
});

// ── getVoucherExtractionById ──────────────────────────────────────────────────

test('getVoucherExtractionById: returns metadata plus distinct voucher types', async () => {
  const { pool, queries } = createMockPool([
    [{ ...EXTRACTION_ROW, period_note: 'note', observed_from_date: '2020-04-01', observed_to_date: '2021-03-31', error_message: null }],
    [{ voucher_type: 'Payment' }, { voucher_type: 'Sales' }],
  ]);
  const result = await getVoucherExtractionById(pool, 4);
  assert.equal(result?.id, 4);
  assert.deepEqual(result?.voucherTypes, ['Payment', 'Sales']);
  assert.equal(result?.periodNote, 'note');
  assert.deepEqual(queries[0].values, [4]);
  assert.deepEqual(queries[1].values, [4]);
});

test('getVoucherExtractionById: returns null (not throw) for an unknown id', async () => {
  const { pool } = createMockPool([[]]);
  const result = await getVoucherExtractionById(pool, 999999);
  assert.equal(result, null);
});

// ── listVouchers ──────────────────────────────────────────────────────────────

const VOUCHER_ROW = {
  id: 55, voucher_date: '2020-12-15', voucher_type: 'Sales', voucher_number: 'INV-001',
  narration: 'Sold goods', is_cancelled: false, is_optional: false, affects_accounts: true,
  entries_balance: true, entry_count: '2', debit_total: '-1000.00', credit_total: '1000.00',
};

test('listVouchers: scoped to the extraction, ordered by date desc with id as tie-breaker', async () => {
  const { pool, queries } = createMockPool([[{ count: '1' }], [VOUCHER_ROW]]);
  const result = await listVouchers(pool, 4);
  assert.equal(result.total, 1);
  assert.deepEqual(result.vouchers[0], {
    id: 55, voucherDate: '2020-12-15', voucherType: 'Sales', voucherNumber: 'INV-001',
    narration: 'Sold goods', isCancelled: false, isOptional: false, affectsAccounts: true,
    entriesBalance: true, entryCount: 2, debitTotal: '-1000.00', creditTotal: '1000.00',
  });
  assert.ok(queries[1].text.includes('ORDER BY v.voucher_date DESC, v.id DESC'));
  assert.deepEqual(queries[0].values, [4]); // extraction_id always applied, even with no other filters
});

test('listVouchers: voucherType filter is a parameterized equality condition', async () => {
  const { pool, queries } = createMockPool([[{ count: '0' }], []]);
  await listVouchers(pool, 4, { voucherType: 'Payment' }, 20, 0);
  assert.ok(queries[1].text.includes('v.voucher_type = $2'));
  assert.deepEqual(queries[1].values, [4, 'Payment', 20, 0]);
});

test('listVouchers: search matches voucher number, narration, or a ledger entry name', async () => {
  const { pool, queries } = createMockPool([[{ count: '0' }], []]);
  await listVouchers(pool, 4, { search: "Robert's Supplies" }, 20, 0);
  const text = queries[1].text;
  assert.ok(text.includes('v.voucher_number ILIKE $2'));
  assert.ok(text.includes('v.narration ILIKE $2'));
  assert.ok(text.includes('e.ledger_name ILIKE $2'));
  assert.deepEqual(queries[1].values, [4, "%Robert's Supplies%", 20, 0]); // parameterized, not string-concatenated
});

test('listVouchers: a voucher with no ledger entries reports zero entries and null totals, not zero amounts', async () => {
  const { pool } = createMockPool([
    [{ count: '1' }],
    [{ ...VOUCHER_ROW, entry_count: null, debit_total: null, credit_total: null }],
  ]);
  const result = await listVouchers(pool, 4);
  assert.equal(result.vouchers[0].entryCount, 0);
  assert.equal(result.vouchers[0].debitTotal, null);
  assert.equal(result.vouchers[0].creditTotal, null);
});

test('listVouchers: empty result set is handled honestly', async () => {
  const { pool } = createMockPool([[{ count: '0' }], []]);
  const result = await listVouchers(pool, 4);
  assert.deepEqual(result, { vouchers: [], total: 0 });
});

// ── getVoucherById ────────────────────────────────────────────────────────────

const VOUCHER_DETAIL_ROW = {
  id: 55, extraction_id: 4, company_name: 'Venkateshwara Traders', voucher_date: '2020-12-15',
  voucher_type: 'Sales', parent_type: 'Sales', voucher_number: 'INV-001', narration: 'Sold goods',
  is_cancelled: false, is_optional: false, affects_accounts: true, in_requested_range: true, entries_balance: true,
};

const ENTRY_ROWS = [
  { entry_order: 1, ledger_name: 'Cash', raw_ledger_name: 'Cash', raw_amount: '1000.00', amount: '1000.00', is_deemed_positive: false },
  { entry_order: 2, ledger_name: 'Sales', raw_ledger_name: 'Sales', raw_amount: '-1000.00', amount: '-1000.00', is_deemed_positive: true },
];

test('getVoucherById: returns the voucher with its ledger entries, scoped to its extraction', async () => {
  const { pool, queries } = createMockPool([[VOUCHER_DETAIL_ROW], ENTRY_ROWS]);
  const result = await getVoucherById(pool, 4, 55);
  assert.equal(result?.id, 55);
  assert.equal(result?.companyName, 'Venkateshwara Traders');
  assert.equal(result?.entries.length, 2);
  assert.equal(result?.entries[0].amount, '1000.00');
  assert.equal(result?.entries[1].amount, '-1000.00'); // exact sign preserved, no arithmetic applied
  assert.deepEqual(queries[0].values, [55, 4]); // both voucher id AND extraction id enforced
});

test('getVoucherById: wrong extraction id for a real voucher → not found (company/extraction ownership enforced)', async () => {
  // The WHERE clause requires both v.id = $1 AND v.extraction_id = $2; a mock
  // simulating "no row matches that combination" is the correct behaviour here.
  const { pool, queries } = createMockPool([[]]);
  const result = await getVoucherById(pool, 999 /* wrong extraction */, 55);
  assert.equal(result, null);
  assert.deepEqual(queries[0].values, [55, 999]);
});

test('getVoucherById: unknown voucher id → null, not thrown', async () => {
  const { pool } = createMockPool([[]]);
  const result = await getVoucherById(pool, 4, 999999);
  assert.equal(result, null);
});

test('getVoucherById: a blank ledger-entry amount is null, never coerced to zero', async () => {
  const { pool } = createMockPool([
    [VOUCHER_DETAIL_ROW],
    [{ entry_order: 1, ledger_name: 'Suspense', raw_ledger_name: 'Suspense', raw_amount: null, amount: null, is_deemed_positive: null }],
  ]);
  const result = await getVoucherById(pool, 4, 55);
  assert.equal(result?.entries[0].amount, null);
  assert.equal(result?.entries[0].rawAmount, null);
});

test('getVoucherById: returns stock item allocations alongside the ledger entries', async () => {
  const { pool, queries } = createMockPool([
    [VOUCHER_DETAIL_ROW],
    ENTRY_ROWS,
    [
      { entry_order: 1, stock_item_name: 'Garcia Vega Cigars', raw_stock_item_name: 'Garcia Vega Cigars\r\n', rate: '2400.00/Pcs', raw_amount: '48000.00', amount: '48000.00', actual_qty: '20 Pcs', billed_qty: '20 Pcs', discount_percent: '2', is_deemed_positive: false },
    ],
  ]);
  const result = await getVoucherById(pool, 4, 55);
  assert.equal(result?.inventoryEntries.length, 1);
  assert.deepEqual(result?.inventoryEntries[0], {
    entryOrder: 1, stockItemName: 'Garcia Vega Cigars', rawStockItemName: 'Garcia Vega Cigars\r\n',
    rate: '2400.00/Pcs', rawAmount: '48000.00', amount: '48000.00',
    actualQty: '20 Pcs', billedQty: '20 Pcs', discountPercent: '2', isDeemedPositive: false,
  });
  assert.deepEqual(queries[2].values, [55]);
});

test('getVoucherById: a voucher with no stock items returns an empty inventoryEntries, not a missing field', async () => {
  const { pool } = createMockPool([[VOUCHER_DETAIL_ROW], ENTRY_ROWS]); // no 3rd response supplied
  const result = await getVoucherById(pool, 4, 55);
  assert.deepEqual(result?.inventoryEntries, []);
});

test('getVoucherById: returns every chart-extraction association for an entry', async () => {
  const { pool } = createMockPool([
    [VOUCHER_DETAIL_ROW],
    [{
      ...ENTRY_ROWS[0],
      chart_matches: [
        {
          chartExtractionId: 500, matchStatus: 'MATCHED', matchNote: 'matched to chart 500',
          chartLedgerId: 10, chartLedgerName: 'Owner Capital',
        },
        {
          chartExtractionId: 503, matchStatus: 'MATCHED', matchNote: 'matched to chart 503',
          chartLedgerId: 20, chartLedgerName: 'Owner Capital',
        },
      ],
    }],
  ]);
  const result = await getVoucherById(pool, 4, 55);
  assert.deepEqual(result?.entries[0].chartMatches, [
    {
      chartExtractionId: 500, matchStatus: 'MATCHED', matchNote: 'matched to chart 500',
      chartLedgerId: 10, chartLedgerName: 'Owner Capital',
    },
    {
      chartExtractionId: 503, matchStatus: 'MATCHED', matchNote: 'matched to chart 503',
      chartLedgerId: 20, chartLedgerName: 'Owner Capital',
    },
  ]);
});
