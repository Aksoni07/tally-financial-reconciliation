/**
 * Tests for src/validate/chart_resolve.ts.
 *
 * resolveGroupGuid/resolveDetailLineGuid are exercised against real
 * buildChartHierarchy output (same group()/ledger() raw-input helpers as
 * tests/extract/chart_hierarchy.test.ts), not hand-built ResolvedGroup
 * objects, so the parent-GUID chain they walk is the real thing.
 *
 * fetchLiveChart is exercised with the same routing-fetch-mock pattern as
 * tests/extract/chart.test.ts, reusing its fixtures.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildChartHierarchy, ROOT_PARENT_NAME } from '../../src/extract/chart_hierarchy';
import { RawChartGroup, RawChartLedger } from '../../src/tally/chart_parser';
import { fetchLiveChart, resolveGroupGuid, resolveDetailLineGuid, LiveChart } from '../../src/validate/chart_resolve';

function group(name: string, parent: string, guid = `g-${name}`): RawChartGroup {
  return { guid, masterId: guid.length, alterId: 1, name, rawName: name, rawParentName: parent };
}

function ledger(name: string, parent: string, guid = `l-${name}`): RawChartLedger {
  return {
    guid, masterId: guid.length, alterId: 1, name, rawName: name, rawParentName: parent,
    rawOpening: null, openingBalance: null, rawClosing: null, closingBalance: null,
  };
}

function chart(groups: RawChartGroup[], ledgers: RawChartLedger[]): LiveChart {
  const { groups: g, ledgers: l } = buildChartHierarchy(groups, ledgers);
  return { groups: g, ledgers: l };
}

// ── resolveGroupGuid ────────────────────────────────────────────────────────

test('resolveGroupGuid: unique name → RESOLVED with that group\'s guid', () => {
  const c = chart([group('Indirect Expenses', ROOT_PARENT_NAME)], []);
  const r = resolveGroupGuid('Indirect Expenses', c);
  assert.equal(r.status, 'RESOLVED');
  assert.equal((r as { guid: string }).guid, 'g-Indirect Expenses');
});

test('resolveGroupGuid: trailing " :" from the report heading is stripped before lookup', () => {
  const c = chart([group('Indirect Expenses', ROOT_PARENT_NAME)], []);
  const r = resolveGroupGuid('Indirect Expenses :', c);
  assert.equal(r.status, 'RESOLVED');
});

test('resolveGroupGuid: a Tally-computed caption (no such group exists) → UNRESOLVED', () => {
  const c = chart([group('Indirect Expenses', ROOT_PARENT_NAME)], []);
  const r = resolveGroupGuid('Net Profit', c);
  assert.equal(r.status, 'UNRESOLVED');
});

// ── resolveDetailLineGuid ───────────────────────────────────────────────────────

test('resolveDetailLineGuid: unique name under its immediate parent → RESOLVED', () => {
  const c = chart(
    [group('Indirect Expenses', ROOT_PARENT_NAME)],
    [ledger('Office Rent', 'Indirect Expenses')],
  );
  const r = resolveDetailLineGuid('Office Rent', 'Indirect Expenses', c);
  assert.equal(r.status, 'RESOLVED');
  assert.equal((r as { guid: string }).guid, 'l-Office Rent');
});

test('resolveDetailLineGuid: report section is a GRANDPARENT group (intermediate sub-group not shown as its own line) → still RESOLVED', () => {
  // Printing Charges -> Printing & Stationery -> Indirect Expenses, but the P&L
  // only displays "Indirect Expenses" as a line; "Printing & Stationery" never
  // gets its own summary line, so the report's parentLabel is the grandparent.
  const c = chart(
    [
      group('Indirect Expenses', ROOT_PARENT_NAME),
      group('Printing & Stationery', 'Indirect Expenses'),
    ],
    [ledger('Printing Charges', 'Printing & Stationery')],
  );
  const r = resolveDetailLineGuid('Printing Charges', 'Indirect Expenses', c);
  assert.equal(r.status, 'RESOLVED');
  assert.equal((r as { guid: string }).guid, 'l-Printing Charges');
});

test('resolveDetailLineGuid: resolves through three levels of nesting, not just one hop', () => {
  const c = chart(
    [
      group('Indirect Expenses', ROOT_PARENT_NAME),
      group('Administrative Expenses', 'Indirect Expenses'),
      group('Office Costs', 'Administrative Expenses'),
    ],
    [ledger('Stationery', 'Office Costs')],
  );
  const r = resolveDetailLineGuid('Stationery', 'Indirect Expenses', c);
  assert.equal(r.status, 'RESOLVED');
});

test('resolveDetailLineGuid: no ledger with that name at all → UNRESOLVED', () => {
  const c = chart([group('Indirect Expenses', ROOT_PARENT_NAME)], [ledger('Office Rent', 'Indirect Expenses')]);
  const r = resolveDetailLineGuid('Printing Charges', 'Indirect Expenses', c);
  assert.equal(r.status, 'UNRESOLVED');
});

test('resolveDetailLineGuid: name matches but the claimed parent is not an ancestor at any level → UNRESOLVED, never guessed', () => {
  const c = chart(
    [group('Indirect Expenses', ROOT_PARENT_NAME), group('Direct Expenses', ROOT_PARENT_NAME)],
    [ledger('Office Rent', 'Indirect Expenses')],
  );
  const r = resolveDetailLineGuid('Office Rent', 'Direct Expenses', c);
  assert.equal(r.status, 'UNRESOLVED');
});

test('resolveDetailLineGuid: two same-named ledgers both resolve under the claimed parent chain → AMBIGUOUS, never guessed', () => {
  // Defensive only: Tally itself should prevent two ledgers of the same name
  // under one group, but the resolver must not silently pick one if it happens.
  const c = chart(
    [group('Indirect Expenses', ROOT_PARENT_NAME)],
    [
      ledger('Office Rent', 'Indirect Expenses', 'l-A'),
      ledger('Office Rent', 'Indirect Expenses', 'l-B'),
    ],
  );
  const r = resolveDetailLineGuid('Office Rent', 'Indirect Expenses', c);
  assert.equal(r.status, 'UNRESOLVED');
  assert.match((r as { reason: string }).reason, /never guessed/);
});

test('resolveDetailLineGuid: same ledger name under two DIFFERENT parents is unambiguous — each resolves on its own', () => {
  const c = chart(
    [group('Indirect Expenses', ROOT_PARENT_NAME), group('Direct Expenses', ROOT_PARENT_NAME)],
    [
      ledger('Rent', 'Indirect Expenses', 'l-indirect'),
      ledger('Rent', 'Direct Expenses', 'l-direct'),
    ],
  );
  const r1 = resolveDetailLineGuid('Rent', 'Indirect Expenses', c);
  const r2 = resolveDetailLineGuid('Rent', 'Direct Expenses', c);
  assert.equal(r1.status, 'RESOLVED');
  assert.equal(r2.status, 'RESOLVED');
  assert.equal((r1 as { guid: string }).guid, 'l-indirect');
  assert.equal((r2 as { guid: string }).guid, 'l-direct');
});

test('resolveDetailLineGuid: no ledger has this name, but a group does → RESOLVED as the group (no individual ledger exists under it)', () => {
  // E.g. "Sundry Creditors" shown as a Balance Sheet detail line because nobody ever
  // created an individual ledger directly under that group.
  const c = chart(
    [group('Current Liabilities', ROOT_PARENT_NAME), group('Sundry Creditors', 'Current Liabilities')],
    [],
  );
  const r = resolveDetailLineGuid('Sundry Creditors', 'Current Liabilities', c);
  assert.equal(r.status, 'RESOLVED');
  assert.equal((r as { guid: string }).guid, 'g-Sundry Creditors');
});

test('resolveDetailLineGuid: neither a ledger nor a group has this name → UNRESOLVED (e.g. a computed figure like Closing Stock)', () => {
  const c = chart([group('Current Assets', ROOT_PARENT_NAME)], []);
  const r = resolveDetailLineGuid('Closing Stock', 'Current Assets', c);
  assert.equal(r.status, 'UNRESOLVED');
});

test('resolveDetailLineGuid: a real ledger match is preferred over a same-named group — ledger lookup is tried first', () => {
  // Contrived (Tally wouldn't normally let a ledger and a group share a name), but the
  // resolver must not accidentally prefer the weaker/wrong candidate if it ever happens.
  const c = chart(
    [group('Current Liabilities', ROOT_PARENT_NAME), group('Ambiguous Name', 'Current Liabilities')],
    [ledger('Ambiguous Name', 'Current Liabilities')],
  );
  const r = resolveDetailLineGuid('Ambiguous Name', 'Current Liabilities', c);
  assert.equal(r.status, 'RESOLVED');
  assert.equal((r as { guid: string }).guid, 'l-Ambiguous Name'); // the ledger, not the group
});

// ── fetchLiveChart ────────────────────────────────────────────────────────────

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const GROUPS_FIXTURE = fx('chart_groups_live.xml');
const LEDGERS_FIXTURE = fx('chart_ledgers_live.xml');

function tally(): typeof fetch {
  return async (_u, init) => {
    const body = String(init?.body);
    if (body.includes('<TYPE>Group</TYPE>')) return new Response(GROUPS_FIXTURE, { status: 200 });
    return new Response(LEDGERS_FIXTURE, { status: 200 });
  };
}

test('fetchLiveChart: fetches Groups + Ledgers fresh and resolves the hierarchy', async () => {
  const result = await fetchLiveChart('Any Company', '20201201', '20201231', { fetchFn: tally() });
  assert.ok(result.groups.length > 0);
  assert.ok(result.ledgers.length > 0);
  assert.ok(result.groups.every((g) => typeof g.guid === 'string' && g.guid.length > 0));
  assert.ok(result.ledgers.every((l) => typeof l.guid === 'string' && l.guid.length > 0));
});
