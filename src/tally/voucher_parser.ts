import { XMLParser } from 'fast-xml-parser';
import { TallyParseError } from './types';
import { checkForTallyError } from './parser';
import { isValidAmount, amountStorageProblem, toPlainDecimal, parseForexBase } from './amount';
import { decodeCharRefs } from './xml_text';

export interface RawVoucherEntry {
  entryOrder:       number;
  ledgerName:       string;
  rawLedgerName:    string;
  rawAmount:        string | null;
  baseAmount:       string | null;
  isForeign:        boolean;
  isDeemedPositive: boolean | null;
}

/** Stock item allocations from AllInventoryEntries; display-only, never summed into entriesBalance. */
export interface RawVoucherInventoryEntry {
  entryOrder:       number;
  stockItemName:    string;
  rawStockItemName: string;
  /** Verbatim "<rate>/<unit>" string, e.g. "2400.00/Pcs"; never parsed, only displayed. */
  rate:             string | null;
  rawAmount:        string | null;
  baseAmount:       string | null;
  isForeign:        boolean;
  /** Verbatim "<qty> <unit>" string, e.g. "20 Pcs"; never parsed, only displayed. */
  actualQty:        string | null;
  billedQty:        string | null;
  /** Verbatim percentage number as Tally sends it, e.g. "2"; never parsed, only displayed. */
  discountPercent:  string | null;
  isDeemedPositive: boolean | null;
}

export interface RawVoucher {
  guid:             string;
  masterId:         string | null;
  /** YYYY-MM-DD, from the voucher's own DATE. */
  date:             string;
  voucherType:      string;
  voucherNumber:    string | null;
  narration:        string | null;
  isCancelled:      boolean;
  isOptional:       boolean;
  entries:          RawVoucherEntry[];
  inventoryEntries: RawVoucherInventoryEntry[];
}

const VOUCHER_PARSER = new XMLParser({
  isArray:       (name) => name === 'VOUCHER' || name === 'ALLLEDGERENTRIES.LIST' || name === 'ALLINVENTORYENTRIES.LIST',
  parseTagValue: false,
  trimValues:    false,
});

const TYPE_PARSER = new XMLParser({
  isArray:             (name) => name === 'VOUCHERTYPE',
  parseTagValue:       false,
  trimValues:          false,
  ignoreAttributes:    false,
  attributeNamePrefix: '@_',
});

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

function parseEntryAmount(
  raw: string, where: string,
): { rawAmount: string | null; baseAmount: string | null; isForeign: boolean } {
  if (raw.trim() === '') return { rawAmount: null, baseAmount: null, isForeign: false };
  if (isValidAmount(raw)) {
    const problem = amountStorageProblem(raw);
    if (problem !== null) {
      throw new TallyParseError(`${where}: amount ${JSON.stringify(raw.trim())} ${problem}`);
    }
    return { rawAmount: raw, baseAmount: toPlainDecimal(raw), isForeign: false };
  }
  const base = parseForexBase(raw);
  if (base === null) {
    throw new TallyParseError(`${where}: invalid numeric amount ${JSON.stringify(raw.trim())}`);
  }
  return { rawAmount: raw, baseAmount: base, isForeign: true };
}

function yesNo(v: unknown): boolean | null {
  const s = text(v).trim();
  if (s === 'Yes') return true;
  if (s === 'No')  return false;
  return null;
}

