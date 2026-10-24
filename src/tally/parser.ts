/**
 * Tally XML response parser.
 *
 * Converts raw XML from TallyPrime into arrays of RawReportLine.
 *
 * Design principles
 * ─────────────────
 * - parseTagValue: false  — all tag values stay as strings; no automatic
 *   float/boolean coercion.  This preserves exact decimal strings like
 *   "15828135.60" and avoids floating-point loss.
 * - isArray for alternating siblings — fast-xml-parser collects all
 *   DSPACCNAME/PLAMT (P&L) or BSNAME/BSAMT (Balance Sheet) elements at the
 *   same level into parallel arrays that are then zipped by index.
 * - Signs are stored exactly as returned by Tally — never negated.
 * - Empty elements → rawAmount = null.  Zero is never substituted silently.
 * - checkForTallyError is called before any structure is accessed so that
 *   Tally error payloads produce TallyResponseError, not TallyParseError.
 */

import { XMLParser } from 'fast-xml-parser';
import { RawReportLine, TallyParseError, TallyResponseError } from './types';

// ── Parsers ──────────────────────────────────────────────────────────────────

const PL_PARSER = new XMLParser({
  isArray:       (name) => name === 'DSPACCNAME' || name === 'PLAMT',
  parseTagValue: false,
  trimValues:    false,
});

const BS_PARSER = new XMLParser({
  isArray:       (name) => name === 'BSNAME' || name === 'BSAMT',
  parseTagValue: false,
  trimValues:    false,
});

// Generic parser used only for error detection (no isArray needed).
const ERR_PARSER = new XMLParser({
  parseTagValue: false,
  trimValues:    false,
});

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Recursively find the first object that contains both key1 and key2 as
 * arrays.  Used to locate the report data collection regardless of the exact
 * nesting path (ENVELOPE > BODY > DATA > COLLECTION, etc.).
 */
function findCollection(
  obj: unknown,
  key1: string,
  key2: string,
): Record<string, unknown> | null {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const o = obj as Record<string, unknown>;

  if (Array.isArray(o[key1]) && Array.isArray(o[key2])) return o;

  for (const v of Object.values(o)) {
    const result = findCollection(v, key1, key2);
    if (result !== null) return result;
  }

  return null;
}

/**
 * Convert a value returned by fast-xml-parser to a rawAmount string or null.
 *
 * - null/undefined → null
 * - value whose trimmed form is '' (empty element) → null
 * - any other value → String(value) verbatim (trimmed only at ends)
 */
function toRawAmount(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const s = String(value);
  return s.trim() === '' ? null : s;
}

/**
 * Extract the display name from a DSPACCNAME element value.
 * TallyPrime always nests text inside <DSPDISPNAME>.  Guard against the
 * degenerate case where the element contains plain text directly.
 */
function extractDisplayName(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim();
  if (entry !== null && typeof entry === 'object') {
    const o = entry as Record<string, unknown>;
    return String(o.DSPDISPNAME ?? '').trim();
  }
  return '';
}

// ── Error check ───────────────────────────────────────────────────────────────

/**
 * Inspect the XML for Tally error markers and throw TallyResponseError if
 * found.  Called before attempting to navigate the data structure so that
 * error payloads are not mistaken for parse failures.
 *
 * Tally error shapes:
 *   <ENVELOPE><RESPONSE>...</RESPONSE></ENVELOPE>
 *   <ENVELOPE><HEADER><LINEERROR>...</LINEERROR></HEADER></ENVELOPE>
 */
