import { FetchReportOptions, postRawRequest } from '../tally/client';
import { buildGroupCollectionRequest, buildLedgerCollectionRequest } from '../tally/requests';
import { parseGroups, parseLedgers } from '../tally/chart_parser';
import { buildChartHierarchy, ResolvedGroup, ResolvedLedger } from '../extract/chart_hierarchy';
import { normalizeParentLabel } from '../extract/chart_match';

export interface LiveChart {
  groups:  ResolvedGroup[];
  ledgers: ResolvedLedger[];
}

export async function fetchLiveChart(
  companyName: string,
  fromDateTally: string,
  toDateTally: string,
  fetchOptions: FetchReportOptions,
): Promise<LiveChart> {
  const [groupRaw, ledgerRaw] = await Promise.all([
    postRawRequest(buildGroupCollectionRequest(companyName), fetchOptions),
    postRawRequest(buildLedgerCollectionRequest(fromDateTally, toDateTally), fetchOptions),
  ]);
  const hierarchy = buildChartHierarchy(parseGroups(groupRaw.rawResponse), parseLedgers(ledgerRaw.rawResponse));
  return { groups: hierarchy.groups, ledgers: hierarchy.ledgers };
}

export type GuidResolution =
  | { status: 'RESOLVED'; guid: string }
  | { status: 'UNRESOLVED'; reason: string };

/** Group names are unique company-wide in Tally, so this lookup is always 0-or-1. */
export function resolveGroupGuid(label: string, chart: LiveChart): GuidResolution {
  const name = normalizeParentLabel(label);
  const matches = chart.groups.filter((g) => g.name === name);

  if (matches.length === 0) {
    return { status: 'UNRESOLVED', reason: `no live group named "${name}" (likely a computed caption, e.g. Gross Profit/Net Profit)` };
  }
  if (matches.length > 1) {
    return { status: 'UNRESOLVED', reason: `${matches.length} live groups named "${name}" — Tally should prevent this; never guessed` };
  }
  return { status: 'RESOLVED', guid: matches[0].guid };
}

export function resolveDetailLineGuid(label: string, parentLabel: string, chart: LiveChart): GuidResolution {
  const name = label.trim();
  const parentName = normalizeParentLabel(parentLabel);
  const candidates = chart.ledgers.filter((l) => l.name === name);

  if (candidates.length === 0) {
    return resolveGroupGuid(label, chart);
  }

  const groupByGuid = new Map(chart.groups.map((g) => [g.guid, g]));
  const hasAncestorNamed = (startGuid: string | null): boolean => {
    let guid = startGuid;
    for (let hops = 0; guid !== null && hops < 100; hops++) {
      const g = groupByGuid.get(guid);
      if (!g) return false;
      if (g.name === parentName) return true;
      guid = g.parentGuid;
    }
    return false;
  };

  const matching = candidates.filter((c) => hasAncestorNamed(c.parentGroupGuid));

  if (matching.length === 1) return { status: 'RESOLVED', guid: matching[0].guid };
  if (matching.length > 1) {
    return {
      status: 'UNRESOLVED',
      reason: `${matching.length} live ledgers named "${name}" resolve under report parent "${parentName}" — Tally should prevent this; never guessed`,
    };
  }
  return { status: 'UNRESOLVED', reason: `ledger "${name}" exists but not under report parent "${parentName}" at any level` };
}
