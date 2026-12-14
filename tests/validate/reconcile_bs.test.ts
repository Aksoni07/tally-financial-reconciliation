/**
 * Tests for src/validate/reconcile_bs.ts — the pure Balance Sheet reconciliation
 * function. Uses the real, DB-verified numbers as fixtures (chart extraction #63
 * / snapshot #44, December 2020): opening + vouchers = closing, to the cent, with
 * no sign normalization. No live calls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import {
  reconcileBalanceSheetLedgers,
  reconcileBalanceSheetSnapshot,
  getChartLedgerBalance,
  type BsLedgerInput,
} from '../../src/validate/reconcile_bs';
import type { VoucherSum } from '../../src/validate/reconcile';

const sums = (entries: Record<string, [string, number]>): Map<string, VoucherSum> => {
  const m = new Map<string, VoucherSum>();
  for (const [name, [sum, entryCount]] of Object.entries(entries)) m.set(name, { sum, entryCount });
  return m;
};

const led = (
  chartLedgerId: number,
  name: string,
  opening: string | null,
  closing: string | null,
  parentGroup: string | null = null,
): BsLedgerInput => ({ chartLedgerId, name, parentGroup, opening, closing });

test('BS reconcile: real verified numbers match exactly (opening + vouchers = closing)', () => {
  const result = reconcileBalanceSheetLedgers(
    [
      led(1, 'A to Z Stationers', '560.00', '260.00', 'Sundry Debtors'),
      led(2, 'Bank of Baroda-Savings A/c', '-1729703.89', '-2100399.49', 'Bank Accounts'),
      led(3, 'Express Stores', '-69665.60', '-600600.00', 'Sundry Creditors'),
    ],
    sums({
      'A to Z Stationers': ['-300.00', 1],
      'Bank of Baroda-Savings A/c': ['-370695.60', 8],
      'Express Stores': ['-530934.40', 2],
    }),
  );
  assert.equal(result.status, 'CORROBORATED');
  assert.equal(result.matched, 3);
  assert.equal(result.discrepancies, 0);
  for (const row of result.ledgers) {
    assert.equal(row.result, 'MATCH', `${row.ledger} should match`);
    assert.equal(row.expectedClosing, row.tallyClosing);
  }
});

test('BS reconcile: a ledger with no voucher activity (opening == closing) matches', () => {
  const result = reconcileBalanceSheetLedgers(
    [led(10, 'Bank Loans', '5734318.00', '5734318.00')],
    sums({}),
  );
  assert.equal(result.ledgers[0].result, 'MATCH');
  assert.equal(result.ledgers[0].voucherSum, '0.00');
  assert.equal(result.status, 'CORROBORATED');
});

test('BS reconcile: a true discrepancy is flagged, not hidden', () => {
  const result = reconcileBalanceSheetLedgers(
    [led(20, 'Axis Bank', '50000.00', '70000.00')],
    sums({ 'Axis Bank': ['10000.00', 1] }), // expected 60000, closing 70000 → 10000 gap
  );
  assert.equal(result.ledgers[0].result, 'DISCREPANCY');
  assert.equal(result.status, 'DISCREPANCY');
  assert.equal(result.discrepancies, 1);
  assert.match(result.ledgers[0].note ?? '', /difference of -10000\.00/);
});

test('BS reconcile: Profit & Loss A/c with a gap is RESERVED (informational), not a discrepancy', () => {
  const result = reconcileBalanceSheetLedgers(
    [led(30, 'Profit & Loss A/c', '-4944782.62', '-4947511.86')],
    sums({}), // no direct vouchers; diff is the derived net result
  );
  assert.equal(result.ledgers[0].result, 'RESERVED');
  assert.equal(result.reserved, 1);
  assert.equal(result.discrepancies, 0);
  // RESERVED alone (no non-zero MATCH) is not corroboration.
  assert.equal(result.status, 'INSUFFICIENT');
});

test('BS reconcile: duplicate ledger names are AMBIGUOUS and never auto-resolved', () => {
  const result = reconcileBalanceSheetLedgers(
    [
      led(40, 'Rent', '0.00', '1000.00', 'Indirect Expenses'),
      led(41, 'Rent', '0.00', '2000.00', 'Direct Expenses'),
      led(42, 'Cash', '100.00', '600.00'),
    ],
    sums({ Rent: ['3000.00', 2], Cash: ['500.00', 1] }),
  );
  const rents = result.ledgers.filter((l) => l.ledger === 'Rent');
  assert.equal(rents.length, 2);
  for (const r of rents) {
    assert.equal(r.result, 'AMBIGUOUS');
    assert.equal(r.chartLedgerId, null, 'ambiguous rows carry no drill-down id');
  }
  assert.equal(result.ambiguous, 2);
  // Cash still corroborates despite the ambiguous Rent.
  assert.equal(result.ledgers.find((l) => l.ledger === 'Cash')?.result, 'MATCH');
  assert.equal(result.status, 'CORROBORATED');
});

test('BS reconcile: null-closing ledgers are excluded; null opening treated as zero', () => {
  const result = reconcileBalanceSheetLedgers(
    [
      led(50, 'Inactive Ledger', '0.00', null), // excluded (no balance)
      led(51, 'New Debtor', null, '500.00'),    // opening null → 0
    ],
    sums({ 'New Debtor': ['500.00', 1] }),
  );
  assert.equal(result.ledgers.length, 1);
  assert.equal(result.ledgers[0].ledger, 'New Debtor');
  assert.equal(result.ledgers[0].opening, '0.00');
  assert.equal(result.ledgers[0].result, 'MATCH');
});

test('BS reconcile: only zero-amount matches → INSUFFICIENT (nothing corroborated)', () => {
  const result = reconcileBalanceSheetLedgers(
    [led(60, 'Dormant', '0.00', '0.00')],
    sums({}),
  );
  assert.equal(result.ledgers[0].result, 'MATCH');
  assert.equal(result.status, 'INSUFFICIENT');
});

// ── DB-side selection + window (reconcileBalanceSheetSnapshot) ────────────────
// A mock pool that routes each query by its SQL text and records the params, so
// we can assert the chart is anchored on the as-of date and the voucher window
// follows the CHOSEN chart's balance window (not the snapshot's month).

interface MockOpts {
  chartRows?: Array<{ id: number; balance_from_date: string; balance_to_date: string; status: string; fy_anchor_date?: string | null }>;
  voucherExtRows?: Array<{ id: number; period_check: string | null }>;
  ledgerRows?: Array<{
    id: number; name: string; parent_group: string | null; opening: string | null; closing: string | null;
    fy_opening?: string | null; fy_closing?: string | null;
  }>;
  voucherSumRows?: Array<{ ledger_name: string; s: string; n: string }>;
  /** Responses for the gap-rollforward queries (fyAnchorDate → dayBefore(chart.from)), distinguished
   *  from the main-window queries above by their fromDate param. */
  gapVoucherExtRows?: Array<{ id: number; period_check: string | null }>;
  gapVoucherSumRows?: Array<{ ledger_name: string; s: string; n: string }>;
  /** getChartLedgerBalance's group-fallback: a group-by-name lookup, and that group's own ledgers. */
  groupRows?: Array<{ guid: string }>;
  groupChildLedgerRows?: Array<{
    id: number; name: string; parent_group: string | null; opening: string | null; closing: string | null;
    fy_opening?: string | null; fy_closing?: string | null;
  }>;
}
function mockPool(opts: MockOpts) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const mainFrom = opts.chartRows?.[0]?.balance_from_date;
  const pool = {
    query: async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      if (/FROM\s+chart_extractions/.test(sql)) return { rows: opts.chartRows ?? [] };
      if (/FROM\s+voucher_extractions/.test(sql)) {
        const isGap = params?.[1] !== mainFrom;
        return { rows: (isGap ? opts.gapVoucherExtRows : opts.voucherExtRows) ?? [] };
      }
      if (/FROM\s+chart_groups\s+WHERE/.test(sql)) return { rows: opts.groupRows ?? [] };
      if (/FROM\s+chart_ledgers/.test(sql)) {
        if (/cl\.parent_group_guid = \$2/.test(sql)) return { rows: opts.groupChildLedgerRows ?? [] };
        return { rows: opts.ledgerRows ?? [] };
      }
      if (/SUM\(e\.amount\)/.test(sql)) {
        const isGap = params?.[1] !== mainFrom;
        return { rows: (isGap ? opts.gapVoucherSumRows : opts.voucherSumRows) ?? [] };
      }
      if (/COUNT\(\*\)::text AS n\s+FROM vouchers/.test(sql)) return { rows: [{ n: '0' }] };
      return { rows: [] };
    },
  } as unknown as Pool;
  const find = (re: RegExp) => calls.find((c) => re.test(c.sql));
  const findAll = (re: RegExp) => calls.filter((c) => re.test(c.sql));
  return { pool, calls, find, findAll };
}

