/**
 * Tests for src/extract/chart_match.ts — the deterministic, never-fabricate
 * ledger matching algorithm (PHASE_B_ARCHITECTURE.md §4a).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchDetailLines, normalizeParentLabel, MatchCandidateLedger } from '../../src/extract/chart_match';
import { MatchCandidateGroup } from '../../src/extract/chart_group_match';

function ledger(id: number, guid: string, name: string, parentGroupName: string | null): MatchCandidateLedger {
  return { id, guid, name, parentGroupName };
}

function group(id: number, guid: string, name: string): MatchCandidateGroup {
  return { id, guid, name };
}

test('normalizeParentLabel strips a trailing " :" from a group heading', () => {
  assert.equal(normalizeParentLabel('Cost of Sales :'), 'Cost of Sales');
  assert.equal(normalizeParentLabel('Sales Accounts'), 'Sales Accounts');
  assert.equal(normalizeParentLabel('  Indirect Expenses :  '), 'Indirect Expenses');
});

test('a clean unique match: one name-candidate whose parent matches is MATCHED, no note needed', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Sales', parentLabel: 'Sales Accounts' }],
    [ledger(10, 'g1', 'Sales', 'Sales Accounts')],
  );
  assert.deepEqual(out, [{ detailOrder: 1, chartLedgerId: 10, chartGroupId: null, matchStatus: 'MATCHED', matchNote: null }]);
});

test('zero candidates: UNMATCHED, chart_ledger_id stays null, a reason is recorded', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Nonexistent Ledger', parentLabel: 'Sales Accounts' }],
    [ledger(10, 'g1', 'Sales', 'Sales Accounts')],
  );
  assert.equal(out[0].matchStatus, 'UNMATCHED');
  assert.equal(out[0].chartLedgerId, null);
  assert.match(out[0].matchNote!, /no ledger named/);
});

test('duplicate ledger name resolved by parent: only the parent-matching candidate is used', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Rent', parentLabel: 'Direct Expenses' }],
    [
      ledger(10, 'g1', 'Rent', 'Indirect Expenses'),
      ledger(11, 'g2', 'Rent', 'Direct Expenses'),
    ],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartLedgerId, 11);
  assert.match(out[0].matchNote!, /disambiguated by parent among 2 name-candidates/);
});

test('duplicate ledger name that stays AMBIGUOUS: no candidate\'s parent matches the report\'s', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Rent', parentLabel: 'Direct Expenses' }],
    [
      ledger(10, 'g1', 'Rent', 'Indirect Expenses'),
      ledger(11, 'g2', 'Rent', 'Current Liabilities'),
    ],
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartLedgerId, null);
  assert.match(out[0].matchNote!, /none under report parent/);
});

test('true duplicate: two ledgers share both name AND resolved parent — AMBIGUOUS, never guessed', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Rent', parentLabel: 'Direct Expenses' }],
    [
      ledger(10, 'g1', 'Rent', 'Direct Expenses'),
      ledger(11, 'g2', 'Rent', 'Direct Expenses'),
    ],
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartLedgerId, null);
  assert.match(out[0].matchNote!, /true duplicates under the same parent/);
});

test('a single name-candidate whose own parent link never resolved is AMBIGUOUS, not UNMATCHED', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Orphan Ledger', parentLabel: 'Sales Accounts' }],
    [ledger(10, 'g1', 'Orphan Ledger', null)],
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartLedgerId, null);
  assert.match(out[0].matchNote!, /own parent link did not resolve/);
});

test('a single candidate whose parent mismatches the report parent is AMBIGUOUS, never auto-trusted', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Packing Charges', parentLabel: 'Sales Accounts' }],
    [ledger(10, 'g1', 'Packing Charges', 'Direct Expenses')],
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartLedgerId, null);
});

test('the " :" normalization lets "Cost of Sales :" match chart group "Cost of Sales"', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Opening Stock', parentLabel: 'Cost of Sales :' }],
    [ledger(10, 'g1', 'Opening Stock', 'Cost of Sales')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartLedgerId, 10);
});

test('multiple detail lines are matched independently in one call', () => {
  const out = matchDetailLines(
    [
      { detailOrder: 1, lineLabel: 'Sales', parentLabel: 'Sales Accounts' },
      { detailOrder: 2, lineLabel: 'Nonexistent', parentLabel: 'Sales Accounts' },
    ],
    [ledger(10, 'g1', 'Sales', 'Sales Accounts')],
  );
  assert.equal(out.length, 2);
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[1].matchStatus, 'UNMATCHED');
});

// ── group fallback (migration 011) ───────────────────────────────────────────
// Some Balance Sheet detail lines are really a group's own rolled-up total shown
// as a line, not a ledger, because no individual ledger was ever created under
// it (e.g. "Sundry Creditors"). These only get tried against chart_groups once
// the ledger-name lookup comes up empty.

test('no ledger named this, but a group is → MATCHED as a group, chartLedgerId stays null', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Sundry Creditors', parentLabel: 'Current Liabilities' }],
    [ledger(10, 'l1', 'Duties & Taxes', 'Current Liabilities')],
    [group(20, 'g1', 'Sundry Creditors')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartLedgerId, null);
  assert.equal(out[0].chartGroupId, 20);
});

test('no ledger, and two groups share this name → AMBIGUOUS, never guessed', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Sundry Creditors', parentLabel: 'Current Liabilities' }],
    [],
    [group(20, 'g1', 'Sundry Creditors'), group(21, 'g2', 'Sundry Creditors')],
  );
  assert.equal(out[0].matchStatus, 'AMBIGUOUS');
  assert.equal(out[0].chartLedgerId, null);
  assert.equal(out[0].chartGroupId, null);
});

test('no ledger and no group at all → UNMATCHED, same message as before groups existed (e.g. a computed figure like Closing Stock)', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Closing Stock', parentLabel: 'Current Assets' }],
    [],
    [group(20, 'g1', 'Current Assets')],
  );
  assert.equal(out[0].matchStatus, 'UNMATCHED');
  assert.equal(out[0].chartGroupId, null);
  assert.match(out[0].matchNote!, /no ledger named/);
});

test('a real ledger match is used even when a same-named group also exists — ledger is tried first', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Ambiguous Name', parentLabel: 'Current Liabilities' }],
    [ledger(10, 'l1', 'Ambiguous Name', 'Current Liabilities')],
    [group(20, 'g1', 'Ambiguous Name')],
  );
  assert.equal(out[0].matchStatus, 'MATCHED');
  assert.equal(out[0].chartLedgerId, 10);
  assert.equal(out[0].chartGroupId, null);
});

test('omitting the groups argument entirely behaves exactly as before (backward compatible)', () => {
  const out = matchDetailLines(
    [{ detailOrder: 1, lineLabel: 'Sundry Creditors', parentLabel: 'Current Liabilities' }],
    [],
  );
  assert.equal(out[0].matchStatus, 'UNMATCHED');
  assert.equal(out[0].chartGroupId, null);
});
