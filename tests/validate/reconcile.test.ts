/**
 * Tests for src/validate/reconcile.ts.
 *
 * The Dec 2020 case uses real fixtures: the exploded P&L (pl_explode_dec2020.xml),
 * the vouchers (vouchers_dec2020_full.xml) and the voucher-type master. The pure
 * function is fed sums computed by the real parsers and classification, so the
 * test shows the whole chain reproduces Tally's own ledger figures. No live calls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  reconcileLedgers,
  reconcileReport,
  getChartOpeningBalances,
  getStoredVoucherEntriesByGuid,
  ReconcileInputError,
  DetailInput,
  ParentInput,
  VoucherSum,
} from '../../src/validate/reconcile';
import { parseReportWithDetail } from '../../src/tally/detail_parser';
import { parseVouchers, parseVoucherTypes } from '../../src/tally/voucher_parser';
import { affectsAccounts } from '../../src/extract/voucher_classify';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');

const d = (parent: string, line: string, amount: string | null): DetailInput =>
  ({ parentLabel: parent, lineLabel: line, rawAmount: amount, amount });
const sums = (o: Record<string, string>): Map<string, VoucherSum> =>
  new Map(Object.entries(o).map(([k, v]) => [k, { sum: v, entryCount: 1 }]));

/** Voucher sums built exactly as the database query does: posting vouchers, direct entries, dated in range. */
function dec2020Sums(from: string, to: string): Map<string, VoucherSum> {
  const parents = parseVoucherTypes(fx('voucher_types.xml'));
  const out = new Map<string, { c: bigint; n: number }>();
  for (const v of parseVouchers(fx('vouchers_dec2020_full.xml'))) {
    if (affectsAccounts(parents.get(v.voucherType) ?? null, v.isCancelled, v.isOptional) !== true) continue;
    if (v.date < from || v.date > to) continue;
    for (const e of v.entries) {
      if (e.baseAmount === null) continue;
      const neg = e.baseAmount.startsWith('-');
      const [i, f = ''] = (neg ? e.baseAmount.slice(1) : e.baseAmount).split('.');
      const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
      const cur = out.get(e.ledgerName) ?? { c: 0n, n: 0 };
      out.set(e.ledgerName, { c: cur.c + (neg ? -c : c), n: cur.n + 1 });
    }
  }
  const fmt = (c: bigint): string => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;
  return new Map([...out].map(([k, v]) => [k, { sum: fmt(v.c), entryCount: v.n }]));
}

// ── Real Dec 2020 data ───────────────────────────────────────────────────────

test('real Dec 2020: every P&L ledger equals the posting-voucher sums → CORROBORATED', () => {
  const parsed = parseReportWithDetail(fx('pl_explode_dec2020.xml'), 'PROFIT_AND_LOSS');
  const r = reconcileLedgers(
    parsed.details.map((x) => ({ parentLabel: x.parentLabel, lineLabel: x.lineLabel, rawAmount: x.rawAmount, amount: x.rawAmount })),
    parsed.summary.map((s) => ({ lineLabel: s.lineLabel, rawAmount: s.rawAmount })),
    dec2020Sums('2020-12-01', '2020-12-31'),
  );
  assert.equal(r.status, 'CORROBORATED');
  assert.equal(r.mismatched, 0);
  assert.equal(r.matched, 7);          // the 7 ledgers with an amount
  assert.equal(r.matchedEmpty, 18);    // blank on both sides
  // Tally's own parent total for Sales Accounts is off by 700.00 from its children; reported, not hidden.
  assert.deepEqual(r.parentDifferences.map((p) => [p.parent, p.difference]), [['Sales Accounts', '700.00']]);
  const rent = r.ledgers.find((l) => l.ledger === 'Rent')!;
  assert.deepEqual(rent.parents.sort(), ['Direct Expenses', 'Indirect Expenses']);
  assert.equal(rent.tallyAmount, '-50000.00');
});