const SNAP = { id: 44, companyName: 'Venkateshwara Traders', fromDate: '2020-12-01', toDate: '2020-12-31' };

test('BS reconcile DB: chart selection is anchored on the as-of date (balance_to_date), with the month-scoped chart preferred', async () => {
  const { pool, find } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    voucherExtRows: [{ id: 1, period_check: null }],
    ledgerRows: [{ id: 5, name: 'Cash', parent_group: 'Cash-in-Hand', opening: '100.00', closing: '600.00' }],
    voucherSumRows: [{ ledger_name: 'Cash', s: '500.00', n: '1' }],
  });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);

  const sel = find(/FROM\s+chart_extractions/)!;
  // WHERE anchors on balance_to_date = $2; preference on balance_from_date = $3.
  assert.match(sel.sql, /ce\.balance_to_date = \$2/);
  assert.match(sel.sql, /\(ce\.balance_from_date = \$3\) DESC/);
  assert.deepEqual(sel.params, ['Venkateshwara Traders', '2020-12-31', '2020-12-01']);
  // Month-scoped chart (from == snapshot.from) → monthly window.
  assert.equal(r.chartBalanceFromDate, '2020-12-01');
  assert.equal(r.chartBalanceToDate, '2020-12-31');
  assert.equal(r.status, 'CORROBORATED');
});

