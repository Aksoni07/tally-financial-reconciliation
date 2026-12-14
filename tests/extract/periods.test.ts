import test from 'node:test';
import assert from 'node:assert/strict';
import { getThisMonth, getLastMonth, fromExplicitDates, toTallyDate } from '../../src/extract/periods';

// Fixed reference date: 2024-10-23 (mid-month, not first/last day)
const OCT_23 = new Date(2024, 9, 23); // month is 0-indexed

// ── getThisMonth ──────────────────────────────────────────────────────────────

test('getThisMonth: fromDate is first of month', () => {
  const p = getThisMonth(OCT_23);
  assert.equal(p.fromDate, '2024-10-01');
});

test('getThisMonth: toDate is last of month', () => {
  const p = getThisMonth(OCT_23);
  assert.equal(p.toDate, '2024-10-31');
});

test('getThisMonth: Tally dates strip dashes', () => {
  const p = getThisMonth(OCT_23);
  assert.equal(p.fromDateTally, '20241001');
  assert.equal(p.toDateTally,   '20241031');
});

test('getThisMonth: label contains month identifier', () => {
  const p = getThisMonth(OCT_23);
  assert.ok(p.label.includes('2024-10'), `label "${p.label}" should contain "2024-10"`);
});

test('getThisMonth: February in a leap year has 29 days', () => {
  const leapFeb = new Date(2024, 1, 15); // 2024 is a leap year
  const p = getThisMonth(leapFeb);
  assert.equal(p.fromDate, '2024-02-01');
  assert.equal(p.toDate,   '2024-02-29');
});

test('getThisMonth: February in a non-leap year has 28 days', () => {
  const nonLeapFeb = new Date(2023, 1, 10);
  const p = getThisMonth(nonLeapFeb);
  assert.equal(p.fromDate, '2023-02-01');
  assert.equal(p.toDate,   '2023-02-28');
});

test('getThisMonth: called on first day of month → full month returned', () => {
  const firstOfOct = new Date(2024, 9, 1); // October 1
  const p = getThisMonth(firstOfOct);
  assert.equal(p.fromDate, '2024-10-01');
  assert.equal(p.toDate,   '2024-10-31');
});

test('getThisMonth: called on last day of month → full month returned', () => {
  const lastOfOct = new Date(2024, 9, 31); // October 31
  const p = getThisMonth(lastOfOct);
  assert.equal(p.fromDate, '2024-10-01');
  assert.equal(p.toDate,   '2024-10-31');
});

test('getThisMonth: December → toDate is 2024-12-31 (no year overflow)', () => {
  const dec = new Date(2024, 11, 15);
  const p = getThisMonth(dec);
  assert.equal(p.fromDate, '2024-12-01');
  assert.equal(p.toDate,   '2024-12-31');
});

// ── getLastMonth ──────────────────────────────────────────────────────────────

test('getLastMonth: fromDate is first of previous month', () => {
  const p = getLastMonth(OCT_23);
  assert.equal(p.fromDate, '2024-09-01');
});

test('getLastMonth: toDate is last of previous month', () => {
  const p = getLastMonth(OCT_23);
  assert.equal(p.toDate, '2024-09-30');
});

test('getLastMonth: Tally dates strip dashes', () => {
  const p = getLastMonth(OCT_23);
  assert.equal(p.fromDateTally, '20240901');
  assert.equal(p.toDateTally,   '20240930');
});

test('getLastMonth: January wraps back to December of previous year', () => {
  const jan = new Date(2024, 0, 15); // January 2024
  const p = getLastMonth(jan);
  assert.equal(p.fromDate, '2023-12-01');
  assert.equal(p.toDate,   '2023-12-31');
  assert.ok(p.label.includes('2023-12'));
});

test('getLastMonth: label contains previous month identifier', () => {
  const p = getLastMonth(OCT_23);
  assert.ok(p.label.includes('2024-09'), `label "${p.label}" should contain "2024-09"`);
});

