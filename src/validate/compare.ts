import { RawReportLine } from '../tally/types';
import { StoredLine } from './load';
import { toPlainDecimal } from '../tally/amount';

export type LineResult =
  | 'MATCH'
  | 'NULL_MATCH'
  | 'MISMATCH'
  | 'ONLY_IN_DB'
  | 'ONLY_IN_TALLY'
  | 'STRUCTURAL_CHANGE';

export interface LineDetail {
  lineOrder:    number;
  lineLabel:    string;
  isGroupTotal: boolean;
  result:       LineResult;
  storedAmount: string | null;
  liveAmount:   string | null;
  liveLineLabel?: string;
  level?: 'DETAIL';
  renamedTo?: string;
}

export interface CompareResult {
  status:      'PASS' | 'FAIL' | 'INCONCLUSIVE';
  matched:     number;
  nullMatches: number;
  activityMatches: number;
  mismatches:  number;
  onlyInDb:    number;
  onlyInTally: number;
  details:     LineDetail[];
  inconclusiveReason?: string;
}


export function normalizeDecimal(s: string): string {
  const trimmed = toPlainDecimal(s);
  if (trimmed === '' || trimmed === '-') return '0';

  const negative = trimmed.startsWith('-');
  const abs      = negative ? trimmed.slice(1) : trimmed;

  const dotPos = abs.indexOf('.');
  let intPart: string;
  let fracPart: string;

  if (dotPos === -1) {
    intPart  = abs;
    fracPart = '';
  } else {
    intPart  = abs.slice(0, dotPos);
    fracPart = abs.slice(dotPos + 1);
  }

  const normInt  = intPart.replace(/^0+/, '') || '0';
  const normFrac = fracPart.replace(/0+$/, '');

  const canonical = normFrac ? `${normInt}.${normFrac}` : normInt;

  return (negative && canonical !== '0') ? `-${canonical}` : canonical;
}

export function amountsMatch(stored: string | null, live: string | null): boolean {
  if (stored === null && live === null) return true;
  if (stored === null || live === null) return false;
  return normalizeDecimal(stored) === normalizeDecimal(live);
}