test('BS reconcile DB: a financial-year-to-date chart is used, and the voucher window follows the CHART window (not the snapshot month)', async () => {
  const { pool, find } = mockPool({
    // Only an FY-to-date chart exists for this as-of date (from = fiscal start).
    chartRows: [{ id: 99, balance_from_date: '2020-04-01', balance_to_date: '2020-12-31', status: 'OK' }],
    voucherExtRows: [{ id: 27, period_check: null }],
    ledgerRows: [{ id: 5, name: 'Bank', parent_group: 'Bank Accounts', opening: '-100.00', closing: '-100.00' }],
    voucherSumRows: [],
  });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);

  // Covering-voucher lookup uses the CHART window, not the snapshot month.
  const cover = find(/FROM\s+voucher_extractions/)!;
  assert.deepEqual(cover.params, ['Venkateshwara Traders', '2020-04-01', '2020-12-31']);
  // Voucher-sum window = chart window.
  const vsum = find(/SUM\(e\.amount\)/)!;
  assert.deepEqual(vsum.params, [27, '2020-04-01', '2020-12-31']);
  // Used-count window = chart window.
  const used = find(/COUNT\(\*\)::text AS n\s+FROM vouchers/)!;
  assert.deepEqual(used.params, [27, '2020-04-01', '2020-12-31']);
  // Result reports the FY-to-date window.
  assert.equal(r.chartBalanceFromDate, '2020-04-01');
  assert.equal(r.chartBalanceToDate, '2020-12-31');
  assert.equal(r.status, 'CORROBORATED'); // Bank: -100 + 0 = -100 = closing
});