test('getLastMonth: March in a leap year → February ends on the 29th', () => {
  const mar2024 = new Date(2024, 2, 15); // March 2024; 2024 is a leap year
  const p = getLastMonth(mar2024);
  assert.equal(p.fromDate, '2024-02-01');
  assert.equal(p.toDate,   '2024-02-29');
  assert.ok(p.label.includes('2024-02'));
});

test('getLastMonth: March in a non-leap year → February ends on the 28th', () => {
  const mar2023 = new Date(2023, 2, 15); // March 2023; 2023 is not a leap year
  const p = getLastMonth(mar2023);
  assert.equal(p.fromDate, '2023-02-01');
  assert.equal(p.toDate,   '2023-02-28');
});

test('getLastMonth: December → November has 30 days', () => {
  const dec = new Date(2024, 11, 10);
  const p = getLastMonth(dec);
  assert.equal(p.fromDate, '2024-11-01');
  assert.equal(p.toDate,   '2024-11-30');
  assert.ok(p.label.includes('2024-11'));
});

test('getLastMonth: called on first day of month → correct previous month', () => {
  const firstOfOct = new Date(2024, 9, 1); // October 1
  const p = getLastMonth(firstOfOct);
  assert.equal(p.fromDate, '2024-09-01');
  assert.equal(p.toDate,   '2024-09-30');
});

// ── fromExplicitDates ─────────────────────────────────────────────────────────

test('fromExplicitDates: correct dates are returned unchanged', () => {
  const p = fromExplicitDates('2024-04-01', '2025-03-31');
  assert.equal(p.fromDate, '2024-04-01');
  assert.equal(p.toDate,   '2025-03-31');
});

test('fromExplicitDates: Tally dates strip dashes', () => {
  const p = fromExplicitDates('2024-04-01', '2025-03-31');
  assert.equal(p.fromDateTally, '20240401');
  assert.equal(p.toDateTally,   '20250331');
});

test('fromExplicitDates: label contains both dates', () => {
  const p = fromExplicitDates('2024-04-01', '2025-03-31');
  assert.ok(p.label.includes('2024-04-01'));
  assert.ok(p.label.includes('2025-03-31'));
});

test('fromExplicitDates: same from and to date is valid', () => {
  const p = fromExplicitDates('2024-10-01', '2024-10-01');
  assert.equal(p.fromDate, '2024-10-01');
  assert.equal(p.toDate,   '2024-10-01');
});

test('fromExplicitDates: throws on malformed fromDate', () => {
  assert.throws(
    () => fromExplicitDates('01-04-2024', '2025-03-31'),
    { message: /from-date/ },
  );
});

test('fromExplicitDates: throws on malformed toDate', () => {
  assert.throws(
    () => fromExplicitDates('2024-04-01', '31/03/2025'),
    { message: /to-date/ },
  );
});

test('fromExplicitDates: throws when fromDate is after toDate', () => {
  assert.throws(
    () => fromExplicitDates('2025-03-31', '2024-04-01'),
    { message: /after/ },
  );
});

test('fromExplicitDates: throws on Feb 30 in a leap year (day does not exist)', () => {
  // V8 Date.parse overflows '2024-02-30' to March 1 instead of returning NaN.
  // The round-trip guard must detect and reject this.
  assert.throws(
    () => fromExplicitDates('2024-02-30', '2024-03-01'),
    { message: /not a valid date/ },
  );
});

test('fromExplicitDates: throws on Sep 31 (September has 30 days)', () => {
  assert.throws(
    () => fromExplicitDates('2024-09-31', '2024-10-01'),
    { message: /not a valid date/ },
  );
});

test('fromExplicitDates: throws on Feb 29 in a non-leap year', () => {
  // 2023 is not a leap year; Feb 29 overflows to March 1.
  assert.throws(
    () => fromExplicitDates('2023-02-29', '2023-03-01'),
    { message: /not a valid date/ },
  );
});

