/**
 * Tests for src/extract/chart_group_match.ts — the deterministic,
 * never-fabricate GROUP matching algorithm (Phase B2.1).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchSummaryLines, MatchCandidateGroup } from '../../src/extract/chart_group_match';

function group(id: number, guid: string, name: string): MatchCandidateGroup {
  return { id, guid, name };
}

test('a non-group-total summary line (Tally subtotal) is NOT_ATTEMPTED, never matched or unmatched', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: 'Gross Profit b/f', isGroupTotal: false, amountField: 'BSSUBAMT' }],
    [group(1, 'g1', 'Gross Profit b/f')], // even if a same-named group existed, it must not be attempted
  );
  assert.deepEqual(out, [{
    lineOrder: 1, chartGroupId: null, matchStatus: 'NOT_ATTEMPTED',
    matchNote: 'not a group total line (Tally subtotal or a ledger-level line shown without EXPLODEFLAG)',
  }]);
});

test('a clean unique match: one name-candidate is MATCHED, no note needed', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, amountField: 'BSMAINAMT' }],
    [group(10, 'g1', 'Sales Accounts')],
  );
  assert.deepEqual(out, [{ lineOrder: 1, chartGroupId: 10, matchStatus: 'MATCHED', matchNote: null }]);
});

test('zero candidates: UNMATCHED, chart_group_id stays null, a reason is recorded', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: 'Nonexistent Group', isGroupTotal: true, amountField: 'BSMAINAMT' }],
    [group(10, 'g1', 'Sales Accounts')],
  );
  assert.equal(out[0].matchStatus, 'UNMATCHED');
  assert.equal(out[0].chartGroupId, null);
  assert.match(out[0].matchNote!, /no group named/);
});

test('duplicate group name: AMBIGUOUS — groups have no parent-label signal to disambiguate with, so it is never guessed', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: 'Rent', isGroupTotal: true, amountField: 'BSMAINAMT' }],
    [group(10, 'g1', 'Rent'), group(11, 'g2', 'Rent')],
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartGroupId, null);
  assert.match(out[0].matchNote!, /2 groups named "Rent"/);
});

test('multiple summary lines are matched independently in one call', () => {
  const out = matchSummaryLines(
    [
      { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, amountField: 'BSMAINAMT' },
      { lineOrder: 2, lineLabel: 'Gross Profit b/f', isGroupTotal: false, amountField: 'BSSUBAMT' },
      { lineOrder: 3, lineLabel: 'Nonexistent', isGroupTotal: true, amountField: 'BSMAINAMT' },
    ],
    [group(10, 'g1', 'Sales Accounts')],
  );
  assert.deepEqual(out.map((o) => o.matchStatus), ['MATCHED', 'NOT_ATTEMPTED', 'UNMATCHED']);
});

test('a trailing " :" on the summary label is stripped before comparing (verified live: "Cost of Sales :")', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: 'Cost of Sales :', isGroupTotal: true, amountField: 'BSMAINAMT' }],
    [group(10, 'g1', 'Cost of Sales')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartGroupId, 10);
});

test('label is trimmed before comparing', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: '  Sales Accounts  ', isGroupTotal: true, amountField: 'BSMAINAMT' }],
    [group(10, 'g1', 'Sales Accounts')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
});

test('a PLSUBAMT Trading Account line is attempted even though isGroupTotal is false (verified live: "Direct Expenses")', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 6, lineLabel: 'Direct Expenses', isGroupTotal: false, amountField: 'PLSUBAMT' }],
    [group(20, 'g1', 'Direct Expenses')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartGroupId, 20);
});

test('a leading "Add: " on a PLSUBAMT line is stripped before comparing (verified live: "Add: Purchase Accounts")', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 4, lineLabel: 'Add: Purchase Accounts', isGroupTotal: false, amountField: 'PLSUBAMT' }],
    [group(21, 'g1', 'Purchase Accounts')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartGroupId, 21);
});

test('a leading "Less: " on a PLSUBAMT line is stripped before comparing (verified live: "Less: Closing Stock")', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 5, lineLabel: 'Less: Closing Stock', isGroupTotal: false, amountField: 'PLSUBAMT' }],
    [group(22, 'g1', 'Closing Stock')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartGroupId, 22);
});

test('a PLSUBAMT line with no same-named chart group is UNMATCHED, not guessed (verified live: "Opening Stock" has no chart group)', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 3, lineLabel: 'Opening Stock', isGroupTotal: false, amountField: 'PLSUBAMT' }],
    [group(10, 'g1', 'Sales Accounts')],
  );
  assert.equal(out[0].matchStatus, 'UNMATCHED');
  assert.equal(out[0].chartGroupId, null);
  assert.match(out[0].matchNote!, /no group named "Opening Stock"/);
});

test('a BSSUBAMT line (Balance Sheet detail-style line) stays NOT_ATTEMPTED even if same-named as a group — PLSUBAMT only', () => {
  const out = matchSummaryLines(
    [{ lineOrder: 1, lineLabel: 'Purchase Accounts', isGroupTotal: false, amountField: 'BSSUBAMT' }],
    [group(21, 'g1', 'Purchase Accounts')],
  );
  assert.equal(out[0].matchStatus, 'NOT_ATTEMPTED');
  assert.equal(out[0].chartGroupId, null);
});