test('BS reconcile DB: an FY-anchored chart rolls each ledger\'s opening forward across the gap before comparing', async () => {
  const { pool, findAll } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    voucherExtRows: [{ id: 1, period_check: null }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '0.00', closing: '-450162.12', fy_opening: '-10000000.00', fy_closing: '-11076017.33',
    }],
    voucherSumRows: [{ ledger_name: 'Purchase', s: '-1076017.33', n: '20' }],
    gapVoucherExtRows: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    gapVoucherSumRows: [{ ledger_name: 'Purchase', s: '-218738.00', n: '14' }],
  });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);

  const coverCalls = findAll(/FROM\s+voucher_extractions/);
  assert.equal(coverCalls.length, 2);
  assert.deepEqual(coverCalls[0].params, ['Venkateshwara Traders', '2020-04-02', '2020-12-31']); // the main covering check, unchanged
  assert.deepEqual(coverCalls[1].params, ['Venkateshwara Traders', '2020-04-01', '2020-04-01']); // the new gap check
  // corrected opening = -10,000,000.00 + gap sum (-218,738.00) = -10,218,738.00
  // corrected closing = -11,076,017.33 (Tally's own FY-anchored figure, not derived)
  // expected = corrected opening + the already-correct voucherSumRows movement = -11,294,755.33,
  // which does NOT match fy_closing — a genuine discrepancy is now visible instead of a false MATCH.
  assert.equal(r.ledgers[0].opening, '-10218738.00');
  assert.equal(r.ledgers[0].tallyClosing, '-11076017.33');
  assert.equal(r.status, 'DISCREPANCY');
});

test('BS reconcile DB: fromDate exactly at the FY anchor needs no gap query for the correction', async () => {
  const { pool, findAll } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    voucherExtRows: [{ id: 1, period_check: null }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '-10000000.00', closing: '-11076017.33', fy_opening: '-10000000.00', fy_closing: '-11076017.33',
    }],
    voucherSumRows: [{ ledger_name: 'Purchase', s: '-1076017.33', n: '20' }],
  });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);
  assert.equal(r.ledgers[0].opening, '-10000000.00');
  assert.equal(r.status, 'CORROBORATED');
  // Only the one, main covering-voucher-extraction lookup ran — no gap query at all.
  assert.equal(findAll(/FROM\s+voucher_extractions/).length, 1);
});

test('BS reconcile DB: a ledger missing fy_closing never gets corrected — all or nothing, falls back to the stored figures', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    voucherExtRows: [{ id: 1, period_check: null }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '0.00', closing: '-450162.12', fy_opening: '-10000000.00', fy_closing: null,
    }],
    voucherSumRows: [{ ledger_name: 'Purchase', s: '-450162.12', n: '20' }],
    gapVoucherExtRows: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    gapVoucherSumRows: [{ ledger_name: 'Purchase', s: '-218738.00', n: '14' }],
  });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);
  // Uncorrected: opening 0.00 + voucherSum -450162.12 = -450162.12 = stored closing → MATCH (unchanged behavior).
  assert.equal(r.ledgers[0].opening, '0.00');
  assert.equal(r.status, 'CORROBORATED');
});

test('BS reconcile DB: no voucher extraction covers the gap back to the FY anchor → that ledger falls back uncorrected', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    voucherExtRows: [{ id: 1, period_check: null }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '0.00', closing: '-450162.12', fy_opening: '-10000000.00', fy_closing: '-11076017.33',
    }],
    voucherSumRows: [{ ledger_name: 'Purchase', s: '-450162.12', n: '20' }],
    gapVoucherExtRows: [],
  });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);
  assert.equal(r.ledgers[0].opening, '0.00');
  assert.equal(r.status, 'CORROBORATED');
});

test('BS reconcile DB: INSUFFICIENT only when no chart has balance_to_date = the as-of date', async () => {
  const { pool } = mockPool({ chartRows: [] });
  const r = await reconcileBalanceSheetSnapshot(pool, SNAP);
  assert.equal(r.status, 'INSUFFICIENT');
  assert.equal(r.chartExtractionId, null);
  assert.match(r.note, /as of 2020-12-31/);
});

// ── getChartLedgerBalance (single-ledger counterpart, for src/validate/voucher_diff.ts) ─────
// Same mockPool/SNAP fixtures as above, for exact parity with reconcileBalanceSheetSnapshot's
// own chart-selection and FY-anchor-gap behavior.

