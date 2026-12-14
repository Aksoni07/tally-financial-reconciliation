import { XMLParser } from 'fast-xml-parser';
import { TallyParseError } from './types';
import { checkForTallyError } from './parser';
import { isValidAmount, amountStorageProblem, toPlainDecimal, parseForexBase } from './amount';
import { decodeCharRefs } from './xml_text';

export interface RawChartGroup {
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  /** Decoded but not trimmed. */
  rawName: string;
  /** Decoded but not trimmed; Tally's literal PARENT text, or the reserved root marker. */
  rawParentName: string;
}

export function groupParentMap(
  groups: readonly RawChartGroup[],
  rootParentName = 'Primary',
): Map<string, string | null> {
  return new Map(groups.map((group) => {
    const parentName = group.rawParentName.trim();
    return [group.name, parentName === rootParentName ? null : parentName];
  }));
}

export interface RawChartLedger {
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  rawName: string;
  rawParentName: string;
  rawOpening: string | null;
  openingBalance: string | null;
  rawClosing: string | null;
  closingBalance: string | null;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

function text(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (isObj(v)) return text(v['#text']);
  return String(v);
}

function findKey(obj: unknown, key: string): unknown {
  if (!isObj(obj)) return undefined;
  if (key in obj) return obj[key];
  for (const v of Object.values(obj)) {
    const r = findKey(v, key);
    if (r !== undefined) return r;
  }
  return undefined;
}

const GROUP_PARSER = new XMLParser({
  isArray:             (name) => name === 'GROUP',
  parseTagValue:       false,
  trimValues:          false,
  ignoreAttributes:    false,
  attributeNamePrefix: '@_',
});

const LEDGER_PARSER = new XMLParser({
  isArray:             (name) => name === 'LEDGER',
  parseTagValue:       false,
  trimValues:          false,
  ignoreAttributes:    false,
  attributeNamePrefix: '@_',
});

function parseIdentityInt(v: unknown, where: string, field: string): number {
  const s = text(v).trim();
  if (!/^-?\d+$/.test(s)) {
    throw new TallyParseError(`${where}: ${field} ${JSON.stringify(s)} is not an integer`);
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new TallyParseError(`${where}: ${field} ${JSON.stringify(s)} is out of safe integer range`);
  }
  return n;
}

function parseGuid(v: unknown, where: string): string {
  const s = text(v).trim();
  if (s === '') {
    throw new TallyParseError(`${where}: missing GUID`);
  }
  return s;
}


const LEDGER_BALANCE_FOREX_RE = /=\s*(-?)\s*[^\d@=\/\s-]*\s*(\d[\d,]*(?:\.\d+)?)\s*$/;

function parseLedgerBalanceForexBase(raw: string): string | null {
  const m = LEDGER_BALANCE_FOREX_RE.exec(raw);
  if (!m) return null;
  const plain = m[1] + m[2].replace(/,/g, '');
  if (!isValidAmount(plain)) return null;
  return amountStorageProblem(plain) === null ? plain : null;
}

function parseBalance(
  v: unknown, where: string, field: string,
): { raw: string | null; plain: string | null } {
  const s = text(v);
  if (s.trim() === '') return { raw: null, plain: null };
  if (isValidAmount(s)) {
    const problem = amountStorageProblem(s);
    if (problem !== null) {
      throw new TallyParseError(`${where}: ${field} ${JSON.stringify(s.trim())} ${problem}`);
    }
    return { raw: s, plain: toPlainDecimal(s) };
  }
  const base = parseForexBase(s) ?? parseLedgerBalanceForexBase(s);
  if (base === null) {
    throw new TallyParseError(`${where}: ${field} ${JSON.stringify(s.trim())} is not a valid amount`);
  }
  return { raw: s, plain: base };
}

// An empty Collection is a TallyParseError: every chart of accounts has at least the predefined primary groups.
export function parseGroups(xml: string): RawChartGroup[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = GROUP_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse Group collection XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const collection = findKey(parsed, 'COLLECTION');
  if (collection === undefined) {
    throw new TallyParseError('Group response has no COLLECTION element — unexpected structure');
  }
  const raw = isObj(collection) ? collection['GROUP'] : undefined;
  const nodes = Array.isArray(raw) ? raw.filter(isObj) : [];
  if (nodes.length === 0) {
    throw new TallyParseError('Group response contains no GROUP elements');
  }

  const out: RawChartGroup[] = [];
  nodes.forEach((g, i) => {
    const where = `Group ${i + 1}`;
    const rawNameAttr = decodeCharRefs(String(g['@_NAME'] ?? ''));
    const name = rawNameAttr.trim();
    if (name === '') throw new TallyParseError(`${where}: missing NAME`);

    const guid = parseGuid(g['GUID'], `${where} ("${name}")`);
    const masterId = parseIdentityInt(g['MASTERID'], `${where} ("${name}")`, 'MASTERID');
    const alterId = parseIdentityInt(g['ALTERID'], `${where} ("${name}")`, 'ALTERID');
    const rawParentName = decodeCharRefs(text(g['PARENT']));

    out.push({ guid, masterId, alterId, name, rawName: rawNameAttr, rawParentName });
  });

  return out;
}

// Unlike Group, an empty Collection is accepted here and returns [].
export function parseLedgers(xml: string): RawChartLedger[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = LEDGER_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse Ledger collection XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const collection = findKey(parsed, 'COLLECTION');
  if (collection === undefined) {
    throw new TallyParseError('Ledger response has no COLLECTION element — unexpected structure');
  }
  const raw = isObj(collection) ? collection['LEDGER'] : undefined;
  const nodes = Array.isArray(raw) ? raw.filter(isObj) : [];

  const out: RawChartLedger[] = [];
  nodes.forEach((l, i) => {
    const where = `Ledger ${i + 1}`;
    const rawNameAttr = decodeCharRefs(String(l['@_NAME'] ?? ''));
    const name = rawNameAttr.trim();
    if (name === '') throw new TallyParseError(`${where}: missing NAME`);

    const guid = parseGuid(l['GUID'], `${where} ("${name}")`);
    const masterId = parseIdentityInt(l['MASTERID'], `${where} ("${name}")`, 'MASTERID');
    const alterId = parseIdentityInt(l['ALTERID'], `${where} ("${name}")`, 'ALTERID');
    const rawParentName = decodeCharRefs(text(l['PARENT']));
    const opening = parseBalance(l['OPENINGBALANCE'], `${where} ("${name}")`, 'OPENINGBALANCE');
    const closing = parseBalance(l['CLOSINGBALANCE'], `${where} ("${name}")`, 'CLOSINGBALANCE');

    out.push({
      guid, masterId, alterId, name, rawName: rawNameAttr, rawParentName,
      rawOpening: opening.raw, openingBalance: opening.plain,
      rawClosing: closing.raw, closingBalance: closing.plain,
    });
  });

  return out;
}
