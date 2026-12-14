/**
 * Unit tests for src/validate/compare.ts.
 *
 * No I/O — all tests exercise pure functions.
 *
 * Coverage:
 *   normalizeDecimal  — trailing zeros, leading zeros, sign, edge cases
 *   amountsMatch      — null handling, equality, inequality
 *   compareLines      — all result types, status, counts, sorting, edge cases
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDecimal, amountsMatch, compareLines } from '../../src/validate/compare';
import type { StoredLine } from '../../src/validate/load';
import type { RawReportLine } from '../../src/tally/types';

// ── Helpers ───────────────────────────────────────────────────────────────────

function stored(
  lineOrder: number,
  lineLabel: string,
  isGroupTotal: boolean,
  rawAmount: string | null,
  amount: string | null = rawAmount,
  guid: string | null = null,
): StoredLine {
  return { lineOrder, lineLabel, isGroupTotal, amountField: 'BSMAINAMT', rawAmount, amount, guid };
}

function live(
  lineOrder: number,
  lineLabel: string,
  isGroupTotal: boolean,
  rawAmount: string | null,
  guid: string | null = null,
): RawReportLine {
  return { lineOrder, lineLabel, isGroupTotal, amountField: 'BSMAINAMT', rawAmount, guid };
}

// ── normalizeDecimal ──────────────────────────────────────────────────────────

test('normalizeDecimal: integer string unchanged', () => {
  assert.equal(normalizeDecimal('100'), '100');
});

test('normalizeDecimal: strips one trailing zero from fraction', () => {
  assert.equal(normalizeDecimal('100.0'), '100');
});

test('normalizeDecimal: strips two trailing zeros from fraction', () => {
  assert.equal(normalizeDecimal('100.00'), '100');
});

test('normalizeDecimal: preserves significant fractional digit', () => {
  assert.equal(normalizeDecimal('15828135.60'), '15828135.6');
});

test('normalizeDecimal: preserves both significant fractional digits', () => {
  assert.equal(normalizeDecimal('-20580889.95'), '-20580889.95');
});

test('normalizeDecimal: zero with two decimals → zero', () => {
  assert.equal(normalizeDecimal('0.00'), '0');
});

test('normalizeDecimal: negative zero → plain zero', () => {
  assert.equal(normalizeDecimal('-0.00'), '0');
});

test('normalizeDecimal: preserves negative sign on non-zero', () => {
  assert.equal(normalizeDecimal('-681732.00'), '-681732');
});

test('normalizeDecimal: leading zeros on integer part removed', () => {
  assert.equal(normalizeDecimal('007.50'), '7.5');
});

test('normalizeDecimal: empty string → zero', () => {
  assert.equal(normalizeDecimal(''), '0');
});

test('normalizeDecimal: bare minus sign → zero', () => {
  assert.equal(normalizeDecimal('-'), '0');
});

test('normalizeDecimal: value with no fractional part unchanged', () => {
  assert.equal(normalizeDecimal('5434486'), '5434486');
});

// ── amountsMatch ──────────────────────────────────────────────────────────────

test('amountsMatch: both null → true', () => {
  assert.equal(amountsMatch(null, null), true);
});

test('amountsMatch: stored null, live non-null → false', () => {
  assert.equal(amountsMatch(null, '100.00'), false);
});

test('amountsMatch: stored non-null, live null → false', () => {
  assert.equal(amountsMatch('100.00', null), false);
});

test('amountsMatch: identical strings → true', () => {
  assert.equal(amountsMatch('15828135.60', '15828135.60'), true);
});

test('amountsMatch: trailing-zero variant matches (100.00 vs 100.0)', () => {
  assert.equal(amountsMatch('100.00', '100.0'), true);
});

test('amountsMatch: trailing-zero variant matches (100.00 vs 100)', () => {
  assert.equal(amountsMatch('100.00', '100'), true);
});

test('amountsMatch: different values → false', () => {
  assert.equal(amountsMatch('100.00', '100.01'), false);
});

test('amountsMatch: negative matches negative (trailing-zero normalised)', () => {
  assert.equal(amountsMatch('-681732.00', '-681732.00'), true);
});

test('amountsMatch: stored negative, live positive → false', () => {
  assert.equal(amountsMatch('-100.00', '100.00'), false);
});

// ── compareLines — PASS ───────────────────────────────────────────────────────

test('compareLines: empty stored and empty live → INCONCLUSIVE, zero counts', () => {
  const result = compareLines([], []);
  assert.equal(result.status,      'INCONCLUSIVE');
  assert.equal(result.matched,     0);
  assert.equal(result.mismatches,  0);
  assert.equal(result.onlyInDb,    0);
  assert.equal(result.onlyInTally, 0);
  assert.equal(result.details.length, 0);
});

test('compareLines: all lines match → PASS', () => {
  const s = [
    stored(1, 'Gross Profit b/f', true,  '15828135.60'),
    stored(2, 'Indirect Expenses', true, '-20580889.95'),
    stored(3, 'Net Loss', true,          '-5434486.35'),
  ];
  const l = [
    live(1, 'Gross Profit b/f', true,  '15828135.60'),
    live(2, 'Indirect Expenses', true, '-20580889.95'),
    live(3, 'Net Loss', true,          '-5434486.35'),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,      'PASS');
  assert.equal(result.matched,     3);
  assert.equal(result.nullMatches, 0);
  assert.equal(result.mismatches,  0);
  assert.equal(result.onlyInDb,    0);
  assert.equal(result.onlyInTally, 0);
});

test('compareLines: null amounts on both sides → NULL_MATCH, not MATCH', () => {
  const s = [stored(1, 'Travelling Expenses', false, null, null)];
  const l = [live  (1, 'Travelling Expenses', false, null)];
  const result = compareLines(s, l);
  assert.equal(result.status,      'INCONCLUSIVE'); // nothing numeric compared
  assert.equal(result.matched,     0); // no numeric match
  assert.equal(result.nullMatches, 1); // one null-to-null
  assert.equal(result.details[0].result, 'NULL_MATCH');
});

test('compareLines: one stock-line match plus a blank section total → INCONCLUSIVE (known Oct 2026 shape)', () => {
  // One line with actual amounts, one line with both absent.
  const s = [
    stored(1, 'Opening Stock',       false, '626347.73', '626347.73'),
    stored(2, 'Sales Accounts',      true,  null, null),
  ];
  const l = [
    live(1, 'Opening Stock',    false, '626347.73'),
    live(2, 'Sales Accounts',   true,  null),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,      'INCONCLUSIVE'); // a detail/stock line is not activity evidence
  assert.equal(result.activityMatches, 0);
  assert.match(result.inconclusiveReason!, /section total/);
  assert.equal(result.matched,     1); // Opening Stock
  assert.equal(result.nullMatches, 1); // Sales Accounts
  assert.equal(result.mismatches,  0);
  assert.equal(result.details.find((d) => d.lineLabel === 'Opening Stock')!.result,  'MATCH');
  assert.equal(result.details.find((d) => d.lineLabel === 'Sales Accounts')!.result, 'NULL_MATCH');
});

test('compareLines: all lines null-null → INCONCLUSIVE, matched=0, nullMatches=N', () => {
  const s = [
    stored(1, 'Sales Accounts',   true, null, null),
    stored(2, 'Cost of Sales',    true, null, null),
    stored(3, 'Direct Expenses',  true, null, null),
  ];
  const l = [
    live(1, 'Sales Accounts',  true, null),
    live(2, 'Cost of Sales',   true, null),
    live(3, 'Direct Expenses', true, null),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,      'INCONCLUSIVE');
  assert.equal(result.matched,     0);
  assert.equal(result.nullMatches, 3);
  assert.equal(result.mismatches,  0);
  assert.ok(result.details.every((d) => d.result === 'NULL_MATCH'));
});

// ── compareLines — decimal normalisation ─────────────────────────────────────

test('compareLines: DB "100.00" vs live "100.0" → MATCH (trailing zero)', () => {
  // DB stores NUMERIC(20,2) → "100.00"; Tally XML may return "100.0"
  const s = [stored(1, 'Account A', true, '100.00', '100.00')];
  const l = [live  (1, 'Account A', true, '100.0')];
  const result = compareLines(s, l);
  assert.equal(result.details[0].result, 'MATCH');
  assert.equal(result.status, 'PASS');
});

test('compareLines: DB "15828135.60" vs live "15828135.6" → MATCH', () => {
  const s = [stored(1, 'Gross Profit b/f', true, '15828135.60', '15828135.60')];
  const l = [live  (1, 'Gross Profit b/f', true, '15828135.6')];
  const result = compareLines(s, l);
  assert.equal(result.details[0].result, 'MATCH');
});

test('compareLines: amounts differ by value → MISMATCH', () => {
  const s = [stored(1, 'Gross Profit b/f', true, '15828135.60', '15828135.60')];
  const l = [live  (1, 'Gross Profit b/f', true, '15000000.00')];
  const result = compareLines(s, l);
  assert.equal(result.status,     'FAIL');
  assert.equal(result.mismatches, 1);
  assert.equal(result.details[0].result, 'MISMATCH');
  // Original strings preserved for audit
  assert.equal(result.details[0].storedAmount, '15828135.60');
  assert.equal(result.details[0].liveAmount,   '15000000.00');
});

test('compareLines: stored null, live non-null → MISMATCH', () => {
  const s = [stored(1, 'Account A', false, null, null)];
  const l = [live  (1, 'Account A', false, '100.00')];
  const result = compareLines(s, l);
  assert.equal(result.details[0].result, 'MISMATCH');
  assert.equal(result.status, 'FAIL');
});

test('compareLines: stored non-null, live null → MISMATCH', () => {
  const s = [stored(1, 'Account A', false, '100.00', '100.00')];
  const l = [live  (1, 'Account A', false, null)];
  const result = compareLines(s, l);
  assert.equal(result.details[0].result, 'MISMATCH');
});

// ── compareLines — ONLY_IN_DB ─────────────────────────────────────────────────

test('compareLines: stored line absent from live → ONLY_IN_DB', () => {
  const s = [
    stored(1, 'Gross Profit b/f', true, '15828135.60'),
    stored(2, 'Removed Account',  true, '5000.00'),
  ];
  const l = [
    live(1, 'Gross Profit b/f', true, '15828135.60'),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,  'FAIL');
  assert.equal(result.onlyInDb, 1);
  assert.equal(result.matched,  1);
  const missing = result.details.find((d) => d.result === 'ONLY_IN_DB');
  assert.ok(missing);
  assert.equal(missing!.lineLabel, 'Removed Account');
  assert.equal(missing!.liveAmount, null);
});

test('compareLines: all stored absent from live → all ONLY_IN_DB', () => {
  const s = [
    stored(1, 'Account A', true, '100.00'),
    stored(2, 'Account B', true, '200.00'),
  ];
  const result = compareLines(s, []);
  assert.equal(result.status,  'FAIL');
  assert.equal(result.onlyInDb, 2);
  assert.equal(result.matched,  0);
});

// ── compareLines — ONLY_IN_TALLY ─────────────────────────────────────────────

test('compareLines: live line absent from stored → ONLY_IN_TALLY', () => {
  const s = [
    stored(1, 'Gross Profit b/f', true, '15828135.60'),
  ];
  const l = [
    live(1, 'Gross Profit b/f', true,  '15828135.60'),
    live(2, 'New Account',      false, '9999.00'),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,      'FAIL');
  assert.equal(result.onlyInTally, 1);
  assert.equal(result.matched,     1);
  const extra = result.details.find((d) => d.result === 'ONLY_IN_TALLY');
  assert.ok(extra);
  assert.equal(extra!.lineLabel,    'New Account');
  assert.equal(extra!.storedAmount, null);
});

test('compareLines: all live absent from stored → all ONLY_IN_TALLY', () => {
  const l = [
    live(1, 'Account A', true, '100.00'),
    live(2, 'Account B', true, '200.00'),
  ];
  const result = compareLines([], l);
  assert.equal(result.status,      'FAIL');
  assert.equal(result.onlyInTally, 2);
  assert.equal(result.matched,     0);
});

// ── compareLines — STRUCTURAL_CHANGE ─────────────────────────────────────────

test('compareLines: same lineOrder but different lineLabel → STRUCTURAL_CHANGE', () => {
  // Line 2 is "Indirect Expenses" in stored but "Other Expenses" in live.
  const s = [
    stored(1, 'Gross Profit b/f', true, '15828135.60'),
    stored(2, 'Indirect Expenses', true, '-20580889.95'),
  ];
  const l = [
    live(1, 'Gross Profit b/f', true, '15828135.60'),
    live(2, 'Other Expenses',   true, '-20000000.00'),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status, 'FAIL');

  const sc = result.details.find((d) => d.result === 'STRUCTURAL_CHANGE');
  assert.ok(sc, 'expected STRUCTURAL_CHANGE detail');
  assert.equal(sc!.lineOrder,    2);
  assert.equal(sc!.lineLabel,    'Indirect Expenses'); // stored label
  assert.equal(sc!.liveLineLabel,'Other Expenses');    // live label — what replaced it
  assert.equal(sc!.liveAmount,   '-20000000.00');
  // MATCH entries must NOT have liveLineLabel
  const match = result.details.find((d) => d.result === 'MATCH');
  assert.equal(match!.liveLineLabel, undefined);
});

// ── compareLines — shifted line order ────────────────────────────────────────

test('compareLines: line present in both but at shifted lineOrder → MATCH (label-based)', () => {
  // "Indirect Expenses" was at position 2 when stored, now at position 3.
  // A new line was inserted above it. Should still match by label.
  const s = [
    stored(1, 'Gross Profit b/f', true,  '15828135.60'),
    stored(2, 'Indirect Expenses', true, '-20580889.95'),
  ];
  const l = [
    live(1, 'Gross Profit b/f', true,  '15828135.60'),
    live(2, 'New Line',         false, '999.00'),
    live(3, 'Indirect Expenses', true, '-20580889.95'),
  ];
  const result = compareLines(s, l);

  const indirect = result.details.find((d) => d.lineLabel === 'Indirect Expenses');
  assert.ok(indirect, 'Indirect Expenses should appear in details');
  assert.equal(indirect!.result, 'MATCH');

  const newLine = result.details.find((d) => d.lineLabel === 'New Line');
  assert.ok(newLine);
  assert.equal(newLine!.result, 'ONLY_IN_TALLY');

  assert.equal(result.status, 'FAIL'); // new line → ONLY_IN_TALLY → FAIL
});

// ── compareLines — duplicate labels ──────────────────────────────────────────

test('compareLines: duplicate label group — matches by lineOrder within group', () => {
  // Two lines with the same label at different orders.
  const s = [
    stored(1, 'Duplicate Account', true, '100.00', '100.00'),
    stored(2, 'Duplicate Account', true, '200.00', '200.00'),
  ];
  const l = [
    live(1, 'Duplicate Account', true, '100.00'),
    live(2, 'Duplicate Account', true, '200.00'),
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,  'PASS');
  assert.equal(result.matched, 2);
});

test('compareLines: duplicate label group — excess stored → ONLY_IN_DB', () => {
  const s = [
    stored(1, 'Duplicate Account', true, '100.00', '100.00'),
    stored(2, 'Duplicate Account', true, '200.00', '200.00'),
  ];
  const l = [
    live(1, 'Duplicate Account', true, '100.00'),
    // second duplicate absent from live
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,  'FAIL');
  assert.equal(result.matched, 1);
  assert.equal(result.onlyInDb, 1);
});

// ── compareLines — detail sort order ─────────────────────────────────────────

test('compareLines: details sorted by lineOrder ascending', () => {
  const s = [
    stored(3, 'Net Loss',         true, '-5434486.35'),
    stored(1, 'Gross Profit b/f', true, '15828135.60'),
    stored(2, 'Indirect Expenses', true, '-20580889.95'),
  ];
  const l = [
    live(1, 'Gross Profit b/f', true,  '15828135.60'),
    live(2, 'Indirect Expenses', true, '-20580889.95'),
    live(3, 'Net Loss', true,          '-5434486.35'),
  ];
  const result = compareLines(s, l);
  const orders = result.details.map((d) => d.lineOrder);
  assert.deepEqual(orders, [1, 2, 3]);
});

// ── compareLines — mixed scenario ────────────────────────────────────────────

test('compareLines: mixed — match, mismatch, missing — counts correct', () => {
  const s = [
    stored(1, 'Gross Profit b/f',  true, '15828135.60', '15828135.60'),  // MATCH
    stored(2, 'Indirect Expenses', true, '-20580889.95', '-20580889.95'), // MISMATCH
    stored(3, 'Removed Account',   true, '5000.00', '5000.00'),           // ONLY_IN_DB
  ];
  const l = [
    live(1, 'Gross Profit b/f',  true, '15828135.60'),
    live(2, 'Indirect Expenses', true, '-19000000.00'), // different amount
    live(4, 'New Account',       true, '9999.00'),      // ONLY_IN_TALLY
  ];
  const result = compareLines(s, l);
  assert.equal(result.status,      'FAIL');
  assert.equal(result.matched,     1);
  assert.equal(result.mismatches,  1);
  assert.equal(result.onlyInDb,    1);
  assert.equal(result.onlyInTally, 1);
});

// ── compareLines — auditability ───────────────────────────────────────────────

test('compareLines: storedAmount uses raw_amount (verbatim), not DB amount', () => {
  // raw_amount may differ from amount (e.g. had surrounding whitespace at
  // extraction time, which was trimmed before DB storage).
  const s = [stored(1, 'Account A', true, ' 100.50 ', '100.50')];
  const l = [live  (1, 'Account A', true, '100.5')];
  const result = compareLines(s, l);
  // Comparison uses s.amount ('100.50') vs l.rawAmount ('100.5') → MATCH
  assert.equal(result.details[0].result, 'MATCH');
  // Audit field uses raw_amount verbatim
  assert.equal(result.details[0].storedAmount, ' 100.50 ');
  assert.equal(result.details[0].liveAmount,   '100.5');
});

// ── PASS requires a numeric match; zero is not NULL ──────────────────────────

test('compareLines: genuine zero on both sides is a numeric MATCH but not activity → INCONCLUSIVE', () => {
  const result = compareLines(
    [stored(1, 'Direct Expenses', true, '0.00')],
    [live  (1, 'Direct Expenses', true, '0')],
  );
  assert.equal(result.status,  'INCONCLUSIVE');
  assert.equal(result.matched, 1);       // counted as a numeric match, distinct from NULL
  assert.equal(result.activityMatches, 0);
  assert.equal(result.nullMatches, 0);
});

test('compareLines: a matching non-zero section total is enough for PASS (no fixed N)', () => {
  const result = compareLines(
    [stored(1, 'Sales Accounts', true, '687109.40'), stored(2, 'Indirect Incomes', true, null, null)],
    [live  (1, 'Sales Accounts', true, '687109.40'), live  (2, 'Indirect Incomes', true, null)],
  );
  assert.equal(result.status, 'PASS');
  assert.equal(result.matched, 1);
  assert.equal(result.activityMatches, 1);
  assert.equal(result.nullMatches, 1);
});

test('compareLines: comma-formatted live amount matches the plain stored value', () => {
  const result = compareLines(
    [stored(1, 'Sales Accounts', true, '1234.00', '1234.00')],
    [live  (1, 'Sales Accounts', true, '1,234.00')],
  );
  assert.equal(result.status, 'PASS');
  assert.equal(result.details[0].liveAmount, '1,234.00'); // verbatim kept for audit
});

test('compareLines: stored NULL vs live zero → MISMATCH (NULL is not zero)', () => {
  const result = compareLines(
    [stored(1, 'Direct Expenses', true, null, null)],
    [live  (1, 'Direct Expenses', true, '0.00')],
  );
  assert.equal(result.status, 'FAIL');
  assert.equal(result.details[0].result, 'MISMATCH');
});

test('compareLines: stored zero vs live NULL → MISMATCH (NULL is not zero)', () => {
  const result = compareLines(
    [stored(1, 'Direct Expenses', true, '0.00')],
    [live  (1, 'Direct Expenses', true, null)],
  );
  assert.equal(result.status, 'FAIL');
  assert.equal(result.details[0].result, 'MISMATCH');
});

test('compareLines: +x vs -x → MISMATCH', () => {
  const result = compareLines(
    [stored(1, 'Closing Stock', false, '704071.00')],
    [live  (1, 'Closing Stock', false, '-704071.00')],
  );
  assert.equal(result.status, 'FAIL');
});

test('compareLines: blank-to-blank lines never make a PASS, even with many of them', () => {
  const s = Array.from({ length: 6 }, (_, i) => stored(i + 1, `Line ${i}`, true, null, null));
  const l = Array.from({ length: 6 }, (_, i) => live  (i + 1, `Line ${i}`, true, null));
  const result = compareLines(s, l);
  assert.equal(result.status, 'INCONCLUSIVE');
  assert.equal(result.matched, 0);
  assert.equal(result.nullMatches, 6);
});

test('compareLines: section-total match plus blanks → PASS; a missing line still FAILs', () => {
  const s = [stored(1, 'Sales Accounts', true, '500.00'), stored(2, 'Indirect Incomes', true, null, null)];
  assert.equal(compareLines(s, [live(1, 'Sales Accounts', true, '500.00'), live(2, 'Indirect Incomes', true, null)]).status, 'PASS');
  const missing = compareLines(s, [live(1, 'Sales Accounts', true, '500.00')]);
  assert.equal(missing.status, 'FAIL');
  assert.equal(missing.onlyInDb, 1);
});

// ── compareLines — chart-of-accounts GUID identity ───────────────────────────

test('compareLines: same label, different guid → NOT the same line (guid overrides label)', () => {
  // Two different real ledgers that happen to share a display name and, coincidentally,
  // the same amount. Label-only matching would wrongly call this a MATCH.
  const s = [stored(3, 'Interest', false, '150.00', '150.00', 'guid-A')];
  const l = [live  (3, 'Interest', false, '150.00', 'guid-B')];
  const result = compareLines(s, l);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.onlyInDb, 1);
  assert.equal(result.onlyInTally, 1);
  assert.equal(result.matched, 0);
});

test('compareLines: same guid, different label → MATCH with renamedTo set, not a false add/remove', () => {
  // isGroupTotal: true so the match also counts as PASS-qualifying activity evidence.
  const s = [stored(1, 'Office Rent', true, '500.00', '500.00', 'guid-1')];
  const l = [live  (1, 'Rent Expense', true, '500.00', 'guid-1')];
  const result = compareLines(s, l);
  assert.equal(result.status, 'PASS');
  assert.equal(result.details[0].result, 'MATCH');
  assert.equal(result.details[0].renamedTo, 'Rent Expense');
});

test('compareLines: same guid, different label, AND different amount → MISMATCH with renamedTo set', () => {
  const s = [stored(1, 'Office Rent', false, '500.00', '500.00', 'guid-1')];
  const l = [live  (1, 'Rent Expense', false, '550.00', 'guid-1')];
  const result = compareLines(s, l);
  assert.equal(result.details[0].result, 'MISMATCH');
  assert.equal(result.details[0].renamedTo, 'Rent Expense');
});

test('compareLines: guid on one side only (other unresolved) → never matched by identity, even with identical label and amount', () => {
  const s = [stored(1, 'Interest', false, '100.00', '100.00', 'guid-1')];
  const l = [live  (1, 'Interest', false, '100.00', null)]; // unresolved against the live chart
  const result = compareLines(s, l);
  assert.equal(result.onlyInDb, 1);
  assert.equal(result.onlyInTally, 1);
  assert.equal(result.matched, 0);
});

test('compareLines: two different real ledgers (different guids) colliding at the same lineOrder → separate ONLY_IN_DB/ONLY_IN_TALLY, never a false STRUCTURAL_CHANGE', () => {
  const s = [stored(5, 'Ledger A', false, '200.00', '200.00', 'guid-A')];
  const l = [live  (5, 'Ledger B', false, '300.00', 'guid-B')];
  const result = compareLines(s, l);
  assert.equal(result.details.some((d) => d.result === 'STRUCTURAL_CHANGE'), false);
  assert.equal(result.onlyInDb, 1);
  assert.equal(result.onlyInTally, 1);
});

test('compareLines: no guid on either side at the same lineOrder → still inferred as STRUCTURAL_CHANGE (unchanged fallback behaviour)', () => {
  const s = [stored(5, 'Ledger A', false, '200.00', '200.00')];
  const l = [live  (5, 'Ledger B', false, '300.00')];
  const result = compareLines(s, l);
  const sc = result.details.find((d) => d.result === 'STRUCTURAL_CHANGE');
  assert.ok(sc, 'expected STRUCTURAL_CHANGE when neither side has a chart guid');
  assert.equal(sc!.liveLineLabel, 'Ledger B');
});

test('compareLines: duplicate label group each side resolved to its own guid → paired by identity, not by rank', () => {
  // Two "Interest" ledgers that swap which one Tally lists first — the exact scenario
  // where rank-based pairing would misfire. GUID identity sidesteps it entirely.
  // isGroupTotal: true so both matches also count as PASS-qualifying activity evidence.
  const s = [
    stored(3, 'Interest', true, '200.00', '200.00', 'guid-A'),
    stored(7, 'Interest', true, '500.00', '500.00', 'guid-B'),
  ];
  const l = [
    live(3, 'Interest', true, '500.00', 'guid-B'), // guid-B now listed first
    live(9, 'Interest', true, '200.00', 'guid-A'), // guid-A now listed second
  ];
  const result = compareLines(s, l);
  assert.equal(result.status, 'PASS');
  assert.equal(result.matched, 2);
  assert.equal(result.mismatches, 0);
});