export function compareLines(
  stored: StoredLine[],
  live:   RawReportLine[],
): CompareResult {
  const details:     LineDetail[] = [];
  let matched     = 0;
  let nullMatches = 0;
  let activityMatches = 0;
  let mismatches  = 0;
  let onlyInDb    = 0;
  let onlyInTally = 0;

  const labelKey = (label: string, isGroupTotal: boolean): string =>
    `${isGroupTotal ? '1' : '0'}|${label}`;


  // Falls back to label matching for computed captions like "Gross Profit", which have no GUID.
  const identityKey = (guid: string | null | undefined, label: string, isGroupTotal: boolean): string =>
    guid != null ? `GUID|${guid}` : `LABEL|${labelKey(label, isGroupTotal)}`;

  const storedByIdentity = new Map<string, StoredLine[]>();
  for (const s of stored) {
    const k = identityKey(s.guid, s.lineLabel, s.isGroupTotal);
    const g = storedByIdentity.get(k);
    if (g) g.push(s); else storedByIdentity.set(k, [s]);
  }

  const liveByIdentity = new Map<string, RawReportLine[]>();
  for (const l of live) {
    const k = identityKey(l.guid, l.lineLabel, l.isGroupTotal);
    const g = liveByIdentity.get(k);
    if (g) g.push(l); else liveByIdentity.set(k, [l]);
  }

  const matchedStoredOrders = new Set<number>();
  const matchedLiveOrders   = new Set<number>();

  for (const [key, storedGroup] of storedByIdentity) {
    const liveGroup = liveByIdentity.get(key);
    if (!liveGroup) continue; // handled as ONLY_IN_DB in pass 2

    const sortedS = [...storedGroup].sort((a, b) => a.lineOrder - b.lineOrder);
    const sortedL = [...liveGroup  ].sort((a, b) => a.lineOrder - b.lineOrder);
    const pairs   = Math.min(sortedS.length, sortedL.length);

    for (let i = 0; i < pairs; i++) {
      const s = sortedS[i];
      const l = sortedL[i];
      matchedStoredOrders.add(s.lineOrder);
      matchedLiveOrders  .add(l.lineOrder);

      const isMatch = amountsMatch(s.amount, l.rawAmount);
      let lineResult: LineResult;
      if (!isMatch) {
        mismatches++;
        lineResult = 'MISMATCH';
      } else if (s.amount === null) {
        nullMatches++;
        lineResult = 'NULL_MATCH';
      } else {
        matched++;
        if (s.isGroupTotal && normalizeDecimal(s.amount!) !== '0') activityMatches++;
        lineResult = 'MATCH';
      }

      details.push({
        lineOrder:    s.lineOrder,
        lineLabel:    s.lineLabel,
        isGroupTotal: s.isGroupTotal,
        result:       lineResult,
        storedAmount: s.rawAmount,
        liveAmount:   l.rawAmount,
        ...(s.guid != null && l.lineLabel !== s.lineLabel ? { renamedTo: l.lineLabel } : {}),
      });
    }

    for (let i = pairs; i < sortedS.length; i++) {
      const s = sortedS[i];
      matchedStoredOrders.add(s.lineOrder);
      onlyInDb++;
      details.push({
        lineOrder:    s.lineOrder,
        lineLabel:    s.lineLabel,
        isGroupTotal: s.isGroupTotal,
        result:       'ONLY_IN_DB',
        storedAmount: s.rawAmount,
        liveAmount:   null,
      });
    }

    for (let i = pairs; i < sortedL.length; i++) {
      const l = sortedL[i];
      matchedLiveOrders.add(l.lineOrder);
      onlyInTally++;
      details.push({
        lineOrder:    l.lineOrder,
        lineLabel:    l.lineLabel,
        isGroupTotal: l.isGroupTotal,
        result:       'ONLY_IN_TALLY',
        storedAmount: null,
        liveAmount:   l.rawAmount,
      });
    }
  }

  const unmatchedStored = stored.filter((s) => !matchedStoredOrders.has(s.lineOrder));
  const unmatchedLive   = live  .filter((l) => !matchedLiveOrders  .has(l.lineOrder));

  const unmatchedStoredByOrder = new Map<number, StoredLine>();
  for (const s of unmatchedStored) unmatchedStoredByOrder.set(s.lineOrder, s);

  const usedAsStructural = new Set<number>();

  for (const l of unmatchedLive) {
    const candidate = unmatchedStoredByOrder.get(l.lineOrder);
 
    const s = candidate && candidate.guid == null && l.guid == null ? candidate : undefined;
    if (s) {
      usedAsStructural.add(s.lineOrder);
      mismatches++;
      details.push({
        lineOrder:    s.lineOrder,
        lineLabel:    s.lineLabel,
        isGroupTotal: s.isGroupTotal,
        result:       'STRUCTURAL_CHANGE',
        storedAmount: s.rawAmount,
        liveAmount:   l.rawAmount,
        liveLineLabel: l.lineLabel,
      });
    } else {
      onlyInTally++;
      details.push({
        lineOrder:    l.lineOrder,
        lineLabel:    l.lineLabel,
        isGroupTotal: l.isGroupTotal,
        result:       'ONLY_IN_TALLY',
        storedAmount: null,
        liveAmount:   l.rawAmount,
      });
    }
  }

  for (const s of unmatchedStored) {
    if (usedAsStructural.has(s.lineOrder)) continue;
    onlyInDb++;
    details.push({
      lineOrder:    s.lineOrder,
      lineLabel:    s.lineLabel,
      isGroupTotal: s.isGroupTotal,
      result:       'ONLY_IN_DB',
      storedAmount: s.rawAmount,
      liveAmount:   null,
    });
  }

  details.sort((a, b) => a.lineOrder - b.lineOrder);

  const failed = mismatches > 0 || onlyInDb > 0 || onlyInTally > 0;
  let status: CompareResult['status'];
  let inconclusiveReason: string | undefined;
  if (failed) {
    status = 'FAIL';
  } else if (matched === 0) {
    status = 'INCONCLUSIVE';
    inconclusiveReason = 'no numeric amounts were compared';
  } else if (activityMatches === 0) {
    status = 'INCONCLUSIVE';
    inconclusiveReason =
      `only ${matched} numeric line(s) matched and none is a non-zero section ` +
      'total (such as Sales, Expenses or Capital Account); detail lines alone do ' +
      'not show activity in the requested period';
  } else {
    status = 'PASS';
  }

  return {
    status, matched, nullMatches, activityMatches,
    mismatches, onlyInDb, onlyInTally, details, inconclusiveReason,
  };
}