export function checkForTallyError(xml: string): void {
  // Fast-path: avoid a full parse on every successful response.
  if (!xml.includes('<RESPONSE>') && !xml.includes('<LINEERROR>')) return;

  let parsed: Record<string, unknown>;
  try {
    parsed = ERR_PARSER.parse(xml) as Record<string, unknown>;
  } catch {
    // If the XML is so broken we can't even parse for errors, let the
    // caller's parse attempt throw a TallyParseError.
    return;
  }

  const envelope = parsed?.ENVELOPE as Record<string, unknown> | undefined;
  if (!envelope) return;

  if (envelope.RESPONSE) {
    throw new TallyResponseError(`Tally error: ${envelope.RESPONSE}`);
  }

  const header = envelope.HEADER as Record<string, unknown> | undefined;
  if (header?.LINEERROR) {
    throw new TallyResponseError(`Tally error: ${header.LINEERROR}`);
  }

  // Fallback: the tag was in the XML but somehow not surfaced via the path
  // above.  Still treat it as an error response.
  if (xml.includes('<LINEERROR>')) {
    throw new TallyResponseError('Tally returned a LINEERROR response');
  }
}

// ── P&L parser ───────────────────────────────────────────────────────────────

/**
 * Parse a TallyPrime Profit & Loss XML response into RawReportLine[].
 *
 * XML structure expected:
 *   Alternating <DSPACCNAME>/<PLAMT> siblings inside a COLLECTION element.
 *   Each PLAMT may contain one or both of:
 *     <BSMAINAMT> — group header total  (isGroupTotal = true)
 *     <PLSUBAMT>  — detail line         (isGroupTotal = false)
 *
 *   Real TallyPrime responses include both tags in every PLAMT element;
 *   one carries the amount and the other is empty.  Selection is by
 *   content (toRawAmount result), not by tag presence.
 *
 *   If both tags are blank, BSMAINAMT is preferred (group total by
 *   convention).  If both are populated, TallyParseError is thrown
 *   because the result would be ambiguous.
 *
 * @throws TallyResponseError  If Tally returned an error payload.
 * @throws TallyParseError     If the XML does not match the expected structure.
 */
export function parseProfitAndLoss(xml: string): RawReportLine[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = PL_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse P&L XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const collection = findCollection(parsed, 'DSPACCNAME', 'PLAMT');
  if (!collection) {
    throw new TallyParseError(
      'P&L response is missing DSPACCNAME/PLAMT arrays — unexpected structure',
    );
  }

  const names   = collection.DSPACCNAME as unknown[];
  const amounts = collection.PLAMT      as Record<string, unknown>[];

  if (names.length !== amounts.length) {
    throw new TallyParseError(
      `P&L parse error: ${names.length} name entries but ${amounts.length} amount entries`,
    );
  }

  const lines: RawReportLine[] = [];

  for (let i = 0; i < names.length; i++) {
    const nameEntry = names[i];
    const amtEntry  = amounts[i];

    const lineLabel = extractDisplayName(nameEntry);

    let isGroupTotal: boolean;
    let amountField: string;
    let rawAmount: string | null;

    const hasBsMain = amtEntry.BSMAINAMT !== undefined;
    const hasPlSub  = amtEntry.PLSUBAMT  !== undefined;

    if (!hasBsMain && !hasPlSub) {
      throw new TallyParseError(
        `P&L line ${i + 1} ("${lineLabel}"): PLAMT has neither BSMAINAMT nor PLSUBAMT`,
      );
    }

    const bsMainVal = hasBsMain ? toRawAmount(amtEntry.BSMAINAMT) : null;
    const plSubVal  = hasPlSub  ? toRawAmount(amtEntry.PLSUBAMT)  : null;

    if (bsMainVal !== null && plSubVal !== null) {
      throw new TallyParseError(
        `P&L line ${i + 1} ("${lineLabel}"): ` +
        'PLAMT has both BSMAINAMT and PLSUBAMT populated — ambiguous',
      );
    }

    // Select by content.  If both are blank and BSMAINAMT tag is present,
    // fall back to BSMAINAMT (group total by convention).
    if (bsMainVal !== null || (hasBsMain && plSubVal === null)) {
      isGroupTotal = true;
      amountField  = 'BSMAINAMT';
      rawAmount    = bsMainVal;
    } else {
      isGroupTotal = false;
      amountField  = 'PLSUBAMT';
      rawAmount    = plSubVal;
    }

    lines.push({
      lineOrder: i + 1,
      lineLabel,
      isGroupTotal,
      amountField,
      rawAmount,
    });
  }

  return lines;
}

