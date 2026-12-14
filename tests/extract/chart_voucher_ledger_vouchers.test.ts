/**
 * Tests for getLedgerVouchers (src/extract/chart_store.ts) — Phase C1c's
 * ledger → voucher navigation read path. Mocked pool; no live Tally/
 * PostgreSQL (see tests/db/chart_triggers.test.ts for the live-DB section).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { getLedgerVouchers, getLedgerVoucherMonths } from '../../src/extract/chart_store';

type Row = Record<string, unknown>;

interface MockOpts {
  ledgerExists?: boolean;
  extractionId?: number;
  companyId?: number;
  companyName?: string;
  guid?: string;
  name?: string;
  count?: string;
  rows?: Row[];
  monthRows?: Row[];
  balanceFromDate?: string | null;
  balanceToDate?: string | null;
  openingBalance?: string | null;
  closingBalanceStored?: string | null;
  fyAnchorDate?: string | null;
  fyOpeningBalance?: string | null;
  fyClosingBalance?: string | null;
  /** The gap-rollforward query's result (chart_fy_correction's seed, already added in SQL). */
  gapSeed?: string;
  /** Whether a voucher extraction is found to cover the gap back to the FY anchor (findCoveringVoucherExtraction). */
  gapCovered?: boolean;
}

function mockPool(opts: MockOpts = {}) {
  const queries: { text: string; values?: unknown[] }[] = [];
  const rows = (r: Row[]) => ({ rows: r, rowCount: r.length, command: '', oid: 0, fields: [] });
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (text.includes('FROM chart_ledgers cl') && text.includes('JOIN chart_extractions')) {
      if (opts.ledgerExists === false) return rows([]);
      return rows([{
        guid: opts.guid ?? 'guid-1', name: opts.name ?? 'Bank Charges',
        extraction_id: opts.extractionId ?? 42, company_id: opts.companyId ?? 2,
        company_name: opts.companyName ?? 'Venkateshwara Traders',
        balance_from_date: opts.balanceFromDate === undefined ? '2020-04-01' : opts.balanceFromDate,
        balance_to_date: opts.balanceToDate === undefined ? '2021-03-31' : opts.balanceToDate,
        opening_balance: opts.openingBalance === undefined ? null : opts.openingBalance,
        closing_balance: opts.closingBalanceStored === undefined ? null : opts.closingBalanceStored,
        fy_anchor_date: opts.fyAnchorDate === undefined ? null : opts.fyAnchorDate,
        fy_opening_balance: opts.fyOpeningBalance === undefined ? null : opts.fyOpeningBalance,
        fy_closing_balance: opts.fyClosingBalance === undefined ? null : opts.fyClosingBalance,
      }]);
    }
    if (text.includes('SELECT COUNT(*)')) {
      return rows([{ count: opts.count ?? String((opts.rows ?? []).length) }]);
    }
    if (text.includes('FROM voucher_extractions vx') && text.includes('JOIN companies c')) {
      return rows(opts.gapCovered ? [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }] : []);
    }
    if (text.includes('COALESCE(SUM(e.amount), 0))::text AS s')) {
      return rows([{ s: opts.gapSeed ?? '0.00' }]);
    }
    if (text.includes("GROUP BY date_trunc('month'")) {
      return rows(opts.monthRows ?? []);
    }
    if (text.includes('LIMIT $3 OFFSET $4')) {
      return rows(opts.rows ?? []);
    }
    if (text.includes('FROM voucher_ledger_entries e') && text.includes('JOIN voucher_entry_chart_matches m')) {
      return rows(opts.rows ?? []);
    }
    return rows([]);
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

const SAMPLE_ROW: Row = {
  voucher_id: 55, voucher_extraction_id: 4, voucher_date: '2020-12-15', voucher_type: 'Journal',
  voucher_number: 'JV-1', narration: 'Bank charges', is_cancelled: false, is_optional: false,
  affects_accounts: true, entries_balance: true,
  entry_id: 101, entry_order: 1, ledger_name: 'Bank Charges', raw_ledger_name: 'Bank Charges',
  raw_amount: '-6000.00', amount: '-6000.00', is_deemed_positive: true,
  match_note: 'matched against chart extraction 42 (ledger names as of 2021-03-31). A single chart snapshot does not prove ledger names remained unchanged throughout the financial year this voucher belongs to; this match reflects only the chosen extraction.',
  contra_ledger_names: ['Cash'],
};

