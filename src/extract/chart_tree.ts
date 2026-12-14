import { ResolvedGroup, ResolvedLedger } from './chart_hierarchy';

export interface GroupTreeLedgerNode {
  id: number;
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  rawName: string;
  isRoot: boolean;
  /** Raw, unresolved parent text this ledger carried (audit trail) — only meaningful when unplaced. */
  rawParentName: string;
  rawOpening: string | null;
  openingBalance: string | null;
  rawClosing: string | null;
  closingBalance: string | null;
}

export interface GroupTreeNode {
  id: number;
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  rawName: string;
  isRoot: boolean;
  /** Steps from a root (root = 0). Null for an unplaced node (orphan, or in/above a cycle). */
  depth: number | null;
  /** Raw, unresolved parent text this group carried (audit trail) — only meaningful when unplaced. */
  rawParentName: string;
  children: GroupTreeNode[];
  ledgers: GroupTreeLedgerNode[];
}

export interface ChartTree {
  roots: GroupTreeNode[];

  rootLedgers: GroupTreeLedgerNode[];

  unplaced: {
    groups: GroupTreeNode[];
    ledgers: GroupTreeLedgerNode[];
  };
}


function assertNoDuplicateGuids(items: { guid: string }[], subject: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.guid)) {
      throw new Error(`buildGroupTree: duplicate ${subject} GUID "${item.guid}" in input — would overwrite one silently`);
    }
    seen.add(item.guid);
  }
}

function toLedgerNode(l: ResolvedLedger & { id: number }): GroupTreeLedgerNode {
  return {
    id: l.id, guid: l.guid, masterId: l.masterId, alterId: l.alterId,
    name: l.name, rawName: l.rawName, isRoot: l.isRoot, rawParentName: l.rawParentName,
    rawOpening: l.rawOpening, openingBalance: l.openingBalance,
    rawClosing: l.rawClosing, closingBalance: l.closingBalance,
  };
}

export function buildGroupTree(
  groups: (ResolvedGroup & { id: number })[],
  ledgers: (ResolvedLedger & { id: number })[],
): ChartTree {
  assertNoDuplicateGuids(groups, 'group');
  assertNoDuplicateGuids(ledgers, 'ledger');

  const childrenByParent = new Map<string, (ResolvedGroup & { id: number })[]>();
  for (const g of groups) {
    if (g.parentGuid === null) continue;
    const list = childrenByParent.get(g.parentGuid);
    if (list) list.push(g); else childrenByParent.set(g.parentGuid, [g]);
  }
  const ledgersByParentGroup = new Map<string, (ResolvedLedger & { id: number })[]>();
  const rootLedgerInputs: (ResolvedLedger & { id: number })[] = [];
  const orphanLedgerInputs: (ResolvedLedger & { id: number })[] = [];
  for (const l of ledgers) {
    if (l.isRoot) { rootLedgerInputs.push(l); continue; }
    if (l.parentGroupGuid === null) { orphanLedgerInputs.push(l); continue; }
    const list = ledgersByParentGroup.get(l.parentGroupGuid);
    if (list) list.push(l); else ledgersByParentGroup.set(l.parentGroupGuid, [l]);
  }

  function buildPlacedNode(g: ResolvedGroup & { id: number }): GroupTreeNode {
    const children = (childrenByParent.get(g.guid) ?? [])
      .filter((c) => c.depth !== null)
      .map(buildPlacedNode);
    const ledgerNodes = (ledgersByParentGroup.get(g.guid) ?? []).map(toLedgerNode);
    return {
      id: g.id, guid: g.guid, masterId: g.masterId, alterId: g.alterId,
      name: g.name, rawName: g.rawName, isRoot: g.isRoot, depth: g.depth,
      rawParentName: g.rawParentName, children, ledgers: ledgerNodes,
    };
  }

  const roots = groups.filter((g) => g.isRoot && g.depth !== null).map(buildPlacedNode);

  // Assembled with a visited-set so a cycle among unplaced groups can never recurse forever.
  const unplacedGuids = new Set(groups.filter((g) => g.depth === null).map((g) => g.guid));
  function buildUnplacedNode(g: ResolvedGroup & { id: number }, visiting: Set<string>): GroupTreeNode {
    const childCandidates = (childrenByParent.get(g.guid) ?? []).filter((c) => unplacedGuids.has(c.guid));
    const children: GroupTreeNode[] = [];
    for (const c of childCandidates) {
      if (visiting.has(c.guid)) continue; // cycle guard — never re-enter a node already on this path
      children.push(buildUnplacedNode(c, new Set(visiting).add(c.guid)));
    }
    const ledgerNodes = (ledgersByParentGroup.get(g.guid) ?? []).map(toLedgerNode);
    return {
      id: g.id, guid: g.guid, masterId: g.masterId, alterId: g.alterId,
      name: g.name, rawName: g.rawName, isRoot: g.isRoot, depth: null,
      rawParentName: g.rawParentName, children, ledgers: ledgerNodes,
    };
  }

  // A pure cycle has no single "top," so every depth-null group gets its own top-level entry here too.
  const unplacedGroups = groups
    .filter((g) => g.depth === null)
    .map((g) => buildUnplacedNode(g, new Set([g.guid])));

  return {
    roots,
    rootLedgers: rootLedgerInputs.map(toLedgerNode),
    unplaced: {
      groups: unplacedGroups,
      ledgers: orphanLedgerInputs.map(toLedgerNode),
    },
  };
}