test('real Dec 2020: counting the non-posting vouchers too would triple the sales ledgers (why they are excluded)', () => {
  const parents = parseVoucherTypes(fx('voucher_types.xml'));
  let withAll = 0n; let posting = 0n;
  const cents = (s: string): bigint => { const [i, f = ''] = s.split('.'); return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2)); };
  for (const v of parseVouchers(fx('vouchers_dec2020_full.xml'))) {
    for (const e of v.entries.filter((x) => x.ledgerName === 'Sales Exempt')) {
      withAll += cents(e.baseAmount!);
      if (affectsAccounts(parents.get(v.voucherType) ?? null, false, false)) posting += cents(e.baseAmount!);
    }
  }
  assert.equal(posting, 60200000n);       // 602,000.00, Tally's own figure
  assert.equal(withAll, 3n * posting);    // order + delivery note + invoice
});

test('real Dec 2020: the same ledgers against the WRONG range → DISCREPANCY (the wrong-period case)', () => {
  const parsed = parseReportWithDetail(fx('pl_explode_dec2020.xml'), 'PROFIT_AND_LOSS');
  const r = reconcileLedgers(
    parsed.details.map((x) => ({ parentLabel: x.parentLabel, lineLabel: x.lineLabel, rawAmount: x.rawAmount, amount: x.rawAmount })),
    [],
    dec2020Sums('2020-12-01', '2020-12-15'),   // as if Tally had served only half the month
  );
  assert.equal(r.status, 'DISCREPANCY');
  assert.ok(r.mismatched > 0);
});

// ── Rules ────────────────────────────────────────────────────────────────────

test('equal non-zero amounts → MATCH; a difference of one paisa → MISMATCH', () => {
  assert.equal(reconcileLedgers([d('G', 'A', '10.00')], [], sums({ A: '10.00' })).ledgers[0].result, 'MATCH');
  const r = reconcileLedgers([d('G', 'A', '10.00')], [], sums({ A: '10.01' }));
  assert.equal(r.ledgers[0].result, 'MISMATCH');
  assert.equal(r.status, 'DISCREPANCY');
});

test('blank in Tally with no vouchers → MATCH_EMPTY; blank in Tally but vouchers exist → MISMATCH (not zero)', () => {
  assert.equal(reconcileLedgers([d('G', 'A', null)], [], sums({})).ledgers[0].result, 'MATCH_EMPTY');
  assert.equal(reconcileLedgers([d('G', 'A', null)], [], sums({ A: '5.00' })).ledgers[0].result, 'MISMATCH');
  // vouchers that net to exactly zero are consistent with a blank line
  assert.equal(reconcileLedgers([d('G', 'A', null)], [], sums({ A: '0.00' })).ledgers[0].result, 'MATCH_EMPTY');
});

test('a genuine Tally zero against no vouchers matches, but is not corroboration', () => {
  const r = reconcileLedgers([d('G', 'A', '0.00')], [], sums({}));
  assert.equal(r.ledgers[0].result, 'MATCH');
  assert.equal(r.status, 'INSUFFICIENT');
});

test('only blanks → INSUFFICIENT, never CORROBORATED', () => {
  const r = reconcileLedgers([d('G', 'A', null), d('G', 'B', null)], [], sums({}));
  assert.equal(r.status, 'INSUFFICIENT');
  assert.match(r.note, /nothing was corroborated/);
});

test('sign matters: +x in Tally against -x in vouchers is a mismatch', () => {
  assert.equal(reconcileLedgers([d('G', 'A', '10.00')], [], sums({ A: '-10.00' })).status, 'DISCREPANCY');
});