test('getChartLedgerBalance: chart selection anchored on balance_to_date, same as the bulk function', async () => {
  const { pool, find } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [{ id: 5, name: 'Cash', parent_group: 'Cash-in-Hand', opening: '100.00', closing: '600.00' }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Cash');

  const sel = find(/FROM\s+chart_extractions/)!;
  assert.match(sel.sql, /ce\.balance_to_date = \$2/);
  assert.match(sel.sql, /\(ce\.balance_from_date = \$3\) DESC/);
  assert.deepEqual(sel.params, ['Venkateshwara Traders', '2020-12-31', '2020-12-01']);
  assert.deepEqual(r, {
    status: 'FOUND', chartExtractionId: 63, chartLedgerId: 5, ledgerName: 'Cash', parentGroup: 'Cash-in-Hand',
    opening: '100.00', closing: '600.00', voucherFromDate: '2020-12-01', voucherToDate: '2020-12-31',
  });
});

test('getChartLedgerBalance: a financial-year-to-date chart\'s own window is returned, not the snapshot month', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 99, balance_from_date: '2020-04-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [{ id: 5, name: 'Bank', parent_group: 'Bank Accounts', opening: '-100.00', closing: '-100.00' }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Bank');
  assert.equal(r.status, 'FOUND');
  if (r.status === 'FOUND') {
    assert.deepEqual([r.voucherFromDate, r.voucherToDate], ['2020-04-01', '2020-12-31']);
  }
});

test('getChartLedgerBalance: an FY-anchored chart rolls the opening forward across the gap, exactly like the bulk function', async () => {
  const { pool, findAll } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '0.00', closing: '-450162.12', fy_opening: '-10000000.00', fy_closing: '-11076017.33',
    }],
    gapVoucherExtRows: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    gapVoucherSumRows: [{ ledger_name: 'Purchase', s: '-218738.00', n: '14' }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Purchase');

  const gapCalls = findAll(/FROM\s+voucher_extractions/);
  assert.equal(gapCalls.length, 1); // only the gap check — no "main" voucher-extraction lookup here
  assert.deepEqual(gapCalls[0].params, ['Venkateshwara Traders', '2020-04-01', '2020-04-01']);
  assert.equal(r.status, 'FOUND');
  if (r.status === 'FOUND') {
    // corrected opening = -10,000,000.00 + gap sum (-218,738.00); closing = Tally's own FY-anchored figure.
    assert.equal(r.opening, '-10218738.00');
    assert.equal(r.closing, '-11076017.33');
  }
});

test('getChartLedgerBalance: fromDate exactly at the FY anchor needs no gap query', async () => {
  const { pool, findAll } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '-10000000.00', closing: '-11076017.33', fy_opening: '-10000000.00', fy_closing: '-11076017.33',
    }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, '2020-04-01', SNAP.toDate, 'Purchase');
  assert.equal(findAll(/FROM\s+voucher_extractions/).length, 0);
  assert.equal(r.status, 'FOUND');
  if (r.status === 'FOUND') assert.equal(r.opening, '-10000000.00');
});

test('getChartLedgerBalance: missing fy_closing falls back to the stored opening/closing, all or nothing', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '0.00', closing: '-450162.12', fy_opening: '-10000000.00', fy_closing: null,
    }],
    gapVoucherExtRows: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    gapVoucherSumRows: [{ ledger_name: 'Purchase', s: '-218738.00', n: '14' }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Purchase');
  assert.equal(r.status, 'FOUND');
  if (r.status === 'FOUND') {
    assert.equal(r.opening, '0.00');
    assert.equal(r.closing, '-450162.12');
  }
});

test('getChartLedgerBalance: no voucher extraction covers the gap → falls back uncorrected', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    ledgerRows: [{
      id: 5, name: 'Purchase', parent_group: 'Purchase Accounts',
      opening: '0.00', closing: '-450162.12', fy_opening: '-10000000.00', fy_closing: '-11076017.33',
    }],
    gapVoucherExtRows: [],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Purchase');
  assert.equal(r.status, 'FOUND');
  if (r.status === 'FOUND') assert.equal(r.opening, '0.00');
});

test('getChartLedgerBalance: no chart as of this date → NO_CHART', async () => {
  const { pool } = mockPool({ chartRows: [] });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Cash');
  assert.deepEqual(r, { status: 'NO_CHART' });
});

test('getChartLedgerBalance: ledger name absent from the resolved chart → NOT_FOUND, never guessed', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'No Such Ledger');
  assert.deepEqual(r, { status: 'NOT_FOUND' });
});

