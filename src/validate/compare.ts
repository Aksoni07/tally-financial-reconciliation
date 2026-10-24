/**
 * Pure comparison logic for report-line validation.
 *
 * No I/O — fully unit-testable in isolation.
 *
 * Matching strategy
 * ─────────────────
 * Primary key: composite (lineLabel, isGroupTotal).
 *
 * Rationale:
 *   line_order is a 1-based positional index derived from the order Tally
 *   returns elements in the XML. It shifts whenever lines are inserted or
 *   removed above a given account. lineLabel (the display account name) is
 *   the most semantically stable identifier available from the Tally XML.
 *   isGroupTotal (BSMAINAMT vs PLSUBAMT/BSSUBAMT) distinguishes a group
 *   header from a detail row that happens to share the same display name.
 *
 * Algorithm (two passes):
 *
 *   Pass 1 — label-based matching:
 *     For each (lineLabel, isGroupTotal) key present in BOTH stored and live:
 *       If exactly one stored and one live entry → paired directly.
 *       If duplicates exist (unusual but possible if Tally returns the same
 *       account name twice at the same level) → pairs are matched in
 *       ascending line_order order within that label group. This is
 *       best-effort for degenerate cases; the limitation is documented below.
 *       Excess entries within a group that cannot be paired → ONLY_IN_DB
 *       or ONLY_IN_TALLY respectively.
 *
 *   Pass 2 — positional fallback for unmatched lines:
 *     Of the lines not consumed in pass 1:
 *       Stored line at position X AND live line at position X → STRUCTURAL_CHANGE
 *         (same slot in the report, different account — indicates a rename or
 *         layout change at that position).
 *       Stored line with no corresponding live line at any position → ONLY_IN_DB.
 *       Live line with no corresponding stored line at any position → ONLY_IN_TALLY.
 *
 * Limitation — duplicate labels:
 *   If two stored lines have identical (lineLabel, isGroupTotal) and their
 *   counterparts in the live report are at different line_order positions,
 *   the positional pairing within the group is arbitrary. No workaround is
 *   possible without a stable unique identifier, which Tally's XML does not
 *   provide.
 *
 * Decimal comparison — no floating-point arithmetic
 * ──────────────────────────────────────────────────
 * Amounts are compared via normalizeDecimal(), which reduces both sides to a
 * canonical string form by stripping trailing fractional zeros and leading
 * integer zeros. This makes "100.00", "100.0", and "100" compare as equal
 * without any call to Number(), parseFloat(), or arithmetic.
 *
 * The original raw amount strings (verbatim from Tally XML) are preserved in
 * storedAmount and liveAmount on each LineDetail for auditability.
 *
 * STRUCTURAL_CHANGE counts as a failure in the overall status.
 */

import { RawReportLine } from '../tally/types';
import { StoredLine } from './load';

export type LineResult =
  | 'MATCH'
  | 'NULL_MATCH'
  | 'MISMATCH'
  | 'ONLY_IN_DB'
  | 'ONLY_IN_TALLY'
  | 'STRUCTURAL_CHANGE';

export interface LineDetail {
  lineOrder:    number;
  /** Account label from the stored snapshot. */
  lineLabel:    string;
  isGroupTotal: boolean;
  result:       LineResult;
  /** Verbatim raw_amount string from the original stored snapshot (for audit). */
  storedAmount: string | null;
  /** Verbatim rawAmount string from the current live Tally response (for audit). */
  liveAmount:   string | null;
  /**
   * Account label from the live Tally response.
   * Only present for STRUCTURAL_CHANGE entries, where lineLabel (stored) and
   * liveLineLabel (live) differ at the same report position.
   * Undefined for all other result types.
   */
  liveLineLabel?: string;
}

export interface CompareResult {
  status:      'PASS' | 'FAIL';
  /** Lines where both stored and live amounts are non-null and equal. */
  matched:     number;
  /**
   * Lines where both stored and live amounts are null.
   * Consistent absence — not a numerical verification.
   * Kept separate from `matched` so callers can distinguish "2 numeric matches"
   * from "8 matches of which 6 were blank-to-blank".
   */
  nullMatches: number;
  mismatches:  number;
  onlyInDb:    number;
  onlyInTally: number;
  details:     LineDetail[];
}

// ── Decimal normalisation ─────────────────────────────────────────────────────

/**
 * Reduce a decimal string to a canonical form for exact equality testing.
 *
 * No Number(), no parseFloat(), no arithmetic.
 *
 * Examples:
 *   "100.00"        → "100"
 *   "100.0"         → "100"
 *   "100"           → "100"
 *   "15828135.60"   → "15828135.6"
 *   "-20580889.95"  → "-20580889.95"
 *   "-681732.00"    → "-681732"
 *   "0.00"          → "0"
 *   "0"             → "0"
 *   "-0.00"         → "0"   (negative zero normalises to zero)
 */
