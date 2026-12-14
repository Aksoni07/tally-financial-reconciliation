import { XMLParser } from 'fast-xml-parser';
import { TallyParseError } from './types';
import { checkForTallyError } from './parser';
import { isValidAmount, amountStorageProblem, toPlainDecimal, parseForexBase } from './amount';
import { decodeCharRefs } from './xml_text';

export interface RawStockItem {
  guid: string;
  masterId: number;
  alterId: number;
  name: string;
  rawName: string;
  rawParentName: string;
  baseUnits: string | null;
  rawOpeningQty: string | null;
  rawOpeningValue: string | null;
  openingValue: string | null;
  rawClosingQty: string | null;
  rawClosingValue: string | null;
  closingValue: string | null;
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

const STOCK_ITEM_PARSER = new XMLParser({
  isArray:             (name) => name === 'STOCKITEM',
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

const VALUE_FOREX_RE = /=\s*(-?)\s*[^\d@=\/\s-]*\s*(\d[\d,]*(?:\.\d+)?)\s*$/;

function parseValueForexBase(raw: string): string | null {
  const m = VALUE_FOREX_RE.exec(raw);
  if (!m) return null;
  const plain = m[1] + m[2].replace(/,/g, '');
  if (!isValidAmount(plain)) return null;
  return amountStorageProblem(plain) === null ? plain : null;
}

/** A stock item's *Value field is money, parsed with the same forex fallback as a ledger balance. */
function parseValue(v: unknown, where: string, field: string): { raw: string | null; plain: string | null } {
  const s = text(v);
  if (s.trim() === '') return { raw: null, plain: null };
  if (isValidAmount(s)) {
    const problem = amountStorageProblem(s);
    if (problem !== null) {
      throw new TallyParseError(`${where}: ${field} ${JSON.stringify(s.trim())} ${problem}`);
    }
    return { raw: s, plain: toPlainDecimal(s) };
  }
  const base = parseForexBase(s) ?? parseValueForexBase(s);
  if (base === null) {
    throw new TallyParseError(`${where}: ${field} ${JSON.stringify(s.trim())} is not a valid amount`);
  }
  return { raw: s, plain: base };
}

/** A stock item's *Balance field is a quantity (e.g. "1205 Pcs"); kept verbatim since units can differ. */
function rawQuantity(v: unknown): string | null {
  const s = text(v).trim();
  return s === '' ? null : s;
}

// Unlike Group, an empty Collection is accepted here and returns [].
export function parseStockItems(xml: string): RawStockItem[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = STOCK_ITEM_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse Stock Item collection XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const collection = findKey(parsed, 'COLLECTION');
  if (collection === undefined) {
    throw new TallyParseError('Stock Item response has no COLLECTION element — unexpected structure');
  }
  const raw = isObj(collection) ? collection['STOCKITEM'] : undefined;
  const nodes = Array.isArray(raw) ? raw.filter(isObj) : [];

  const out: RawStockItem[] = [];
  nodes.forEach((s, i) => {
    const where = `Stock Item ${i + 1}`;
    const rawNameAttr = decodeCharRefs(String(s['@_NAME'] ?? ''));
    const name = rawNameAttr.trim();
    if (name === '') throw new TallyParseError(`${where}: missing NAME`);

    const guid = parseGuid(s['GUID'], `${where} ("${name}")`);
    const masterId = parseIdentityInt(s['MASTERID'], `${where} ("${name}")`, 'MASTERID');
    const alterId = parseIdentityInt(s['ALTERID'], `${where} ("${name}")`, 'ALTERID');
    const rawParentName = decodeCharRefs(text(s['PARENT']));
    const baseUnitsText = text(s['BASEUNITS']).trim();
    const opening = parseValue(s['OPENINGVALUE'], `${where} ("${name}")`, 'OPENINGVALUE');
    const closing = parseValue(s['CLOSINGVALUE'], `${where} ("${name}")`, 'CLOSINGVALUE');

    out.push({
      guid, masterId, alterId, name, rawName: rawNameAttr, rawParentName,
      baseUnits: baseUnitsText === '' ? null : baseUnitsText,
      rawOpeningQty: rawQuantity(s['OPENINGBALANCE']),
      rawOpeningValue: opening.raw, openingValue: opening.plain,
      rawClosingQty: rawQuantity(s['CLOSINGBALANCE']),
      rawClosingValue: closing.raw, closingValue: closing.plain,
    });
  });

  return out;
}