// ── Balance Sheet parser ──────────────────────────────────────────────────────

/**
 * Parse a TallyPrime Balance Sheet XML response into RawReportLine[].
 *
 * XML structure expected:
 *   Alternating <BSNAME>/<BSAMT> siblings inside a COLLECTION element.
 *   Each BSNAME contains one <DSPACCNAME> which contains <DSPDISPNAME>.
 *   Each BSAMT may contain one or both of:
 *     <BSMAINAMT> — group header total  (isGroupTotal = true)
 *     <BSSUBAMT>  — detail line         (isGroupTotal = false)
 *
 *   Same dual-tag selection rules as parseProfitAndLoss: content-based,
 *   BSMAINAMT preferred when both blank, TallyParseError when both populated.
 *
 * @throws TallyResponseError  If Tally returned an error payload.
 * @throws TallyParseError     If the XML does not match the expected structure.
 */
export function parseBalanceSheet(xml: string): RawReportLine[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = BS_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse Balance Sheet XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const collection = findCollection(parsed, 'BSNAME', 'BSAMT');
  if (!collection) {
    throw new TallyParseError(
      'Balance Sheet response is missing BSNAME/BSAMT arrays — unexpected structure',
    );
  }

  const names   = collection.BSNAME as Record<string, unknown>[];
  const amounts = collection.BSAMT  as Record<string, unknown>[];

  if (names.length !== amounts.length) {
    throw new TallyParseError(
      `Balance Sheet parse error: ${names.length} name entries but ${amounts.length} amount entries`,
    );
  }

  const lines: RawReportLine[] = [];

  for (let i = 0; i < names.length; i++) {
    const bsName   = names[i];
    const amtEntry = amounts[i];

    // BSNAME > DSPACCNAME > DSPDISPNAME
    const dspaccname = bsName?.DSPACCNAME;
    const lineLabel  = extractDisplayName(dspaccname);

    let isGroupTotal: boolean;
    let amountField: string;
    let rawAmount: string | null;

    const hasBsMain = amtEntry.BSMAINAMT !== undefined;
    const hasBsSub  = amtEntry.BSSUBAMT  !== undefined;

    if (!hasBsMain && !hasBsSub) {
      throw new TallyParseError(
        `Balance Sheet line ${i + 1} ("${lineLabel}"): BSAMT has neither BSMAINAMT nor BSSUBAMT`,
      );
    }

    const bsMainVal = hasBsMain ? toRawAmount(amtEntry.BSMAINAMT) : null;
    const bsSubVal  = hasBsSub  ? toRawAmount(amtEntry.BSSUBAMT)  : null;

    if (bsMainVal !== null && bsSubVal !== null) {
      throw new TallyParseError(
        `Balance Sheet line ${i + 1} ("${lineLabel}"): ` +
        'BSAMT has both BSMAINAMT and BSSUBAMT populated — ambiguous',
      );
    }

    // Select by content.  If both are blank and BSMAINAMT tag is present,
    // fall back to BSMAINAMT (group total by convention).
    if (bsMainVal !== null || (hasBsMain && bsSubVal === null)) {
      isGroupTotal = true;
      amountField  = 'BSMAINAMT';
      rawAmount    = bsMainVal;
    } else {
      isGroupTotal = false;
      amountField  = 'BSSUBAMT';
      rawAmount    = bsSubVal;
    }

    lines.push({
      lineOrder: i + 1,
      lineLabel,
      isGroupTotal,
      amountField,
      rawAmount,
    });
  }

  return lines;
}