export function normalizeDecimal(s: string): string {
  const trimmed = s.trim();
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

  // Remove leading zeros from integer part, keeping at least '0'.
  const normInt  = intPart.replace(/^0+/, '') || '0';
  // Remove trailing zeros from fractional part.
  const normFrac = fracPart.replace(/0+$/, '');

  const canonical = normFrac ? `${normInt}.${normFrac}` : normInt;

  // Normalise negative zero to plain zero.
  return (negative && canonical !== '0') ? `-${canonical}` : canonical;
}

/**
 * Return true if a stored NUMERIC(20,2) amount and a live rawAmount string
 * represent the same decimal value.
 *
 * null === null → true   (both absent: consistent)
 * null vs non-null → false  (one absent, one present: inconsistent)
 *
 * Note: callers that need to distinguish a genuine numeric match from a
 * null-to-null match should additionally check whether stored is null after
 * receiving true.  compareLines does this to emit NULL_MATCH vs MATCH.
 */
export function amountsMatch(stored: string | null, live: string | null): boolean {
  if (stored === null && live === null) return true;
  if (stored === null || live === null) return false;
  return normalizeDecimal(stored) === normalizeDecimal(live);
}

// ── Core comparison ───────────────────────────────────────────────────────────

export function compareLines(
  stored: StoredLine[],
  live:   RawReportLine[],
): CompareResult {
  const details:     LineDetail[] = [];
  let matched     = 0;
  let nullMatches = 0;
  let mismatches  = 0;
  let onlyInDb    = 0;
  let onlyInTally = 0;

  // ── Build label-keyed groups ──────────────────────────────────────────────
  const labelKey = (label: string, isGroupTotal: boolean): string =>
    `${isGroupTotal ? '1' : '0'}|${label}`;

  const storedByLabel = new Map<string, StoredLine[]>();
  for (const s of stored) {
    const k = labelKey(s.lineLabel, s.isGroupTotal);
    const g = storedByLabel.get(k);
    if (g) g.push(s); else storedByLabel.set(k, [s]);
  }

  const liveByLabel = new Map<string, RawReportLine[]>();
  for (const l of live) {
    const k = labelKey(l.lineLabel, l.isGroupTotal);
    const g = liveByLabel.get(k);
    if (g) g.push(l); else liveByLabel.set(k, [l]);
  }

  const matchedStoredOrders = new Set<number>();
  const matchedLiveOrders   = new Set<number>();

  // ── Pass 1: label-based matching ──────────────────────────────────────────
  for (const [key, storedGroup] of storedByLabel) {
    const liveGroup = liveByLabel.get(key);
    if (!liveGroup) continue; // will be handled as ONLY_IN_DB in pass 2

    // Within each label group, match pairs in ascending line_order order.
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
        // amountsMatch(null, null) === true; both absent — not a numeric check.
        nullMatches++;
        lineResult = 'NULL_MATCH';
      } else {
        matched++;
        lineResult = 'MATCH';
      }

      details.push({
        lineOrder:    s.lineOrder,
        lineLabel:    s.lineLabel,
        isGroupTotal: s.isGroupTotal,
        result:       lineResult,
        storedAmount: s.rawAmount,
        liveAmount:   l.rawAmount,
      });
    }

    // Excess stored entries in this label group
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

    // Excess live entries in this label group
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

  // ── Pass 2: positional fallback for remaining unmatched lines ─────────────
  const unmatchedStored = stored.filter((s) => !matchedStoredOrders.has(s.lineOrder));
  const unmatchedLive   = live  .filter((l) => !matchedLiveOrders  .has(l.lineOrder));

  // Index unmatched stored lines by position for O(1) lookup.
  const unmatchedStoredByOrder = new Map<number, StoredLine>();
  for (const s of unmatchedStored) unmatchedStoredByOrder.set(s.lineOrder, s);

  const usedAsStructural = new Set<number>(); // stored line_orders used in STRUCTURAL_CHANGE

  for (const l of unmatchedLive) {
    const s = unmatchedStoredByOrder.get(l.lineOrder);
    if (s) {
      // Same position, different account name → layout/rename at this slot.
      usedAsStructural.add(s.lineOrder);
      mismatches++; // STRUCTURAL_CHANGE is a failure
      details.push({
        lineOrder:    s.lineOrder,
        lineLabel:    s.lineLabel,    // stored account label
        isGroupTotal: s.isGroupTotal,
        result:       'STRUCTURAL_CHANGE',
        storedAmount: s.rawAmount,
        liveAmount:   l.rawAmount,
        liveLineLabel: l.lineLabel,  // live account label — what replaced it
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

  // Remaining unmatched stored lines not consumed as STRUCTURAL_CHANGE.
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

  // Sort final detail list by line_order for consistent, predictable output.
  details.sort((a, b) => a.lineOrder - b.lineOrder);

  const status: 'PASS' | 'FAIL' =
    mismatches === 0 && onlyInDb === 0 && onlyInTally === 0 ? 'PASS' : 'FAIL';

  return { status, matched, nullMatches, mismatches, onlyInDb, onlyInTally, details };
}