test('same name under two groups is compared as one, once', () => {
  const r = reconcileLedgers([d('Direct', 'Rent', '-50000.00'), d('Indirect', 'Rent', null)], [], sums({ Rent: '-50000.00' }));
  assert.equal(r.ledgers.length, 1);
  assert.deepEqual(r.ledgers[0].parents, ['Direct', 'Indirect']);
  assert.equal(r.ledgers[0].result, 'MATCH');
  assert.equal(r.matched, 1);
});

test('exact cents: 0.10 + 0.20 equals 0.30 across two lines of one name', () => {
  const r = reconcileLedgers([d('A', 'X', '0.10'), d('B', 'X', '0.20')], [], sums({ X: '0.30' }));
  assert.equal(r.ledgers[0].result, 'MATCH');
});

test('parent totals are reported when they differ from their own children, and never "fixed"', () => {
  const r = reconcileLedgers(
    [d('Sales Accounts', 'S1', '60.00'), d('Sales Accounts', 'S2', '3.50'), d('Other', 'O', '1.00')],
    [{ lineLabel: 'Sales Accounts', rawAmount: '80.00' }, { lineLabel: 'Other', rawAmount: '1.00' }] as ParentInput[],
    sums({ S1: '60.00', S2: '3.50', O: '1.00' }),
  );
  assert.equal(r.status, 'CORROBORATED');
  assert.deepEqual(r.parentDifferences, [
    { parent: 'Sales Accounts', parentAmount: '80.00', childSum: '63.50', difference: '-16.50' },
  ]);
});

// ── Opening balances (real Venkateshwara Traders case: a full-year P&L whose ledgers ──────────────
// ── carry a non-zero Opening Balance, which Tally folds into the reported P&L amount) ──────────────

test('a ledger whose Tally amount includes a carried-in opening balance → MATCH once the opening balance is supplied', () => {
  // Real figures: Sales Export, FY2020-21. Tally amount is the closing balance (opening 30,00,000.00
  // Cr + the year's own 35,976.00 Cr of vouchers); without the opening balance this was a MISMATCH.
  const r = reconcileLedgers(
    [d('Sales Accounts', 'Sales Export', '3035976.00')], [],
    sums({ 'Sales Export': '35976.00' }),
    new Map([['Sales Export', '3000000.00']]),
  );
  assert.equal(r.ledgers[0].result, 'MATCH');
  assert.equal(r.ledgers[0].openingBalance, '3000000.00');
  assert.match(r.note, /opening balance/);
});

test('without an opening-balance map, behavior is byte-identical to before this feature existed', () => {
  const withNone = reconcileLedgers([d('G', 'A', '3035976.00')], [], sums({ A: '35976.00' }));
  const withNull = reconcileLedgers([d('G', 'A', '3035976.00')], [], sums({ A: '35976.00' }), null);
  assert.equal(withNone.ledgers[0].result, 'MISMATCH');
  assert.equal(withNull.ledgers[0].result, 'MISMATCH');
  assert.equal(withNone.ledgers[0].openingBalance, '0.00');
  assert.doesNotMatch(withNone.note, /opening balance/);
});

test('a ledger with zero voucher activity all year, entirely explained by its opening balance', () => {
  // Real figures: Salary Account — Tally amount equals the opening balance exactly, no vouchers at all.
  const r = reconcileLedgers(
    [d('Indirect Expenses', 'Salary Account', '-150000.00')], [],
    sums({}), // no posting-voucher entries this ledger at all
    new Map([['Salary Account', '-150000.00']]),
  );
  assert.equal(r.ledgers[0].result, 'MATCH');
  assert.equal(r.ledgers[0].voucherSum, '0.00');
});

test('a same-named ledger under two groups sums both groups\' opening balances too', () => {
  // Real figures: two distinct "Rent" ledgers (Direct Expenses: opening 0, Indirect Expenses: opening
  // -200000.00, no vouchers) — reconcileLedgers already combines the two detail lines into one row,
  // so their opening balances must combine too, or the comparison would be inconsistent.
  const r = reconcileLedgers(
    [d('Direct Expenses', 'Rent', '-800000.00'), d('Indirect Expenses', 'Rent', null)], [],
    sums({ Rent: '-600000.00' }),
    new Map([['Rent', '-200000.00']]),
  );
  assert.equal(r.ledgers.length, 1);
  assert.equal(r.ledgers[0].result, 'MATCH');
  assert.equal(r.ledgers[0].openingBalance, '-200000.00');
});

