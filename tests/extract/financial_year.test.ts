import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceSheetActivityPeriod } from '../../src/extract/financial_year';

test('uses the Tally financial-year start for an as-of date inside that year', () => {
  const period = balanceSheetActivityPeriod('2026-12-31', '2026-04-01', '2025-04-01');
  assert.equal(period.fromDate, '2026-04-01');
  assert.equal(period.toDate, '2026-12-31');
});

test('finds the preceding financial-year start for an as-of date before the fiscal start', () => {
  const period = balanceSheetActivityPeriod('2027-02-28', '2026-04-01', '2020-04-01');
  assert.equal(period.fromDate, '2026-04-01');
  assert.equal(period.toDate, '2027-02-28');
});

test('caps voucher activity at BooksFrom when the company books start mid-year', () => {
  const period = balanceSheetActivityPeriod('2026-12-31', '2026-04-01', '2026-07-15');
  assert.equal(period.fromDate, '2026-07-15');
  assert.equal(period.toDate, '2026-12-31');
});

test('rejects an as-of date before the company books begin', () => {
  assert.throws(
    () => balanceSheetActivityPeriod('2026-06-30', '2026-04-01', '2026-07-01'),
    /after the Balance Sheet date/,
  );
});