// An empty Collection returns []; a duplicate GUID is a TallyParseError, since it would double-count the voucher.
export function parseVouchers(xml: string): RawVoucher[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = VOUCHER_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse voucher XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const collection = findKey(parsed, 'COLLECTION');
  if (collection === undefined) {
    throw new TallyParseError('Voucher response has no COLLECTION element — unexpected structure');
  }
  const raw = isObj(collection) ? collection['VOUCHER'] : undefined;
  const nodes = Array.isArray(raw) ? raw.filter(isObj) : [];

  const seen = new Set<string>();
  const out: RawVoucher[] = [];

  nodes.forEach((v, i) => {
    const where = `Voucher ${i + 1}`;
    const guid = text(v['GUID']).trim();
    if (guid === '') throw new TallyParseError(`${where}: missing GUID`);
    if (seen.has(guid)) {
      throw new TallyParseError(`${where}: GUID ${guid} appears twice — would double count the voucher`);
    }
    seen.add(guid);

    const d = text(v['DATE']).trim();
    if (!/^\d{8}$/.test(d)) {
      throw new TallyParseError(`${where} (${guid}): invalid DATE ${JSON.stringify(d)}`);
    }
    const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    if (Number.isNaN(Date.parse(date))) {
      throw new TallyParseError(`${where} (${guid}): impossible DATE ${JSON.stringify(d)}`);
    }

    const voucherType = decodeCharRefs(text(v['VOUCHERTYPENAME'])).trim();
    if (voucherType === '') throw new TallyParseError(`${where} (${guid}): missing VOUCHERTYPENAME`);

    const entriesRaw = v['ALLLEDGERENTRIES.LIST'];
    const entries: RawVoucherEntry[] = (Array.isArray(entriesRaw) ? entriesRaw : [])
      .filter(isObj)
      .map((e, k) => {
        const rawName = decodeCharRefs(text(e['LEDGERNAME']));
        const where2 = `${where} (${guid}) entry ${k + 1} ("${rawName.trim()}")`;
        const { rawAmount, baseAmount, isForeign } = parseEntryAmount(text(e['AMOUNT']), where2);
        return {
          entryOrder:       k + 1,
          ledgerName:       rawName.trim(),
          rawLedgerName:    rawName,
          rawAmount,
          baseAmount,
          isForeign,
          isDeemedPositive: yesNo(e['ISDEEMEDPOSITIVE']),
        };
      });

    const inventoryRaw = v['ALLINVENTORYENTRIES.LIST'];
    const inventoryEntries: RawVoucherInventoryEntry[] = (Array.isArray(inventoryRaw) ? inventoryRaw : [])
      .filter(isObj)
      .map((e, k) => {
        const rawName = decodeCharRefs(text(e['STOCKITEMNAME']));
        const where2 = `${where} (${guid}) inventory entry ${k + 1} ("${rawName.trim()}")`;
        const { rawAmount, baseAmount, isForeign } = parseEntryAmount(text(e['AMOUNT']), where2);
        const rate = text(e['RATE']).trim();
        const actualQty = text(e['ACTUALQTY']).trim();
        const billedQty = text(e['BILLEDQTY']).trim();
        const discountPercent = text(e['DISCOUNT']).trim();
        return {
          entryOrder:       k + 1,
          stockItemName:    rawName.trim(),
          rawStockItemName: rawName,
          rate:             rate === '' ? null : rate,
          rawAmount,
          baseAmount,
          isForeign,
          actualQty:        actualQty === '' ? null : actualQty,
          billedQty:        billedQty === '' ? null : billedQty,
          discountPercent:  discountPercent === '' ? null : discountPercent,
          isDeemedPositive: yesNo(e['ISDEEMEDPOSITIVE']),
        };
      });

    const narration = decodeCharRefs(text(v['NARRATION'])).trim();
    out.push({
      guid,
      masterId:      text(v['MASTERID']).trim() || null,
      date,
      voucherType,
      voucherNumber: text(v['VOUCHERNUMBER']).trim() || null,
      narration:     narration === '' ? null : narration,
      isCancelled:   yesNo(v['ISCANCELLED']) === true,
      isOptional:    yesNo(v['ISOPTIONAL']) === true,
      entries,
      inventoryEntries,
    });
  });

  return out;
}

// Maps voucher type name -> predefined parent type name; custom types map to the predefined type they were created under.
export function parseVoucherTypes(xml: string): Map<string, string> {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = TYPE_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse voucher-type XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const collection = findKey(parsed, 'COLLECTION');
  if (collection === undefined) {
    throw new TallyParseError('Voucher-type response has no COLLECTION element — unexpected structure');
  }
  const raw = isObj(collection) ? collection['VOUCHERTYPE'] : undefined;
  const map = new Map<string, string>();
  for (const t of Array.isArray(raw) ? raw.filter(isObj) : []) {
    const name = decodeCharRefs(String(t['@_NAME'] ?? '')).trim();
    const parent = decodeCharRefs(text(t['PARENT'])).trim();
    if (name !== '' && parent !== '') map.set(name, parent);
  }
  return map;
}
