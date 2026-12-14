import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseVouchers, parseVoucherTypes, RawVoucher } from '../../src/tally/voucher_parser';
import {
  affectsAccounts,
  entriesBalance,
  assessVoucherPeriod,
  POSTING_PARENT_TYPES,
} from '../../src/extract/voucher_classify';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');

const v = (date: string, amounts: (string | null)[] = []): RawVoucher => ({
  guid: `g-${date}-${Math.random()}`, masterId: null, date, voucherType: 'Journal',
  voucherNumber: null, narration: null, isCancelled: false, isOptional: false,
  entries: amounts.map((a, i) => ({
    entryOrder: i + 1, ledgerName: `L${i}`, rawLedgerName: `L${i}`, rawAmount: a, baseAmount: a, isForeign: false, isDeemedPositive: null,
  })),
  inventoryEntries: [],
});

// ── Posting vs non-posting ───────────────────────────────────────────────────

test('affectsAccounts: posting parents post; orders, notes and stock vouchers do not', () => {
  for (const p of POSTING_PARENT_TYPES) assert.equal(affectsAccounts(p, false, false), true, p);
  for (const p of ['Sales Order', 'Purchase Order', 'Delivery Note', 'Receipt Note', 'Rejections In',
    'Rejections Out', 'Physical Stock', 'Stock Journal', 'Material In', 'Material Out',
    'Memorandum', 'Reversing Journal', 'Attendance', 'Job Work In Order', 'Job Work Out Order']) {
    assert.equal(affectsAccounts(p, false, false), false, p);
  }
});

test('affectsAccounts: cancelled or optional vouchers never post; unknown parent is null', () => {
  assert.equal(affectsAccounts('Sales', true, false), false);
  assert.equal(affectsAccounts('Sales', false, true), false);
  assert.equal(affectsAccounts(null, false, false), null);
  assert.equal(affectsAccounts(null, true, false), null); // unknown stays unknown, not guessed
});

test('real Dec 2020 data: 21 posting and 21 non-posting vouchers (7 order/delivery/stock types)', () => {
  const parents = parseVoucherTypes(fx('voucher_types.xml'));
  const vs = parseVouchers(fx('vouchers_dec2020_full.xml'));
  const cls = vs.map((x) => affectsAccounts(parents.get(x.voucherType) ?? null, x.isCancelled, x.isOptional));
  assert.equal(cls.filter((c) => c === true).length, 21);
  assert.equal(cls.filter((c) => c === false).length, 21);
  assert.equal(cls.filter((c) => c === null).length, 0);
  const nonPosting = new Set(vs.filter((_, i) => cls[i] === false).map((x) => x.voucherType));
  assert.deepEqual([...nonPosting].sort(), ['Delivery Note', 'Physical Stock', 'Purchase Order',
    'Receipt Note', 'Rejections In', 'Rejections Out', 'Sales Order']);
});

// ── Double entry ─────────────────────────────────────────────────────────────

test('entriesBalance: exact cents — 0.10 + 0.20 − 0.30 is exactly zero', () => {
  assert.equal(entriesBalance(v('2020-12-01', ['0.10', '0.20', '-0.30'])), true);
  assert.equal(entriesBalance(v('2020-12-01', ['0.10', '0.20', '-0.31'])), false);
  assert.equal(entriesBalance(v('2020-12-01', ['-1,000.50', '1000.50'])), true);
  assert.equal(entriesBalance(v('2020-12-01', ['5.00', null])), false); // a blank amount is not zero
});

test('entriesBalance: all 42 real Dec 2020 vouchers balance', () => {
  assert.ok(parseVouchers(fx('vouchers_dec2020_full.xml')).every(entriesBalance));
});

// ── What the voucher dates prove about the period ────────────────────────────

test('assessVoucherPeriod: all returned dates inside → ALL_WITHIN_REQUESTED', () => {
  const r = assessVoucherPeriod([v('2020-12-01'), v('2020-12-31')], '2020-12-01', '2020-12-31');
  assert.equal(r.periodCheck, 'ALL_WITHIN_REQUESTED');
  assert.deepEqual([r.total, r.inRange, r.outside], [2, 2, 0]);
  assert.match(r.periodNote, /All 2 vouchers are dated inside the requested range/);
});

test('assessVoucherPeriod: actual out-of-range dates are reported → WIDER_THAN_REQUESTED', () => {
  const vs = [v('2021-02-01'), v('2021-02-27'), v('2021-03-01'), v('2021-03-31')];
  const r = assessVoucherPeriod(vs, '2021-02-01', '2021-02-28');
  assert.equal(r.periodCheck, 'WIDER_THAN_REQUESTED');
  assert.deepEqual([r.total, r.inRange, r.outside], [4, 2, 2]);
  assert.deepEqual([r.observedFrom, r.observedTo], ['2021-02-01', '2021-03-31']);
  assert.match(r.periodNote, /2 of 4 vouchers are dated outside the requested range/);
});

test('assessVoucherPeriod: a voucher before the start also counts as outside', () => {
  assert.equal(assessVoucherPeriod([v('2020-11-30'), v('2020-12-02')], '2020-12-01', '2020-12-31').outside, 1);
});

test('assessVoucherPeriod: no vouchers → EMPTY', () => {
  const r = assessVoucherPeriod([], '2020-12-01', '2020-12-31');
  assert.equal(r.periodCheck, 'EMPTY');
  assert.deepEqual([r.observedFrom, r.observedTo], [null, null]);
});

test('assessVoucherPeriod never yields a "verified" state', () => {
  for (const vs of [[], [v('2020-12-05')], [v('2020-11-05')]]) {
    assert.ok(!/verified/i.test(assessVoucherPeriod(vs, '2020-12-01', '2020-12-31').periodCheck.replace(/UN/gi, '')));
  }
});
