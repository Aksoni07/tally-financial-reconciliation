import { RawChartGroup, RawChartLedger } from '../tally/chart_parser';

/** Tally's reserved "no parent" marker, after decodeCharRefs + trim. Not inferred — a fixed string. */
export const ROOT_PARENT_NAME = 'Primary';

export interface ResolvedGroup {
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  rawName: string;
  parentGuid: string | null;
  rawParentName: string;
  isRoot: boolean;
  // Null until resolved by a clean walk to a root; null for an orphan or any group in/above a cycle.
  depth: number | null;
}

export interface ResolvedLedger {
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  rawName: string;
  parentGroupGuid: string | null;
  rawParentName: string;
  //True when PARENT is the root marker, not a group (e.g. Tally's reserved "Profit & Loss A/c" ledger) — never flagged MISSING_PARENT/ORPHAN.
  isRoot: boolean;
  rawOpening: string | null;
  openingBalance: string | null;
  rawClosing: string | null;
  closingBalance: string | null;
  /** Set only when the window wasn't FY-anchored (see chart_fy_correction.ts); undefined = not attempted, null = no match for this GUID. */
  rawFyOpening?: string | null;
  fyOpeningBalance?: string | null;
  rawFyClosing?: string | null;
  fyClosingBalance?: string | null;
}

export type IntegrityIssueType = 'MISSING_PARENT' | 'DUPLICATE_NAME' | 'ORPHAN' | 'CYCLE';
export type IntegritySubjectTable = 'chart_groups' | 'chart_ledgers';

export interface IntegrityIssue {
  issueType: IntegrityIssueType;
  subjectTable: IntegritySubjectTable;
  subjectGuid: string;
  detail: string;
}

export interface ChartHierarchyResult {
  groups: ResolvedGroup[];
  ledgers: ResolvedLedger[];
  issues: IntegrityIssue[];
}

export function buildChartHierarchy(
  rawGroups: RawChartGroup[],
  rawLedgers: RawChartLedger[],
): ChartHierarchyResult {
  const issues: IntegrityIssue[] = [];

  const nameToGuid = new Map<string, string>();
  const duplicateNames = new Set<string>();
  for (const g of rawGroups) {
    if (nameToGuid.has(g.name)) {
      duplicateNames.add(g.name);
    } else {
      nameToGuid.set(g.name, g.guid);
    }
  }
  for (const g of rawGroups) {
    if (duplicateNames.has(g.name)) {
      issues.push({
        issueType: 'DUPLICATE_NAME',
        subjectTable: 'chart_groups',
        subjectGuid: g.guid,
        detail: `Group name "${g.name}" is shared by more than one group master record; ` +
          `parent resolution uses the first-seen GUID (${nameToGuid.get(g.name)}) for this name.`,
      });
    }
  }

  const groups: ResolvedGroup[] = rawGroups.map((g) => {
    const parentTrimmed = g.rawParentName.trim();
    const isRoot = parentTrimmed === ROOT_PARENT_NAME;
    let parentGuid: string | null = null;

    if (!isRoot) {
      const resolved = nameToGuid.get(parentTrimmed);
      if (resolved === undefined) {
        issues.push({
          issueType: 'MISSING_PARENT',
          subjectTable: 'chart_groups',
          subjectGuid: g.guid,
          detail: `Group "${g.name}" (${g.guid}) has PARENT "${parentTrimmed}", ` +
            'which does not match any extracted group name and is not the root marker.',
        });
      } else {
        parentGuid = resolved;
      }
    }

    if (!isRoot && parentGuid === null) {
      issues.push({
        issueType: 'ORPHAN',
        subjectTable: 'chart_groups',
        subjectGuid: g.guid,
        detail: `Group "${g.name}" (${g.guid}) has no resolved parent and is not a root group; ` +
          'its depth cannot be determined.',
      });
    }

    return {
      guid: g.guid, masterId: g.masterId, alterId: g.alterId,
      name: g.name, rawName: g.rawName,
      parentGuid, rawParentName: g.rawParentName, isRoot,
      depth: null, // resolved below, after cycle detection
    };
  });

  const byGuid = new Map(groups.map((g) => [g.guid, g]));

  const inCycle = new Set<string>();
  const depthOf = new Map<string, number>();

  for (const start of groups) {
    if (depthOf.has(start.guid) || inCycle.has(start.guid)) continue;

    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: ResolvedGroup | undefined = start;

    while (cur) {
      if (onPath.has(cur.guid)) {
        // Found a cycle; only record each GUID's issue once even if another chain re-discovers it later.
        const cycleStart = path.indexOf(cur.guid);
        const cycleGuids = path.slice(cycleStart);
        const newCycleGuids = cycleGuids.filter((guid) => !inCycle.has(guid));
        for (const guid of newCycleGuids) {
          const member = byGuid.get(guid);
          issues.push({
            issueType: 'CYCLE',
            subjectTable: 'chart_groups',
            subjectGuid: guid,
            detail: `Group "${member?.name ?? guid}" (${guid}) is part of a parent-reference cycle: ` +
              cycleGuids.map((g) => byGuid.get(g)?.name ?? g).join(' → ') + ` → ${member?.name ?? guid}.`,
          });
        }
        for (const guid of cycleGuids) inCycle.add(guid);
        break;
      }
      if (depthOf.has(cur.guid)) {
        // Walk reached a group already fully resolved on a previous pass.
        const base = depthOf.get(cur.guid)!;
        for (let k = path.length - 1; k >= 0; k--) {
          depthOf.set(path[k], base + (path.length - k));
        }
        break;
      }
      path.push(cur.guid);
      onPath.add(cur.guid);

      if (cur.isRoot) {
        depthOf.set(cur.guid, 0);
        for (let k = path.length - 2; k >= 0; k--) {
          depthOf.set(path[k], path.length - 1 - k);
        }
        break;
      }
      if (cur.parentGuid === null) {
        break;
      }
      cur = byGuid.get(cur.parentGuid);
    }
  }

  for (const g of groups) {
    g.depth = inCycle.has(g.guid) ? null : (depthOf.get(g.guid) ?? null);
  }

  const ledgers: ResolvedLedger[] = rawLedgers.map((l) => {
    const parentTrimmed = l.rawParentName.trim();
    const isRoot = parentTrimmed === ROOT_PARENT_NAME;
    let parentGroupGuid: string | null = null;

    if (!isRoot) {
      const resolved = nameToGuid.get(parentTrimmed);
      if (resolved === undefined) {
        issues.push({
          issueType: 'MISSING_PARENT',
          subjectTable: 'chart_ledgers',
          subjectGuid: l.guid,
          detail: `Ledger "${l.name}" (${l.guid}) has PARENT "${parentTrimmed}", ` +
            'which does not match any extracted group name and is not the root marker.',
        });
        issues.push({
          issueType: 'ORPHAN',
          subjectTable: 'chart_ledgers',
          subjectGuid: l.guid,
          detail: `Ledger "${l.name}" (${l.guid}) has no resolved parent group.`,
        });
      } else {
        parentGroupGuid = resolved;
      }
    }

    return {
      guid: l.guid, masterId: l.masterId, alterId: l.alterId,
      name: l.name, rawName: l.rawName,
      parentGroupGuid, rawParentName: l.rawParentName, isRoot,
      rawOpening: l.rawOpening, openingBalance: l.openingBalance,
      rawClosing: l.rawClosing, closingBalance: l.closingBalance,
    };
  });

  return { groups, ledgers, issues };
}
