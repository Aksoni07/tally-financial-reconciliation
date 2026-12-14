/**
 * Tests for src/extract/chart_tree.ts (Phase B2.2).
 *
 * Inputs are hand-built ResolvedGroup/ResolvedLedger-shaped objects (the
 * already-resolved output chart_hierarchy.ts would have produced), not raw
 * Tally data — chart_tree.ts's own contract is "assemble an already-resolved
 * flat list," so these tests exercise exactly that boundary, independent of
 * chart_hierarchy.test.ts's own coverage of how depth/isRoot/parentGuid get
 * resolved in the first place.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGroupTree } from '../../src/extract/chart_tree';
import { ResolvedGroup, ResolvedLedger } from '../../src/extract/chart_hierarchy';

function group(
  id: number, guid: string, name: string,
  opts: { parentGuid?: string | null; isRoot?: boolean; depth?: number | null; rawParentName?: string } = {},
): ResolvedGroup & { id: number } {
  return {
    id, guid, masterId: id, alterId: 1, name, rawName: name,
    parentGuid: opts.parentGuid ?? null,
    rawParentName: opts.rawParentName ?? (opts.isRoot ? 'Primary' : (opts.parentGuid ?? '')),
    isRoot: opts.isRoot ?? false,
    depth: opts.depth ?? null,
  };
}

function ledger(
  id: number, guid: string, name: string,
  opts: { parentGroupGuid?: string | null; isRoot?: boolean; rawParentName?: string } = {},
): ResolvedLedger & { id: number } {
  return {
    id, guid, masterId: id, alterId: 1, name, rawName: name,
    parentGroupGuid: opts.parentGroupGuid ?? null,
    rawParentName: opts.rawParentName ?? (opts.isRoot ? 'Primary' : (opts.parentGroupGuid ?? '')),
    isRoot: opts.isRoot ?? false,
    rawOpening: null, openingBalance: null, rawClosing: null, closingBalance: null,
  };
}

// ── Empty hierarchy ──────────────────────────────────────────────────────────

test('empty input produces an empty tree, no error', () => {
  const tree = buildGroupTree([], []);
  assert.deepEqual(tree, { roots: [], rootLedgers: [], unplaced: { groups: [], ledgers: [] } });
});

// ── Multiple hierarchy levels / arbitrary depth ─────────────────────────────

test('a 4-level chain nests correctly with no hardcoded depth limit', () => {
  const groups = [
    group(1, 'g-current-assets', 'Current Assets', { isRoot: true, depth: 0 }),
    group(2, 'g-bank', 'Bank Accounts', { parentGuid: 'g-current-assets', depth: 1 }),
    group(3, 'g-savings', 'Savings Banks', { parentGuid: 'g-bank', depth: 2 }),
    group(4, 'g-branch-x', 'Branch X', { parentGuid: 'g-savings', depth: 3 }),
  ];
  const tree = buildGroupTree(groups, []);
  assert.equal(tree.roots.length, 1);
  const ca = tree.roots[0];
  assert.equal(ca.name, 'Current Assets');
  assert.equal(ca.children[0].name, 'Bank Accounts');
  assert.equal(ca.children[0].children[0].name, 'Savings Banks');
  assert.equal(ca.children[0].children[0].children[0].name, 'Branch X');
  assert.equal(ca.children[0].children[0].children[0].depth, 3);
  assert.deepEqual(ca.children[0].children[0].children[0].children, []);
});

test('a ledger attaches as a leaf directly under its resolved parent group, at whatever depth that group is', () => {
  const groups = [
    group(1, 'g-sundry-debtors', 'Sundry Debtors', { isRoot: true, depth: 0 }),
  ];
  const ledgers = [ledger(10, 'l-alfa', 'Alfa Provisions', { parentGroupGuid: 'g-sundry-debtors' })];
  const tree = buildGroupTree(groups, ledgers);
  assert.equal(tree.roots[0].ledgers.length, 1);
  assert.equal(tree.roots[0].ledgers[0].name, 'Alfa Provisions');
});

// ── Multiple roots ───────────────────────────────────────────────────────────

test('multiple root groups are never conflated into one subtree', () => {
  const groups = [
    group(1, 'g-current-assets', 'Current Assets', { isRoot: true, depth: 0 }),
    group(2, 'g-bank', 'Bank Accounts', { parentGuid: 'g-current-assets', depth: 1 }),
    group(3, 'g-capital-account', 'Capital Account', { isRoot: true, depth: 0 }),
    group(4, 'g-reserves', 'Reserves', { parentGuid: 'g-capital-account', depth: 1 }),
  ];
  const tree = buildGroupTree(groups, []);
  assert.equal(tree.roots.length, 2);
  const byName = new Map(tree.roots.map((r) => [r.name, r]));
  assert.equal(byName.get('Current Assets')!.children.length, 1);
  assert.equal(byName.get('Current Assets')!.children[0].name, 'Bank Accounts');
  assert.equal(byName.get('Capital Account')!.children.length, 1);
  assert.equal(byName.get('Capital Account')!.children[0].name, 'Reserves');
});

// ── Reserved root ledger (Profit & Loss A/c) ────────────────────────────────

test('a reserved root ledger is a sibling to the group roots, never nested under any group', () => {
  const groups = [group(1, 'g-current-assets', 'Current Assets', { isRoot: true, depth: 0 })];
  const ledgers = [ledger(10, 'l-pl', 'Profit & Loss A/c', { isRoot: true })];
  const tree = buildGroupTree(groups, ledgers);
  assert.equal(tree.rootLedgers.length, 1);
  assert.equal(tree.rootLedgers[0].name, 'Profit & Loss A/c');
  assert.equal(tree.roots[0].ledgers.length, 0); // never attached under a group
  assert.deepEqual(tree.unplaced, { groups: [], ledgers: [] }); // not an orphan either
});

// ── Missing parent references (orphans) ─────────────────────────────────────

test('an orphan group (depth null, not root) is unplaced but keeps its own resolvable subtree', () => {
  const groups = [
    group(1, 'g-broken', 'Broken', { parentGuid: null, depth: null, rawParentName: 'Nonexistent' }),
    group(2, 'g-child-of-broken', 'Child of Broken', { parentGuid: 'g-broken', depth: null }),
  ];
  const tree = buildGroupTree(groups, []);
  assert.equal(tree.roots.length, 0);
  // Every depth-null group gets its own flat entry (deliberate, see
  // chart_tree.ts's module doc) — "Broken" AND "Child of Broken" both
  // appear directly in the flat list, and "Child of Broken" is ALSO nested
  // under "Broken"'s own children — nothing is lost either way.
  assert.equal(tree.unplaced.groups.length, 2);
  const broken = tree.unplaced.groups.find((g) => g.name === 'Broken')!;
  assert.equal(broken.depth, null);
  assert.equal(broken.rawParentName, 'Nonexistent');
  assert.equal(broken.children.length, 1);
  assert.equal(broken.children[0].name, 'Child of Broken');
});

test('an orphan ledger (no resolved parent group, not a root ledger) is unplaced, never dropped', () => {
  const ledgers = [ledger(10, 'l-mystery', 'Mystery Ledger', { parentGroupGuid: null, rawParentName: 'Nonexistent Group' })];
  const tree = buildGroupTree([], ledgers);
  assert.equal(tree.unplaced.ledgers.length, 1);
  assert.equal(tree.unplaced.ledgers[0].name, 'Mystery Ledger');
  assert.equal(tree.unplaced.ledgers[0].rawParentName, 'Nonexistent Group');
});

// ── Cycles ───────────────────────────────────────────────────────────────────

test('a cycle of two groups is unplaced, not nested circularly, and does not hang', () => {
  const groups = [
    group(1, 'g-y', 'Y', { parentGuid: 'g-z', depth: null }),
    group(2, 'g-z', 'Z', { parentGuid: 'g-y', depth: null }),
  ];
  const tree = buildGroupTree(groups, []);
  assert.equal(tree.roots.length, 0);
  assert.equal(tree.unplaced.groups.length, 2);
  // Neither node's subtree recurses back into itself — each has at most the
  // other as a (cycle-guarded) child, never an infinite/circular structure.
  const names = tree.unplaced.groups.map((g) => g.name).sort();
  assert.deepEqual(names, ['Y', 'Z']);
});

test('a longer cycle (3 groups) with an external entry chain terminates and is fully represented', () => {
  const groups = [
    group(1, 'g-start', 'Start', { parentGuid: 'g-a', depth: null }), // feeds into the cycle, itself not cyclic
    group(2, 'g-a', 'A', { parentGuid: 'g-b', depth: null }),
    group(3, 'g-b', 'B', { parentGuid: 'g-c', depth: null }),
    group(4, 'g-c', 'C', { parentGuid: 'g-a', depth: null }),
  ];
  const tree = buildGroupTree(groups, []);
  assert.equal(tree.roots.length, 0);
  // All four are depth-null (per chart_hierarchy.ts's own rule) and so all
  // appear somewhere in `unplaced` — "Start" at the top of its own chain,
  // reachable down into the cycle without ever looping.
  const allNames = new Set<string>();
  const collect = (nodes: ReturnType<typeof buildGroupTree>['unplaced']['groups']): void => {
    for (const n of nodes) { allNames.add(n.name); collect(n.children); }
  };
  collect(tree.unplaced.groups);
  assert.deepEqual([...allNames].sort(), ['A', 'B', 'C', 'Start']);
});

// ── Duplicate / invalid identities ──────────────────────────────────────────

test('a duplicate GUID among groups throws rather than silently overwriting one', () => {
  const groups = [
    group(1, 'g-dup', 'First', { isRoot: true, depth: 0 }),
    group(2, 'g-dup', 'Second', { isRoot: true, depth: 0 }),
  ];
  assert.throws(() => buildGroupTree(groups, []), /duplicate group GUID/);
});

test('a duplicate GUID among ledgers throws rather than silently overwriting one', () => {
  const ledgers = [
    ledger(10, 'l-dup', 'First', { isRoot: true }),
    ledger(11, 'l-dup', 'Second', { isRoot: true }),
  ];
  assert.throws(() => buildGroupTree([], ledgers), /duplicate ledger GUID/);
});

test('duplicate NAMES (different GUIDs) never affect tree assembly — it is entirely GUID-keyed', () => {
  const groups = [
    group(1, 'g-current-assets', 'Current Assets', { isRoot: true, depth: 0 }),
    group(2, 'g-rent-1', 'Rent', { parentGuid: 'g-current-assets', depth: 1 }),
    group(3, 'g-rent-2', 'Rent', { parentGuid: 'g-current-assets', depth: 1 }),
  ];
  const tree = buildGroupTree(groups, []);
  assert.equal(tree.roots[0].children.length, 2);
  assert.deepEqual(tree.roots[0].children.map((c) => c.guid).sort(), ['g-rent-1', 'g-rent-2']);
});

// ── No mutation of the input ─────────────────────────────────────────────────

test('buildGroupTree never mutates its input arrays or objects', () => {
  const groups = [group(1, 'g-current-assets', 'Current Assets', { isRoot: true, depth: 0 })];
  const ledgers = [ledger(10, 'l-alfa', 'Alfa', { parentGroupGuid: 'g-current-assets' })];
  const groupsCopy = JSON.parse(JSON.stringify(groups));
  const ledgersCopy = JSON.parse(JSON.stringify(ledgers));
  buildGroupTree(groups, ledgers);
  assert.deepEqual(groups, groupsCopy);
  assert.deepEqual(ledgers, ledgersCopy);
});