test('a genuine mismatch still reports MISMATCH even with a (wrong) opening balance supplied', () => {
  const r = reconcileLedgers([d('G', 'A', '100.00')], [], sums({ A: '50.00' }), new Map([['A', '10.00']]));
  assert.equal(r.ledgers[0].result, 'MISMATCH');
  assert.equal(r.status, 'DISCREPANCY');
});

test('a ledger blank in Tally (no activity this period) still MATCH_EMPTYs when an unrelated opening balance is also present', () => {
  // Real screenshot case: "Salary Account" etc. have no vouchers in this partial-year period,
  // so Tally shows no P&L line at all — regardless of the ledger's unrelated opening balance.
  const r = reconcileLedgers(
    [d('Indirect Expenses', 'Salary Account', null)], [],
    sums({}),
    new Map([['Salary Account', '150000.00']]),
  );
  assert.equal(r.ledgers[0].result, 'MATCH_EMPTY');
});

test('a ledger whose voucher sum alone already equals Tally\'s amount still MATCHes when an unrelated opening balance is also present', () => {
  // Real screenshot case: a partial-year P&L, "Sales" etc. — Tally's amount is pure period
  // movement, but the chart's Opening Balance column is non-zero for most ledgers. Requiring
  // opening + vouchers to equal Tally's amount falsely mismatched every one of them.
  const r = reconcileLedgers(
    [d('Sales Accounts', 'Sales', '498258.40')], [],
    sums({ Sales: '498258.40' }),
    new Map([['Sales', '7590910.00']]),
  );
  assert.equal(r.ledgers[0].result, 'MATCH');
  assert.equal(r.ledgers[0].openingBalance, '7590910.00');
});

test('getChartOpeningBalances: no chart extraction linked to the snapshot → null, not an empty map', async () => {
  const { pool } = mockPool({ chartExt: [] });
  assert.equal(await getChartOpeningBalances(pool, 24, '2020-04-01'), null);
});

test('getChartOpeningBalances: linked chart extraction exists but its balance_from_date differs from the period\'s fromDate → null', async () => {
  // Real-world cause: Tally only reports a ledger's true configured Opening Balance when queried from
  // its books-beginning date; any other from-date legitimately reports 0, which must not be mistaken
  // for a real opening balance of 0 and must not be silently applied here.
  const { pool, queries } = mockPool({ chartExt: [{ id: 886, balance_from_date: '2020-12-01' }] });
  assert.equal(await getChartOpeningBalances(pool, 622, '2020-04-01'), null);
  // the chart_ledgers lookup must never run once the from-date check fails
  assert.ok(queries.every((q) => !q.text.includes('FROM chart_ledgers')));
});

test('getChartOpeningBalances: exact from-date match → opening balances by name, summed across duplicates', async () => {
  const { pool, queries } = mockPool({
    chartExt: [{ id: 886, balance_from_date: '2020-04-01' }],
    chartLedgers: [
      { name: 'Sales Export', s: '3000000.00' },
      { name: 'Rent', s: '-200000.00' }, // already summed across both "Rent" ledgers by the GROUP BY
    ],
  });
  const result = await getChartOpeningBalances(pool, 622, '2020-04-01');
  assert.equal(result?.chartExtractionId, 886);
  assert.deepEqual([...(result?.balances ?? [])], [['Sales Export', '3000000.00'], ['Rent', '-200000.00']]);
  const led = queries.find((q) => q.text.includes('FROM chart_ledgers'))!;
  assert.deepEqual(led.values, [886]);
});