test('balanceFromDate/balanceToDate: a scoped call (report drilldown) reports the scope\'s own window, not the chart\'s raw window', async () => {
  const { pool } = mockPool({ extractionId: 42, balanceFromDate: '2020-04-01', balanceToDate: '2021-03-31' });
  const result = await getLedgerVouchers(pool, 10, 20, 0, { chartExtractionId: 42, fromDate: '2021-03-01', toDate: '2021-03-31' });
  assert.equal(result.balanceFromDate, '2021-03-01');
  assert.equal(result.balanceToDate, '2021-03-31');
});

test('balanceFromDate/balanceToDate: a Group-only chart extraction (no recorded window) reports null, not a guess', async () => {
  const { pool } = mockPool({ extractionId: 42, balanceFromDate: null, balanceToDate: null });
  const result = await getLedgerVouchers(pool, 10);
  assert.equal(result.balanceFromDate, null);
  assert.equal(result.balanceToDate, null);
});

test('a nonexistent chart ledger id throws, never returns an empty-but-valid result', async () => {
  const { pool } = mockPool({ ledgerExists: false });
  await assert.rejects(() => getLedgerVouchers(pool, 999999), /chart_ledgers.id=999999 does not exist/);
});

test('returns the ledger identity, company, chart extraction id, and matched vouchers', async () => {
  const { pool, queries } = mockPool({ extractionId: 42, companyId: 2, companyName: 'Venkateshwara Traders', guid: 'guid-bank', name: 'Bank Charges', rows: [SAMPLE_ROW] });
  const result = await getLedgerVouchers(pool, 10);

  assert.equal(result.chartLedgerId, 10);
  assert.equal(result.chartLedgerGuid, 'guid-bank');
  assert.equal(result.chartLedgerName, 'Bank Charges');
  assert.equal(result.chartExtractionId, 42);
  assert.equal(result.companyId, 2);
  assert.equal(result.companyName, 'Venkateshwara Traders');
  assert.equal(result.total, 1);
  assert.equal(result.vouchers.length, 1);

  const v = result.vouchers[0];
  assert.equal(v.voucherId, 55);
  assert.equal(v.voucherExtractionId, 4);
  assert.equal(v.voucherDate, '2020-12-15');
  assert.equal(v.voucherType, 'Journal');
  assert.equal(v.entry.entryId, 101);
  assert.equal(v.entry.amount, '-6000.00');
  assert.match(v.entry.matchNote, /chart extraction 42/);
  assert.deepEqual(v.contraLedgers, ['Cash']);
  assert.equal(result.balanceFromDate, '2020-04-01');
  assert.equal(result.balanceToDate, '2021-03-31');

  // Every query filters by chart_ledger_id/extraction_id — no company-name
  // string filter anywhere (company/extraction are derived from the ledger
  // row itself, never from caller-supplied input).
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.ok(mainQuery);
  assert.ok(mainQuery!.text.includes("m.match_status = 'MATCHED'"));
  assert.ok(mainQuery!.text.includes('m.chart_extraction_id = $2'));
  assert.ok(mainQuery!.text.includes('v.voucher_date BETWEEN ce.balance_from_date AND ce.balance_to_date'));
  assert.ok(mainQuery!.text.includes('vx.company_id = ce.company_id'));
  assert.ok(mainQuery!.text.includes('DISTINCT ON (v.guid)'));
  assert.ok(mainQuery!.text.includes('matched.chart_extraction_id = ce.id'));
  assert.ok(mainQuery!.text.includes("vx.status = 'OK'"));
  assert.ok(mainQuery!.text.includes("ce.status IN ('OK', 'PARTIAL')"));
  assert.ok(mainQuery!.text.includes('vx.fetched_at DESC, vx.id DESC'));
  // Non-posting vouchers (Sales Order, Delivery Note, ...) are excluded, same
  // filter reconcile.ts already applies — so this matches what Tally's own
  // Ledger Voucher display shows for the same ledger.
  assert.ok(mainQuery!.text.includes('v.affects_accounts = TRUE'));
});

