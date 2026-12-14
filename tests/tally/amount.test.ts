import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidAmount, toPlainDecimal } from '../../src/tally/amount';

test('isValidAmount: plain, signed, zero and fractional amounts', () => {
  for (const ok of ['0', '0.00', '-0.00', '5', '-5', '15828135.60', '-20580889.95', '  42.50  ']) {
    assert.equal(isValidAmount(ok), true, ok);
  }
});

test('isValidAmount: western and Indian thousands grouping are valid numbers', () => {
  for (const ok of ['1,234.00', '-9,876.00', '1,234,567.89', '12,34,567.50', '-1,00,000.00', '999,999']) {
    assert.equal(isValidAmount(ok), true, ok);
  }
});

test('isValidAmount: genuinely malformed amounts are rejected', () => {
  for (const bad of [
    '', 'abc', '12abc', '1,23', '1,2345', '1,234,56', '12,34,56', ',123', '1,,234',
    '(5.00)', '1.2.3', '.5', '5.', '+5', '--5', '5 Dr', '1 234.00', 'NaN', '1e3',
  ]) {
    assert.equal(isValidAmount(bad), false, JSON.stringify(bad));
  }
});

test('toPlainDecimal: removes whitespace and separators, keeps sign and decimals', () => {
  assert.equal(toPlainDecimal('1,234.00'), '1234.00');
  assert.equal(toPlainDecimal(' -12,34,567.50 '), '-1234567.50');
  assert.equal(toPlainDecimal('0.00'), '0.00');
  assert.equal(toPlainDecimal('-5'), '-5');
});

// ── Fit in NUMERIC(20,2) without rounding ────────────────────────────────────

import { amountStorageProblem } from '../../src/tally/amount';

test('amountStorageProblem: 2dp, whole, negative and zero-padded amounts fit', () => {
  for (const ok of ['0', '5', '-5.1', '1,234.00', '5.000', '-12,34,567.50', '123456789012345678.99']) {
    assert.equal(amountStorageProblem(ok), null, ok);
  }
});

test('amountStorageProblem: would-be-rounded and oversized amounts are reported', () => {
  assert.match(amountStorageProblem('1.005')!, /decimal places/);
  assert.match(amountStorageProblem('-0.001')!, /decimal places/);
  assert.match(amountStorageProblem('1234567890123456789.00')!, /integer digits/);
});

// ── Foreign-currency amounts ─────────────────────────────────────────────────
// vouchers_forex_jan2021.xml: the four foreign-currency vouchers of 4 Jan 2021
// cut from a real response. Tally could not encode the currency symbols, so
// they arrive as U+FFFD and '?' — the numbers are intact.

import { parseForexBase } from '../../src/tally/amount';

test('parseForexBase: the base-currency amount after "=", sign kept', () => {
  assert.equal(parseForexBase('�209.49 @ ? 79.9982/� = ? 16758.82'), '16758.82');
  assert.equal(parseForexBase('-�209.49 @ ? 79.9982/� = -? 16758.82'), '-16758.82');
  assert.equal(parseForexBase('�149.90 @ ? 80/� = ? 11992.00'), '11992.00');   // integer rate
  assert.equal(parseForexBase('EUR 7.50 @ INR 79.9467/EUR = INR 599.60'), '599.60');       // symbols as text
  assert.equal(parseForexBase('$1,000.00 @ Rs 80/$ = Rs 80,000.00'), '80000.00');          // separators
  assert.equal(parseForexBase('-$1,000.00 @ Rs 80/$ = -Rs 80,000.00'), '-80000.00');
  assert.equal(parseForexBase('  €2.00 @ ₹ 80.5/€ = ₹ 161.00  '), '161.00');
});

test('parseForexBase: only that exact shape is accepted', () => {
  for (const bad of [
    '', '123.45', '-5', 'abc', '12 @ 3', '12 @ 3/x', '12 = 3', '�1.00 @ ? 80/� = ?',
    '�1.00 @ ? 80/� = ? 1x0.00', '�1.00 @ ? 80/� = ? 1.2.3',
    '�1.00 @ ? 80/� = ? 1.005',          // would need rounding in NUMERIC(20,2)
    '�1.00 @ ? 80/� = ? 80.00 extra',
  ]) {
    assert.equal(parseForexBase(bad), null, JSON.stringify(bad));
  }
});