test('getChartOpeningBalances: an FY-anchored correction rolls the anchor balance forward when a covering voucher extraction exists', async () => {
  const { pool, queries } = mockPool({
    chartExt: [{ id: 886, balance_from_date: '2020-04-02', fy_anchor_date: '2020-04-01', company_name: 'Venkateshwara Traders' }],
    chartLedgers: [{ name: 'Purchase', s: '-10000000.00' }],
    vx: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    sums: [{ ledger_name: 'Purchase', s: '-218738.00', n: '14' }],
  });
  const result = await getChartOpeningBalances(pool, 622, '2020-06-01');
  assert.equal(result?.chartExtractionId, 886);
  assert.deepEqual([...(result?.balances ?? [])], [['Purchase', '-10218738.00']]);
  const gapVxQuery = queries.find((q) => q.text.includes('FROM voucher_extractions vx'))!;
  assert.deepEqual(gapVxQuery.values, ['Venkateshwara Traders', '2020-04-01', '2020-05-31']);
  const gapSumQuery = queries.find((q) => q.text.includes('FROM voucher_ledger_entries'))!;
  assert.deepEqual(gapSumQuery.values, [207, '2020-04-01', '2020-05-31']);
});

test('getChartOpeningBalances: fromDate exactly at the FY anchor needs no gap — no voucher-coverage query at all', async () => {
  const { pool, queries } = mockPool({
    chartExt: [{ id: 886, balance_from_date: '2020-04-02', fy_anchor_date: '2020-04-01', company_name: 'Venkateshwara Traders' }],
    chartLedgers: [{ name: 'Purchase', s: '-10000000.00' }],
  });
  const result = await getChartOpeningBalances(pool, 622, '2020-04-01');
  assert.deepEqual([...(result?.balances ?? [])], [['Purchase', '-10000000.00']]);
  assert.ok(!queries.some((q) => q.text.includes('FROM voucher_extractions vx')));
});

test('getChartOpeningBalances: no voucher extraction covers the gap back to the FY anchor → abstain, never guess', async () => {
  const { pool } = mockPool({
    chartExt: [{ id: 886, balance_from_date: '2020-04-02', fy_anchor_date: '2020-04-01', company_name: 'Venkateshwara Traders' }],
    chartLedgers: [{ name: 'Purchase', s: '-10000000.00' }],
    vx: [],
  });
  assert.equal(await getChartOpeningBalances(pool, 622, '2020-06-01'), null);
});

test('getChartOpeningBalances: fromDate matching the chart\'s OWN balance_from_date is not enough — that window itself must be FY-anchored too', async () => {
  // Real bug this guards against: a chart extracted from 2-May (not the true FY start) is requested
  // with fromDate === '2020-05-02' (the report's own period, equal to the chart's own balance_from_date
  // exactly) — matching alone must never be mistaken for "this window is correct."
  const { pool, queries } = mockPool({
    chartExt: [{ id: 886, balance_from_date: '2020-05-02', fy_anchor_date: '2020-04-01', company_name: 'Venkateshwara Traders' }],
    chartLedgers: [{ name: 'Purchase', s: '-10000000.00' }],
    vx: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    sums: [{ ledger_name: 'Purchase', s: '-222641.00', n: '14' }],
  });
  const result = await getChartOpeningBalances(pool, 622, '2020-05-02');
  assert.deepEqual([...(result?.balances ?? [])], [['Purchase', '-10222641.00']]);
  const gapVxQuery = queries.find((q) => q.text.includes('FROM voucher_extractions vx'))!;
  assert.deepEqual(gapVxQuery.values, ['Venkateshwara Traders', '2020-04-01', '2020-05-01']);
});