test('excludes non-posting vouchers (e.g. Sales Order, Delivery Note) even when an entry matched them by name', async () => {
  const { pool, queries } = mockPool({ rows: [] });
  await getLedgerVouchers(pool, 10);
  const countQuery = queries.find((q) => q.text.includes('SELECT COUNT(*)'));
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.ok(countQuery!.text.includes('v.affects_accounts = TRUE'));
  assert.ok(mainQuery!.text.includes('v.affects_accounts = TRUE'));
});

test('an empty result (zero matched vouchers) returns total=0 and an empty array, not an error', async () => {
  const { pool } = mockPool({ rows: [] });
  const result = await getLedgerVouchers(pool, 10);
  assert.equal(result.total, 0);
  assert.deepEqual(result.vouchers, []);
});

test('pagination: limit/offset are passed through to the query', async () => {
  const { pool, queries } = mockPool({ rows: [SAMPLE_ROW] });
  await getLedgerVouchers(pool, 10, 5, 15);
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.deepEqual(mainQuery!.values!.slice(2), [5, 15]);
});

test('only MATCHED entries scoped to this exact chart extraction are ever selected (asserted again in SQL, not only trusted to the trigger)', async () => {
  const { pool, queries } = mockPool({ extractionId: 77, rows: [] });
  await getLedgerVouchers(pool, 10);
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.ok(mainQuery!.text.includes("m.match_status = 'MATCHED'"));
  assert.ok(mainQuery!.text.includes('m.chart_extraction_id = $2'));
  assert.equal(mainQuery!.values![1], 77);
});

test('a voucher with several contra entries stays one row, with all contra ledger names on it — never one row per contra ledger', async () => {
  const { pool, queries } = mockPool({
    rows: [{ ...SAMPLE_ROW, contra_ledger_names: ['Cash', 'Sundry Debtors'] }],
  });
  const result = await getLedgerVouchers(pool, 10);

  assert.equal(result.vouchers.length, 1);
  assert.deepEqual(result.vouchers[0].contraLedgers, ['Cash', 'Sundry Debtors']);

  // The contra ledgers come from one correlated subquery on the same row — a scalar array column,
  // not an extra JOIN — which is exactly what keeps this to one row per matched entry.
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.ok(mainQuery!.text.includes('other.voucher_id = e.voucher_id'));
  assert.ok(mainQuery!.text.includes('other.id != e.id'));
});

test('a voucher with no other entries (or when the field is absent) gets an empty contraLedgers array, not undefined', async () => {
  const { pool } = mockPool({ rows: [{ ...SAMPLE_ROW, contra_ledger_names: undefined }] });
  const result = await getLedgerVouchers(pool, 10);
  assert.deepEqual(result.vouchers[0].contraLedgers, []);
});

// Regression: a GST sale split into GST Sales (credit) + CGST/SGST (also credit) + the Party (debit)
// must report only the Party as a contra — CGST/SGST are peers on the same side, not contras, so they
// must never inflate this into a false "Sundries" the way TallyPrime's own Ledger Vouchers screen
// never does. The real filtering happens in PostgreSQL; this only verifies the query text asks for it.
test('contra_ledger_names only counts entries on the OPPOSITE debit/credit side, not every other ledger line', async () => {
  const { pool, queries } = mockPool({ rows: [SAMPLE_ROW] });
  await getLedgerVouchers(pool, 10);
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.ok(mainQuery!.text.includes('other.amount IS NOT NULL AND e.amount IS NOT NULL'));
  assert.ok(mainQuery!.text.includes('(other.amount < 0) != (e.amount < 0)'));
});

// Regression: a GST purchase from a creditor (credit) split into Purchase (debit) + CGST/SGST (also
// debit) must report only Purchase as a contra, even though CGST/SGST are on the same opposite side —
// they're Duties & Taxes allocations, not parties, and TallyPrime's own screen shows "Purchase"
// directly here, never "Sundries" (confirmed live against real data). Verifies the query asks for it.
test('contra_ledger_names excludes Duties & Taxes ledgers (CGST/SGST/IGST/...) even when they are on the opposite side', async () => {
  const { pool, queries } = mockPool({ rows: [SAMPLE_ROW] });
  await getLedgerVouchers(pool, 10);
  const mainQuery = queries.find((q) => q.text.includes('LIMIT $3 OFFSET $4'));
  assert.ok(mainQuery!.text.includes("cg.name = 'Duties & Taxes'"));
  assert.ok(mainQuery!.text.includes('ocl.parent_group_guid NOT IN (SELECT guid FROM tax_groups)'));
  assert.ok(mainQuery!.text.includes('WITH RECURSIVE'));
});

