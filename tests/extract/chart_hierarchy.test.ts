/**
 * Tests for src/extract/chart_hierarchy.ts.
 *
 * Synthetic fixtures for the edge cases this project's own live Tally
 * company does not exhibit (missing parent, duplicate group name, cycles,
 * chains deeper than 2 levels) — see PHASE_B_ARCHITECTURE.md §3/§8, item 1.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChartHierarchy, ROOT_PARENT_NAME } from '../../src/extract/chart_hierarchy';
import { RawChartGroup, RawChartLedger } from '../../src/tally/chart_parser';

function group(name: string, parent: string, guid = `g-${name}`): RawChartGroup {
  return { guid, masterId: guid.length, alterId: 1, name, rawName: name, rawParentName: parent };
}

function ledger(name: string, parent: string, guid = `l-${name}`): RawChartLedger {
  return {
    guid, masterId: guid.length, alterId: 1, name, rawName: name, rawParentName: parent,
    rawOpening: null, openingBalance: null, rawClosing: null, closingBalance: null,
  };
}

test('root marker: a group whose parent is "Primary" (post-decode) is a root with depth 0', () => {
  const { groups, issues } = buildChartHierarchy([group('Current Assets', ROOT_PARENT_NAME)], []);
  assert.equal(groups[0].isRoot, true);
  assert.equal(groups[0].parentGuid, null);
  assert.equal(groups[0].depth, 0);
  assert.deepEqual(issues, []);
});

test('a clean chain resolves parent GUIDs and depth for every level', () => {
  const raw = [
    group('Current Assets', ROOT_PARENT_NAME),
    group('Bank Accounts', 'Current Assets'),
    group('Petty Cash Accounts', 'Bank Accounts'),
  ];
  const { groups, issues } = buildChartHierarchy(raw, []);
  const byName = new Map(groups.map((g) => [g.name, g]));
  assert.equal(byName.get('Current Assets')!.depth, 0);
  assert.equal(byName.get('Bank Accounts')!.depth, 1);
  assert.equal(byName.get('Bank Accounts')!.parentGuid, byName.get('Current Assets')!.guid);
  assert.equal(byName.get('Petty Cash Accounts')!.depth, 2);
  assert.equal(byName.get('Petty Cash Accounts')!.parentGuid, byName.get('Bank Accounts')!.guid);
  assert.deepEqual(issues, []);
});

test('missing parent: a group whose parent name resolves to nothing is flagged MISSING_PARENT and ORPHAN, never dropped', () => {
  const raw = [group('Current Assets', ROOT_PARENT_NAME), group('Bank Accounts', 'Nonexistent Group')];
  const { groups, issues } = buildChartHierarchy(raw, []);
  assert.equal(groups.length, 2); // never dropped
  const bank = groups.find((g) => g.name === 'Bank Accounts')!;
  assert.equal(bank.parentGuid, null);
  assert.equal(bank.depth, null);
  assert.deepEqual(issues.map((i) => i.issueType).sort(), ['MISSING_PARENT', 'ORPHAN']);
  assert.ok(issues.every((i) => i.subjectGuid === bank.guid));
});

test('duplicate group name: both GUIDs are flagged, first-seen wins for resolution, neither is dropped', () => {
  const raw = [
    group('Current Assets', ROOT_PARENT_NAME),
    group('Rent', 'Current Assets', 'g-rent-1'),
    group('Rent', 'Current Assets', 'g-rent-2'),
    group('Child of Rent', 'Rent'),
  ];
  const { groups, issues } = buildChartHierarchy(raw, []);
  assert.equal(groups.length, 4);
  const dupIssues = issues.filter((i) => i.issueType === 'DUPLICATE_NAME');
  assert.equal(dupIssues.length, 2);
  assert.deepEqual(dupIssues.map((i) => i.subjectGuid).sort(), ['g-rent-1', 'g-rent-2']);
  const child = groups.find((g) => g.name === 'Child of Rent')!;
  assert.equal(child.parentGuid, 'g-rent-1'); // first-seen
});

test('cycle of length 2: both members flagged CYCLE, depth null, never dropped, no infinite loop', () => {
  const raw = [group('Y', 'Z', 'g-Y'), group('Z', 'Y', 'g-Z')];
  const { groups, issues } = buildChartHierarchy(raw, []);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((g) => g.depth === null));
  const cycleIssues = issues.filter((i) => i.issueType === 'CYCLE');
  assert.deepEqual(cycleIssues.map((i) => i.subjectGuid).sort(), ['g-Y', 'g-Z']);
});

test('cycle of length 3, each issue recorded exactly once even with multiple entry chains', () => {
  const raw = [
    group('A', 'B', 'g-A'),
    group('B', 'C', 'g-B'),
    group('C', 'A', 'g-C'), // A -> B -> C -> A
    group('D', 'B', 'g-D'), // a second chain feeding into the same cycle
  ];
  const { issues } = buildChartHierarchy(raw, []);
  const cycleIssues = issues.filter((i) => i.issueType === 'CYCLE');
  // Exactly one CYCLE issue per cyclic GUID (A, B, C), not duplicated by D's walk.
  assert.deepEqual(cycleIssues.map((i) => i.subjectGuid).sort(), ['g-A', 'g-B', 'g-C']);
});

test('a group walk that passes through a missing parent gets depth null for every member, not a partial depth', () => {
  const raw = [
    group('Current Assets', ROOT_PARENT_NAME),
    group('Broken', 'Nonexistent'),
    group('Child of Broken', 'Broken'),
    group('Grandchild of Broken', 'Child of Broken'),
  ];
  const { groups } = buildChartHierarchy(raw, []);
  const byName = new Map(groups.map((g) => [g.name, g]));
  assert.equal(byName.get('Broken')!.depth, null);
  assert.equal(byName.get('Child of Broken')!.depth, null);
  assert.equal(byName.get('Grandchild of Broken')!.depth, null);
});

test('ledger with a resolvable parent group gets parentGroupGuid, no issue', () => {
  const groups = [group('Sundry Debtors', ROOT_PARENT_NAME)];
  const ledgers = [ledger('Alfa Provisions', 'Sundry Debtors')];
  const { ledgers: resolved, issues } = buildChartHierarchy(groups, ledgers);
  assert.equal(resolved[0].parentGroupGuid, groups[0].guid);
  assert.deepEqual(issues, []);
});

test('ledger whose PARENT is the root marker (e.g. the reserved "Profit & Loss A/c") is a root ledger, never flagged', () => {
  const groups = [group('Current Assets', ROOT_PARENT_NAME)];
  const ledgers = [ledger('Profit & Loss A/c', ROOT_PARENT_NAME)];
  const { ledgers: resolved, issues } = buildChartHierarchy(groups, ledgers);
  assert.equal(resolved[0].isRoot, true);
  assert.equal(resolved[0].parentGroupGuid, null);
  assert.deepEqual(issues, []); // no MISSING_PARENT, no ORPHAN — this is a legitimate structure
});

test('a non-root ledger still gets isRoot = false', () => {
  const groups = [group('Sundry Debtors', ROOT_PARENT_NAME)];
  const ledgers = [ledger('Alfa Provisions', 'Sundry Debtors')];
  const { ledgers: resolved } = buildChartHierarchy(groups, ledgers);
  assert.equal(resolved[0].isRoot, false);
});

test('ledger whose parent name does not resolve to any group is flagged MISSING_PARENT + ORPHAN, never dropped', () => {
  const groups = [group('Sundry Debtors', ROOT_PARENT_NAME)];
  const ledgers = [ledger('Mystery Ledger', 'Nonexistent Group')];
  const { ledgers: resolved, issues } = buildChartHierarchy(groups, ledgers);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].parentGroupGuid, null);
  assert.deepEqual(issues.map((i) => i.issueType).sort(), ['MISSING_PARENT', 'ORPHAN']);
  assert.ok(issues.every((i) => i.subjectTable === 'chart_ledgers'));
});

test('a ledger can never become a cycle member (ledgers are leaves, not walked)', () => {
  const groups = [group('Current Assets', ROOT_PARENT_NAME)];
  const ledgers = [ledger('Some Ledger', 'Current Assets')];
  const { issues } = buildChartHierarchy(groups, ledgers);
  assert.ok(!issues.some((i) => i.issueType === 'CYCLE' && i.subjectTable === 'chart_ledgers'));
});

test('empty input produces empty output and no issues', () => {
  const result = buildChartHierarchy([], []);
  assert.deepEqual(result, { groups: [], ledgers: [], issues: [] });
});