test('getChartOpeningBalances: a fromDate before the FY anchor never applies the correction — nothing to roll forward from', async () => {
  const { pool } = mockPool({
    chartExt: [{ id: 886, balance_from_date: '2020-04-02', fy_anchor_date: '2020-06-01', company_name: 'Venkateshwara Traders' }],
    chartLedgers: [{ name: 'Purchase', s: '-500.00' }],
  });
  // fromDate differs from both balance_from_date (so the exact-match fast path doesn't apply) and is
  // before fy_anchor_date (so there is nothing to roll forward from).
  assert.equal(await getChartOpeningBalances(pool, 622, '2020-05-01'), null);
});

test('reconcileSnapshot/reconcileReport: opening balances flow through end to end when the from-date matches', async () => {
  const { pool } = mockPool({
    snap: [{ id: 622 }],
    vx: [{ id: 207, period_check: 'ALL_WITHIN_REQUESTED' }],
    det: [{ parent_label: 'Sales Accounts', line_label: 'Sales Export', raw_amount: '3035976.00', amount: '3035976.00' }],
    par: [],
    sums: [{ ledger_name: 'Sales Export', s: '35976.00', n: '3' }],
    used: [{ n: '399' }],
    chartExt: [{ id: 886, balance_from_date: '2020-04-01' }],
    chartLedgers: [{ name: 'Sales Export', s: '3000000.00' }],
  });
  const r = await reconcileReport(pool, 'Venkateshwara Traders', '2020-04-01', '2021-03-31');
  assert.equal(r.status, 'CORROBORATED');
  assert.equal(r.openingBalanceChartExtractionId, 886);
  assert.equal(r.ledgers[0].openingBalance, '3000000.00');
});

test('reconcileSnapshot/reconcileReport: no linked chart extraction → openingBalanceChartExtractionId is null, old behavior unchanged', async () => {
  const { pool } = mockPool({
    snap: [{ id: 24 }],
    vx: [{ id: 3, period_check: 'WIDER_THAN_REQUESTED' }],
    det: [{ parent_label: 'Sales Accounts', line_label: 'Sales', raw_amount: '27910.00', amount: '27910.00' }],
    par: [{ line_label: 'Sales Accounts', raw_amount: '27910.00' }],
    sums: [{ ledger_name: 'Sales', s: '27910.00', n: '3' }],
    used: [{ n: '25' }],
  });
  const r = await reconcileReport(pool, 'Co', '2021-01-01', '2021-01-31');
  assert.equal(r.openingBalanceChartExtractionId, null);
  assert.equal(r.ledgers[0].openingBalance, '0.00');
});

// ── Database side ────────────────────────────────────────────────────────────