test('month filter: narrows to the given calendar month, composing with (not replacing) scope', async () => {
  const { pool, queries } = mockPool({ extractionId: 42, rows: [] });
  await getLedgerVouchers(pool, 10, 20, 0, { chartExtractionId: 42, fromDate: '2020-04-01', toDate: '2021-03-31' }, '2020-12-01');
  // Both the count and main data query carry the same date filter — only the main one also orders/limits.
  const mainQuery = queries.find((q) =>
    q.text.includes("date_trunc('month', v.voucher_date) = $5::date") && q.text.includes('ORDER BY v.voucher_date DESC'));
  assert.ok(mainQuery);
  // scope's BETWEEN still applies ($3/$4) alongside the month filter ($5) — narrowing, not replacing.
  assert.ok(mainQuery!.text.includes('v.voucher_date BETWEEN $3 AND $4'));
  assert.deepEqual(mainQuery!.values, [10, 42, '2020-04-01', '2021-03-31', '2020-12-01', 20, 0]);
});

test('month filter without a scope: narrows on its own, placeholders shift accordingly', async () => {
  const { pool, queries } = mockPool({ rows: [] });
  await getLedgerVouchers(pool, 10, 20, 0, undefined, '2020-12-01');
  const mainQuery = queries.find((q) =>
    q.text.includes("date_trunc('month', v.voucher_date) = $3::date") && q.text.includes('ORDER BY v.voucher_date DESC'));
  assert.ok(mainQuery);
  assert.deepEqual(mainQuery!.values, [10, 42, '2020-12-01', 20, 0]);
});

test('getLedgerVoucherMonths: a nonexistent chart ledger id throws, never an empty-but-valid result', async () => {
  const { pool } = mockPool({ ledgerExists: false });
  await assert.rejects(() => getLedgerVoucherMonths(pool, 999999), /chart_ledgers.id=999999 does not exist/);
});

test('getLedgerVoucherMonths: groups the same matched, posting-only voucher set by calendar month', async () => {
  const { pool, queries } = mockPool({
    extractionId: 42, companyId: 2, companyName: 'Venkateshwara Traders', guid: 'guid-sales', name: 'Sales',
    monthRows: [
      { month: '2020-04-01', voucher_count: '6', debit_total: '75850.00', credit_total: '28360.00', running_closing: null },
      { month: '2020-05-01', voucher_count: '9', debit_total: '18656.00', credit_total: '415580.00', running_closing: null },
    ],
  });
  const result = await getLedgerVoucherMonths(pool, 10);

  assert.equal(result.chartLedgerId, 10);
  assert.equal(result.chartLedgerName, 'Sales');
  assert.equal(result.chartExtractionId, 42);
  assert.equal(result.balanceFromDate, '2020-04-01');
  assert.equal(result.balanceToDate, '2021-03-31');
  // No opening_balance was recorded for this ledger, so no closing balance is computed at all.
  assert.equal(result.closingBalanceVerified, null);
  assert.deepEqual(result.months, [
    { month: '2020-04-01', voucherCount: 6, debitTotal: '75850.00', creditTotal: '28360.00', closingBalance: null },
    { month: '2020-05-01', voucherCount: 9, debitTotal: '18656.00', creditTotal: '415580.00', closingBalance: null },
  ]);

  const monthsQuery = queries.find((q) => q.text.includes("GROUP BY date_trunc('month'"));
  assert.ok(monthsQuery!.text.includes("m.match_status = 'MATCHED'"));
  assert.ok(monthsQuery!.text.includes('v.affects_accounts = TRUE'));
  assert.deepEqual(monthsQuery!.values, [10, 42]);
});