test('getChartLedgerBalance: a duplicate ledger name → AMBIGUOUS, never silently merged', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [
      { id: 5, name: 'Loan', parent_group: 'Loans (Liability)', opening: '100.00', closing: '100.00' },
      { id: 6, name: 'Loan', parent_group: 'Secured Loans', opening: '200.00', closing: '200.00' },
    ],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Loan');
  assert.deepEqual(r, { status: 'AMBIGUOUS' });
});

// ── getChartLedgerBalance: a Validation detail line can name a GROUP, not a ledger ───────────
// (e.g. Tally's own built-in "Cash-in-Hand"). Resolved transparently only when unambiguous.

test('getChartLedgerBalance: a group containing exactly one ledger resolves to that ledger, transparently', async () => {
  const { pool, find } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [], // "Cash-in-Hand" is not itself a ledger
    groupRows: [{ guid: 'grp-cash-in-hand' }],
    groupChildLedgerRows: [{ id: 433, name: 'Cash', parent_group: 'Cash-in-Hand', opening: '0.00', closing: '-128788.00' }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Cash-in-Hand');
  assert.deepEqual(r, {
    status: 'FOUND', chartExtractionId: 63, chartLedgerId: 433, ledgerName: 'Cash', parentGroup: 'Cash-in-Hand',
    opening: '0.00', closing: '-128788.00', voucherFromDate: '2020-12-01', voucherToDate: '2020-12-31',
    resolvedFromGroup: 'Cash-in-Hand',
  });
  // The group lookup and its child-ledger lookup are both scoped to the resolved chart and this group's guid.
  const grpCall = find(/FROM\s+chart_groups\s+WHERE/)!;
  assert.deepEqual(grpCall.params, [63, 'Cash-in-Hand']);
});

test('getChartLedgerBalance: a group with more than one ledger → GROUP_AMBIGUOUS, never guessed', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [],
    groupRows: [{ guid: 'grp-bank-accounts' }],
    groupChildLedgerRows: [
      { id: 10, name: 'HDFC Bank', parent_group: 'Bank Accounts', opening: '100.00', closing: '100.00' },
      { id: 11, name: 'ICICI Bank', parent_group: 'Bank Accounts', opening: '200.00', closing: '200.00' },
    ],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Bank Accounts');
  assert.deepEqual(r, { status: 'GROUP_AMBIGUOUS', ledgerNames: ['HDFC Bank', 'ICICI Bank'] });
});

test('getChartLedgerBalance: a group with no ledgers inside it → GROUP_AMBIGUOUS with an empty list', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [],
    groupRows: [{ guid: 'grp-empty' }],
    groupChildLedgerRows: [],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Empty Group');
  assert.deepEqual(r, { status: 'GROUP_AMBIGUOUS', ledgerNames: [] });
});

test('getChartLedgerBalance: a name that is neither a ledger nor a group → NOT_FOUND', async () => {
  const { pool } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],
    ledgerRows: [],
    groupRows: [],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Nothing At All');
  assert.deepEqual(r, { status: 'NOT_FOUND' });
});

test('getChartLedgerBalance: a single-ledger group still rolls the opening forward across an FY-anchor gap', async () => {
  const { pool, findAll } = mockPool({
    chartRows: [{ id: 63, balance_from_date: '2020-04-02', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: '2020-04-01' }],
    ledgerRows: [],
    groupRows: [{ guid: 'grp-cash-in-hand' }],
    groupChildLedgerRows: [{
      id: 433, name: 'Cash', parent_group: 'Cash-in-Hand',
      opening: '0.00', closing: '-128788.00', fy_opening: '-100000.00', fy_closing: '-128788.00',
    }],
    gapVoucherExtRows: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    gapVoucherSumRows: [{ ledger_name: 'Cash', s: '-5000.00', n: '2' }],
  });
  const r = await getChartLedgerBalance(pool, SNAP.companyName, SNAP.fromDate, SNAP.toDate, 'Cash-in-Hand');
  assert.equal(findAll(/FROM\s+voucher_extractions/).length, 1); // the gap check, scoped to the resolved ledger's gap sum
  assert.equal(r.status, 'FOUND');
  if (r.status === 'FOUND') assert.equal(r.opening, '-105000.00'); // -100,000.00 + gap sum -5,000.00, keyed by "Cash" not "Cash-in-Hand"
});