type Rows = Record<string, unknown>[];
function mockPool(o: { snap?: Rows; vx?: Rows; det?: Rows; par?: Rows; sums?: Rows; used?: Rows; chartExt?: Rows; chartLedgers?: Rows }) {
  const queries: { text: string; values?: unknown[] }[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    let rows: Rows = [];
    if (text.includes('FROM chart_extractions ce')) rows = o.chartExt ?? [];
    else if (text.includes('FROM chart_ledgers')) rows = o.chartLedgers ?? [];
    else if (text.includes('FROM report_snapshots rs')) rows = o.snap ?? [];
    else if (text.includes('FROM voucher_extractions vx')) rows = o.vx ?? [];
    else if (text.includes('FROM report_detail_lines')) rows = o.det ?? [];
    else if (text.includes('FROM report_lines')) rows = o.par ?? [];
    else if (text.includes('FROM voucher_ledger_entries')) rows = o.sums ?? [];
    else if (text.includes('FROM vouchers')) rows = o.used ?? [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  return { pool: { query } as unknown as Pool, queries };
}

test('reconcileReport: missing snapshot or voucher extraction → ReconcileInputError that says what to run', async () => {
  await assert.rejects(
    () => reconcileReport(mockPool({}).pool, 'Co', '2021-01-01', '2021-01-31'),
    (e: Error) => e instanceof ReconcileInputError && /extract -- --report pl --detail yes/.test(e.message),
  );
  await assert.rejects(
    () => reconcileReport(mockPool({ snap: [{ id: 1 }] }).pool, 'Co', '2021-01-01', '2021-01-31'),
    (e: Error) => e instanceof ReconcileInputError && /extract-vouchers/.test(e.message),
  );
});

test('reconcileReport: only posting vouchers dated inside the range are summed; stored amounts are never changed', async () => {
  const { pool, queries } = mockPool({
    snap: [{ id: 24 }], vx: [{ id: 3, period_check: 'WIDER_THAN_REQUESTED' }],
    det: [{ parent_label: 'Sales Accounts', line_label: 'Sales', raw_amount: '27910.00', amount: '27910.00' }],
    par: [{ line_label: 'Sales Accounts', raw_amount: '27910.00' }],
    sums: [{ ledger_name: 'Sales', s: '27910.00', n: '3' }],
    used: [{ n: '25' }],
  });
  const r = await reconcileReport(pool, 'Co', '2021-01-01', '2021-01-31');
  assert.equal(r.status, 'CORROBORATED');
  assert.deepEqual([r.snapshotId, r.voucherExtractionId, r.vouchersUsed, r.voucherPeriodCheck], [24, 3, 25, 'WIDER_THAN_REQUESTED']);
  const sumQuery = queries.find((q) => q.text.includes('FROM voucher_ledger_entries'))!;
  assert.match(sumQuery.text, /v\.affects_accounts = TRUE/);
  assert.match(sumQuery.text, /v\.voucher_date BETWEEN \$2 AND \$3/);
  assert.deepEqual(sumQuery.values, [3, '2021-01-01', '2021-01-31']);
  // read-only
  assert.ok(queries.every((q) => /^\s*SELECT/i.test(q.text)));
});

test('reconcileReport: the voucher extraction must cover the whole range', async () => {
  const { pool, queries } = mockPool({ snap: [{ id: 24 }] });
  await assert.rejects(() => reconcileReport(pool, 'Co', '2021-02-01', '2021-02-28'), ReconcileInputError);
  const vq = queries.find((q) => q.text.includes('FROM voucher_extractions vx'))!;
  assert.match(vq.text, /vx\.from_date <= \$2 AND vx\.to_date >= \$3/);
  assert.match(vq.text, /vx\.status = 'OK'/);
});

// ── Reconciliation on the real single-day response (1 Jan 2021) ──────────────

test('1 Jan 2021: the ledger lines corroborate (Rent) while the Sales total still shows a gap that is reported', () => {
  const p = parseReportWithDetail(fx('pl_explode_2021-01-01.xml'), 'PROFIT_AND_LOSS');
  const r = reconcileLedgers(
    p.details.map((x) => ({ parentLabel: x.parentLabel, lineLabel: x.lineLabel, rawAmount: x.rawAmount, amount: x.rawAmount })),
    p.summary.map((s) => ({ lineLabel: s.lineLabel, rawAmount: s.rawAmount })),
    sums({ Rent: '-50000.00' }),     // the posting Journal of 1 Jan: Tally's Rent line is -50,000.00 too
  );
  assert.equal(r.status, 'CORROBORATED');  // every ledger line agrees with the vouchers...
  assert.equal(r.mismatched, 0);
  const sa = r.parentDifferences.find((d) => d.parent === 'Sales Accounts')!;
  // ...yet Tally's Sales Accounts total is -268.00 over ten blank ledger lines: a stock-only voucher
  // (Rejections In) that has no ledger entries. CORROBORATED therefore never speaks for parent totals.
  assert.deepEqual([sa.parentAmount, sa.childSum, sa.difference], ['-268.00', '0.00', '268.00']);
});

test('reconcileReport reports non-posting vouchers in the range, unknown types and unbalanced vouchers', async () => {
  const queries: { text: string; values?: unknown[] }[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    let rows: Record<string, unknown>[] = [];
    if (text.includes('FROM report_snapshots rs')) rows = [{ id: 9 }];
    else if (text.includes('FROM voucher_extractions vx')) rows = [{ id: 4, period_check: 'ALL_WITHIN_REQUESTED' }];
    else if (text.includes('FROM report_detail_lines')) rows = [{ parent_label: 'Sales Accounts', line_label: 'Sales', raw_amount: '1.00', amount: '1.00' }];
    else if (text.includes('FROM report_lines')) rows = [{ line_label: 'Sales Accounts', raw_amount: '1.00' }];
    else if (text.includes('FROM voucher_ledger_entries')) rows = [{ ledger_name: 'Sales', s: '1.00', n: '1' }];
    else if (text.includes('GROUP BY voucher_type')) rows = [{ voucher_type: 'Delivery Note', n: '8' }, { voucher_type: 'Rejections In', n: '1' }];
    else if (text.includes('FILTER (WHERE affects_accounts IS NULL)')) rows = [{ unknown: '2', unbalanced: '1' }];
    else if (text.includes('FROM vouchers')) rows = [{ n: '25' }];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const r = await reconcileReport({ query } as unknown as Pool, 'Co', '2021-01-01', '2021-01-31');
  assert.deepEqual(r.nonPostingInRange, [{ voucherType: 'Delivery Note', count: 8 }, { voucherType: 'Rejections In', count: 1 }]);
  assert.equal(r.unknownTypeInRange, 2);
  assert.equal(r.unbalancedInRange, 1);
  assert.ok(queries.every((q) => /^\s*SELECT/i.test(q.text)));   // read-only
  const np = queries.find((q) => q.text.includes('GROUP BY voucher_type'))!;
  assert.match(np.text, /affects_accounts = FALSE/);
  assert.deepEqual(np.values, [4, '2021-01-01', '2021-01-31']);
});

// ── getStoredVoucherEntriesByGuid (for src/validate/voucher_diff.ts) ─────────

test('getStoredVoucherEntriesByGuid: same filter as getPnlLedgerVouchers, keyed and grouped by GUID', async () => {
  const queries: { text: string; values?: unknown[] }[] = [];
  const rows = [
    { guid: 'g-1', voucher_date: '2021-01-05', voucher_type: 'Payment', voucher_number: '12', s: '50000.00' },
    { guid: 'g-2', voucher_date: '2021-01-18', voucher_type: 'Payment', voucher_number: '15', s: '40000.00' },
  ];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const result = await getStoredVoucherEntriesByGuid(
    { query } as unknown as Pool, 12, 'Rent', '2021-01-01', '2021-01-31',
  );
  assert.equal(result.size, 2);
  assert.deepEqual(result.get('g-1'), {
    guid: 'g-1', voucherDate: '2021-01-05', voucherType: 'Payment', voucherNumber: '12', amount: '50000.00',
  });
  assert.deepEqual(result.get('g-2'), {
    guid: 'g-2', voucherDate: '2021-01-18', voucherType: 'Payment', voucherNumber: '15', amount: '40000.00',
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0].text, /v\.affects_accounts = TRUE/);
  assert.match(queries[0].text, /e\.ledger_name = \$4/);
  assert.match(queries[0].text, /GROUP BY v\.guid/);
  assert.deepEqual(queries[0].values, [12, '2021-01-01', '2021-01-31', 'Rent']);
});

test('getStoredVoucherEntriesByGuid: no matching entries → empty map, not an error', async () => {
  const query = async () => ({ rows: [], rowCount: 0, command: '', oid: 0, fields: [] });
  const result = await getStoredVoucherEntriesByGuid(
    { query } as unknown as Pool, 12, 'Nonexistent Ledger', '2021-01-01', '2021-01-31',
  );
  assert.equal(result.size, 0);
});