test('getLedgerVoucherMonths: an unscoped call with a recorded opening balance seeds the running total, passed as an extra query param', async () => {
  const { pool, queries } = mockPool({
    openingBalance: '3000.00', closingBalanceStored: '481760.00',
    monthRows: [
      { month: '2020-04-01', voucher_count: '6', debit_total: '0.00', credit_total: '3000.00', running_closing: '6000.00' },
    ],
  });
  await getLedgerVoucherMonths(pool, 10);

  const monthsQuery = queries.find((q) => q.text.includes("GROUP BY date_trunc('month'"));
  assert.ok(monthsQuery!.text.includes('AS running_closing'));
  // The opening balance is bound as a real query parameter — never interpolated into the SQL text.
  assert.deepEqual(monthsQuery!.values, [10, 42, '3000.00']);
});

test('getLedgerVoucherMonths: exposes the ledger\'s own opening balance only when it was a valid seed for the months shown', async () => {
  const { pool: validPool } = mockPool({
    openingBalance: '3000.00',
    monthRows: [{ month: '2020-04-01', voucher_count: '6', debit_total: '0.00', credit_total: '3000.00', running_closing: '6000.00' }],
  });
  const valid = await getLedgerVoucherMonths(validPool, 10);
  assert.equal(valid.openingBalance, '3000.00');

  const { pool: invalidPool } = mockPool({
    extractionId: 42, openingBalance: '3000.00', balanceFromDate: '2020-04-01',
    monthRows: [{ month: '2020-12-01', voucher_count: '1', debit_total: '0.00', credit_total: '1000.00', running_closing: null }],
  });
  const invalid = await getLedgerVoucherMonths(invalidPool, 10, { chartExtractionId: 42, fromDate: '2020-12-01', toDate: '2021-03-31' });
  assert.equal(invalid.openingBalance, null);
});

test('getLedgerVoucherMonths: a zero-voucher ledger whose opening equals its closing reports carriedForwardBalance, not left for "no vouchers" to misrepresent', async () => {
  const { pool } = mockPool({
    openingBalance: '-3500.00', closingBalanceStored: '-3500.00',
    monthRows: [],
  });
  const result = await getLedgerVoucherMonths(pool, 10);
  assert.deepEqual(result.months, []);
  assert.equal(result.carriedForwardBalance, '-3500.00');
});

test('getLedgerVoucherMonths: carriedForwardBalance stays null when the ledger genuinely has a zero balance — nothing was "carried forward"', async () => {
  const { pool } = mockPool({
    openingBalance: '0.00', closingBalanceStored: '0.00',
    monthRows: [],
  });
  const result = await getLedgerVoucherMonths(pool, 10);
  assert.equal(result.carriedForwardBalance, null);
});

test('getLedgerVoucherMonths: carriedForwardBalance stays null when opening and closing disagree despite zero vouchers — a real discrepancy, not claimed as a carry-forward', async () => {
  const { pool } = mockPool({
    openingBalance: '-3500.00', closingBalanceStored: '-4000.00',
    monthRows: [],
  });
  const result = await getLedgerVoucherMonths(pool, 10);
  assert.equal(result.carriedForwardBalance, null);
});

test('getLedgerVoucherMonths: carriedForwardBalance stays null when there actually are vouchers this period (no carry-forward claim once real activity exists)', async () => {
  const { pool } = mockPool({
    openingBalance: '-3500.00', closingBalanceStored: '-3500.00',
    monthRows: [{ month: '2020-04-01', voucher_count: '1', debit_total: '0.00', credit_total: '0.00', running_closing: '-3500.00' }],
  });
  const result = await getLedgerVoucherMonths(pool, 10);
  assert.equal(result.carriedForwardBalance, null);
});