test('fromExplicitDates: Feb 29 in a leap year is valid', () => {
  // 2024 is a leap year; Feb 29 exists.
  const p = fromExplicitDates('2024-02-29', '2024-03-01');
  assert.equal(p.fromDate, '2024-02-29');
  assert.equal(p.toDate,   '2024-03-01');
});

// ── toTallyDate ───────────────────────────────────────────────────────────────

test('toTallyDate: strips dashes', () => {
  assert.equal(toTallyDate('2024-04-01'), '20240401');
});

test('toTallyDate: already-stripped string is unchanged', () => {
  assert.equal(toTallyDate('20240401'), '20240401');
});

// ── Reporting periods for the 25 October 2026 audit date ──────────────────────
// These pin calendar arithmetic only.

import { buildReportRequest, REPORT_ID_PROFIT_AND_LOSS } from '../../src/tally/requests';

const OCT_25_2026 = new Date(2026, 9, 25);

test('This Month on 2026-10-25 is the full calendar month 2026-10-01..2026-10-31', () => {
  const p = getThisMonth(OCT_25_2026);
  assert.equal(p.fromDate, '2026-10-01');
  assert.equal(p.toDate,   '2026-10-31');
  assert.equal(p.fromDateTally, '20261001');
  assert.equal(p.toDateTally,   '20261031');
});

test('Last Month on 2026-10-25 is 2026-09-01..2026-09-30', () => {
  const p = getLastMonth(OCT_25_2026);
  assert.equal(p.fromDate, '2026-09-01');
  assert.equal(p.toDate,   '2026-09-30');
  assert.equal(p.toDateTally, '20260930');
});

test('outgoing XML carries exactly the requested dates for Oct and Sep 2026', () => {
  for (const p of [getThisMonth(OCT_25_2026), getLastMonth(OCT_25_2026)]) {
    const xml = buildReportRequest(REPORT_ID_PROFIT_AND_LOSS, p.fromDateTally, p.toDateTally);
    assert.ok(xml.includes(`<SVFROMDATE type="Date">${p.fromDateTally}</SVFROMDATE>`));
    assert.ok(xml.includes(`<SVTODATE type="Date">${p.toDateTally}</SVTODATE>`));
  }
});

test('historical month with usable data: 2020-12-01..2020-12-31 passes through unchanged', () => {
  const p = fromExplicitDates('2020-12-01', '2020-12-31');
  assert.equal(p.fromDateTally, '20201201');
  assert.equal(p.toDateTally,   '20201231');
});

test('every 30-day month end is a valid calendar range', () => {
  for (const [m, d] of [['04', '30'], ['06', '30'], ['09', '30'], ['11', '30']]) {
    const p = fromExplicitDates(`2021-${m}-01`, `2021-${m}-${d}`);
    assert.equal(p.toDate, `2021-${m}-${d}`);
  }
  assert.throws(() => fromExplicitDates('2021-04-01', '2021-04-31'));
});

test('February: 28 days in 2021, 29 in 2024, both accepted; invalid days rejected', () => {
  assert.equal(fromExplicitDates('2021-02-01', '2021-02-28').toDate, '2021-02-28');
  assert.equal(fromExplicitDates('2024-02-01', '2024-02-29').toDate, '2024-02-29');
  assert.throws(() => fromExplicitDates('2021-02-01', '2021-02-29'));
  assert.equal(getLastMonth(new Date(2021, 2, 15)).toDate, '2021-02-28');
  assert.equal(getLastMonth(new Date(2024, 2, 15)).toDate, '2024-02-29');
});

test('February month-end ranges stay valid', () => {
  const feb = fromExplicitDates('2021-02-01', '2021-02-28');
  assert.equal(feb.fromDate, '2021-02-01');
  assert.equal(feb.toDate,   '2021-02-28');
});

test('a full financial year is a valid range', () => {
  const fy = fromExplicitDates('2020-04-01', '2021-03-31');
  assert.equal(fy.label, '2020-04-01 to 2021-03-31');
});