test('getLedgerVoucherMonths: carriedForwardBalance stays null for a scope narrower than the chart\'s own window — the shown window might simply not be where the activity happened', async () => {
  const { pool } = mockPool({
    extractionId: 42, openingBalance: '-3500.00', closingBalanceStored: '-3500.00', balanceFromDate: '2020-04-01', balanceToDate: '2021-03-31',
    monthRows: [],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-12-01', toDate: '2021-03-31' });
  assert.equal(result.carriedForwardBalance, null);
});

test('getLedgerVoucherMonths: closingBalanceVerified is true when the last month\'s running total matches the ledger\'s own stored closing_balance', async () => {
  const { pool } = mockPool({
    openingBalance: '3000.00', closingBalanceStored: '481760.00',
    monthRows: [
      { month: '2020-04-01', voucher_count: '6', debit_total: '0.00', credit_total: '3000.00', running_closing: '481760.00' },
    ],
  });
  const result = await getLedgerVoucherMonths(pool, 10);
  assert.equal(result.closingBalanceVerified, true);
});

test('getLedgerVoucherMonths: closingBalanceVerified is false — a real, surfaced discrepancy — when the totals disagree', async () => {
  const { pool } = mockPool({
    openingBalance: '3000.00', closingBalanceStored: '999999.00',
    monthRows: [
      { month: '2020-04-01', voucher_count: '6', debit_total: '0.00', credit_total: '3000.00', running_closing: '6000.00' },
    ],
  });
  const result = await getLedgerVoucherMonths(pool, 10);
  assert.equal(result.closingBalanceVerified, false);
});

test('getLedgerVoucherMonths: a scope whose fromDate differs from the chart\'s own opening-balance anchor never computes a closing balance, even with one recorded', async () => {
  const { pool, queries } = mockPool({
    extractionId: 42, openingBalance: '3000.00', balanceFromDate: '2020-04-01', balanceToDate: '2021-03-31',
    monthRows: [
      { month: '2020-12-01', voucher_count: '1', debit_total: '0.00', credit_total: '1000.00', running_closing: null },
    ],
  });
  // scope.fromDate (Dec) does not match the chart's own balance_from_date (Apr) — a narrower report window.
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-12-01', toDate: '2021-03-31' });

  assert.deepEqual(result.months, [
    { month: '2020-12-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null },
  ]);
  assert.equal(result.closingBalanceVerified, null);
  // The opening balance must never be sent to the query in this case — there would be nothing valid to seed.
  const monthsQuery = queries.find((q) => q.text.includes("GROUP BY date_trunc('month'"));
  assert.deepEqual(monthsQuery!.values, [10, 42, '2020-12-01', '2021-03-31']);
});

test('getLedgerVoucherMonths: an FY-anchor correction rolls the seed forward to the scope\'s own fromDate', async () => {
  const { pool, queries } = mockPool({
    extractionId: 42, balanceFromDate: '2020-04-02', balanceToDate: '2021-03-31',
    fyAnchorDate: '2020-04-01', fyOpeningBalance: '-10000000.00', fyClosingBalance: '-11076017.33',
    gapCovered: true, gapSeed: '-218738.00',
    monthRows: [
      { month: '2020-06-01', voucher_count: '4', debit_total: '233276.12', credit_total: '111.00', running_closing: '-451903.12' },
    ],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-06-01', toDate: '2021-03-31' });

  assert.equal(result.openingBalance, '-218738.00');
  const gapQuery = queries.find((q) => q.text.includes('COALESCE(SUM(e.amount), 0))::text AS s'));
  assert.deepEqual(gapQuery!.values, [207, 'Bank Charges', '-10000000.00', '2020-04-01', '2020-05-31']);
  const monthsQuery = queries.find((q) => q.text.includes("GROUP BY date_trunc('month'"));
  assert.deepEqual(monthsQuery!.values, [10, 42, '2020-06-01', '2021-03-31', '-218738.00']);
});

test('getLedgerVoucherMonths: an FY-anchor correction needs no gap query when the scope starts exactly at the anchor', async () => {
  const { pool, queries } = mockPool({
    extractionId: 42, balanceFromDate: '2020-04-02', balanceToDate: '2021-03-31',
    fyAnchorDate: '2020-04-01', fyOpeningBalance: '-10000000.00', fyClosingBalance: '-11076017.33',
    monthRows: [{ month: '2020-04-01', voucher_count: '1', debit_total: '0.00', credit_total: '2214.00', running_closing: '-9997786.00' }],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-04-01', toDate: '2021-03-31' });

  assert.equal(result.openingBalance, '-10000000.00');
  assert.ok(!queries.some((q) => q.text.includes('COALESCE(SUM(e.amount), 0))::text AS s')));
});

test('getLedgerVoucherMonths: a partial FY correction (only one of opening/closing recorded) never applies — all or nothing', async () => {
  const { pool, queries } = mockPool({
    extractionId: 42, balanceFromDate: '2020-04-02', balanceToDate: '2021-03-31',
    fyAnchorDate: '2020-04-01', fyOpeningBalance: '-10000000.00', // fyClosingBalance left null
    monthRows: [{ month: '2020-06-01', voucher_count: '4', debit_total: '0.00', credit_total: '0.00', running_closing: null }],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-06-01', toDate: '2021-03-31' });

  assert.equal(result.openingBalance, null);
  assert.ok(!queries.some((q) => q.text.includes('COALESCE(SUM(e.amount), 0))::text AS s')));
});

test('getLedgerVoucherMonths: scope.fromDate matching the chart\'s OWN window is not enough — that window itself must be FY-anchored too', async () => {
  // Real bug this guards against: a chart extracted from 2-May (not the true FY start) is requested
  // with scope.fromDate === '2020-05-02' (the report's own period, which equals the chart's own
  // balance_from_date exactly) — matching alone must never be mistaken for "this window is correct."
  const { pool, queries } = mockPool({
    extractionId: 42, name: 'Purchase', balanceFromDate: '2020-05-02', balanceToDate: '2021-03-31', openingBalance: '222641.00',
    fyAnchorDate: '2020-04-01', fyOpeningBalance: '-10000000.00', fyClosingBalance: '-11076017.33',
    gapCovered: true, gapSeed: '-10222641.00',
    monthRows: [{ month: '2020-06-01', voucher_count: '4', debit_total: '233276.12', credit_total: '111.00', running_closing: null }],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-05-02', toDate: '2021-03-31' });

  assert.equal(result.openingBalance, '-10222641.00');
  const gapQuery = queries.find((q) => q.text.includes('COALESCE(SUM(e.amount), 0))::text AS s'));
  assert.deepEqual(gapQuery!.values, [207, 'Purchase', '-10000000.00', '2020-04-01', '2020-05-01']);
});

test('getLedgerVoucherMonths: no voucher extraction covers the gap back to the FY anchor → abstain, never silently assume zero movement', async () => {
  // Real bug this guards against: this chart extraction's own voucher matching only ever covered its
  // own (unanchored) window, never reaching back to the true FY anchor — so a gap-sum of zero matched
  // rows must never be trusted as "verified zero movement."
  const { pool, queries } = mockPool({
    extractionId: 42, balanceFromDate: '2020-05-02', balanceToDate: '2021-03-31',
    fyAnchorDate: '2020-04-01', fyOpeningBalance: '-10000000.00', fyClosingBalance: '-11076017.33',
    gapCovered: false,
    monthRows: [{ month: '2020-06-01', voucher_count: '4', debit_total: '233276.12', credit_total: '111.00', running_closing: null }],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-05-02', toDate: '2021-03-31' });

  assert.equal(result.openingBalance, null);
  assert.ok(!queries.some((q) => q.text.includes('COALESCE(SUM(e.amount), 0))::text AS s')));
  const monthsQuery = queries.find((q) => q.text.includes("GROUP BY date_trunc('month'"));
  assert.deepEqual(monthsQuery!.values, [10, 42, '2020-05-02', '2021-03-31']); // no seed param pushed
});

test('getLedgerVoucherMonths: a scope before the FY anchor date never applies the correction — nothing to roll forward from', async () => {
  const { pool, queries } = mockPool({
    extractionId: 42, balanceFromDate: '2020-04-02', balanceToDate: '2021-03-31',
    fyAnchorDate: '2020-06-01', fyOpeningBalance: '-500.00', fyClosingBalance: '-1000.00',
    monthRows: [{ month: '2020-04-01', voucher_count: '1', debit_total: '0.00', credit_total: '0.00', running_closing: null }],
  });
  const result = await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2020-04-02', toDate: '2021-03-31' });

  assert.equal(result.openingBalance, null);
  assert.ok(!queries.some((q) => q.text.includes('COALESCE(SUM(e.amount), 0))::text AS s')));
});

test('getLedgerVoucherMonths: a report-drilldown scope narrows the window, same as getLedgerVouchers', async () => {
  const { pool, queries } = mockPool({ extractionId: 42, monthRows: [] });
  await getLedgerVoucherMonths(pool, 10, { chartExtractionId: 42, fromDate: '2021-03-01', toDate: '2021-03-31' });
  const monthsQuery = queries.find((q) => q.text.includes("GROUP BY date_trunc('month'"));
  assert.ok(monthsQuery!.text.includes('v.voucher_date BETWEEN $3 AND $4'));
  assert.deepEqual(monthsQuery!.values, [10, 42, '2021-03-01', '2021-03-31']);
});
