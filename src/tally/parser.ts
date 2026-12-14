import { XMLParser } from 'fast-xml-parser';
import { RawReportLine, TallyParseError, TallyResponseError } from './types';
import { isValidAmount, amountStorageProblem } from './amount';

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

const ERR_PARSER = new XMLParser({
  parseTagValue: false,
  trimValues:    false,
});

const COMPANY_PARSER = new XMLParser({
  isArray:       (name) => name === 'COMPANY',
  parseTagValue: false,
  trimValues:    true,
});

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


function toRawAmount(value: unknown, where: string): string | null {
  if (value === undefined || value === null) return null;
  const s = String(value);
  if (s.trim() === '') return null;
  if (!isValidAmount(s)) {
    throw new TallyParseError(
      `${where}: invalid numeric amount ${JSON.stringify(s.trim())}`,
    );
  }
  const problem = amountStorageProblem(s);
  if (problem !== null) {
    throw new TallyParseError(`${where}: amount ${JSON.stringify(s.trim())} ${problem}`);
  }
  return s;
}


function extractDisplayName(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim();
  if (entry !== null && typeof entry === 'object') {
    const o = entry as Record<string, unknown>;
    return String(o.DSPDISPNAME ?? '').trim();
  }
  return '';
}


export function checkForTallyError(xml: string): void {
  if (!xml.includes('<RESPONSE>') && !xml.includes('<LINEERROR>')) return;

  let parsed: Record<string, unknown>;
  try {
    parsed = ERR_PARSER.parse(xml) as Record<string, unknown>;
  } catch {
    return; // too broken to even check for errors; let the caller's own parse throw instead
  }

  const envelope = parsed?.ENVELOPE as Record<string, unknown> | undefined;
  const topLevelResponse = parsed?.RESPONSE as Record<string, unknown> | string | undefined;

  if (envelope?.RESPONSE) {
    throw new TallyResponseError(`Tally error: ${envelope.RESPONSE}`);
  }

  if (topLevelResponse) {
    const lineError = typeof topLevelResponse === 'object' ? topLevelResponse.LINEERROR : undefined;
    throw new TallyResponseError(`Tally error: ${lineError ?? topLevelResponse}`);
  }

  const header = envelope?.HEADER as Record<string, unknown> | undefined;
  if (header?.LINEERROR) {
    throw new TallyResponseError(`Tally error: ${header.LINEERROR}`);
  }

  if (xml.includes('<LINEERROR>')) {
    throw new TallyResponseError('Tally returned a LINEERROR response');
  }
}


export function parseCompanyList(xml: string): string[] {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = COMPANY_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse company list XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const envelope = (parsed as Record<string, unknown>)?.ENVELOPE as Record<string, unknown> | undefined;
  const body     = envelope?.BODY as Record<string, unknown> | undefined;
  const data     = body?.DATA as Record<string, unknown> | undefined;
  const coll     = data?.COLLECTION as Record<string, unknown> | undefined;
  const companyField = coll?.COMPANY;

  if (companyField === undefined) {
    return []; 
  }

  const companies = companyField as Record<string, unknown>[];
  return companies.map((c) => String(c.NAME ?? '').trim()).filter((name) => name !== '');
}

export interface CompanyAccountingDates {
  companyName: string;
  startingFrom: string;
  booksFrom: string;
}

export function parseCompanyAccountingDates(xml: string, expectedCompany: string): CompanyAccountingDates {
  checkForTallyError(xml);

  let parsed: unknown;
  try {
    parsed = COMPANY_PARSER.parse(xml);
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse company accounting dates XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const envelope = (parsed as Record<string, unknown>)?.ENVELOPE as Record<string, unknown> | undefined;
  const body = envelope?.BODY as Record<string, unknown> | undefined;
  const data = body?.DATA as Record<string, unknown> | undefined;
  const collection = data?.COLLECTION as Record<string, unknown> | undefined;
  const companyField = collection?.COMPANY;
  const companies = Array.isArray(companyField)
    ? companyField as Record<string, unknown>[]
    : companyField && typeof companyField === 'object'
      ? [companyField as Record<string, unknown>]
      : [];
  const company = companies.find((entry) => String(entry.NAME ?? '').trim() === expectedCompany);
  if (!company) {
    throw new TallyParseError(`Tally did not return accounting dates for "${expectedCompany}".`);
  }

  const normalizeDate = (value: unknown, field: string): string => {
    const raw = String(value ?? '').trim();
    const date = /^\d{8}$/.test(raw)
      ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
      : raw;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new TallyParseError(`Tally returned an invalid ${field} date for "${expectedCompany}".`);
    }
    const parsedDate = Date.parse(`${date}T00:00:00Z`);
    if (Number.isNaN(parsedDate) || new Date(parsedDate).toISOString().slice(0, 10) !== date) {
      throw new TallyParseError(`Tally returned an invalid ${field} date for "${expectedCompany}".`);
    }
    return date;
  };

  return {
    companyName: expectedCompany,
    startingFrom: normalizeDate(company.STARTINGFROM, 'StartingFrom'),
    booksFrom: normalizeDate(company.BOOKSFROM, 'BooksFrom'),
  };
}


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

    const where = `P&L line ${i + 1} ("${lineLabel}")`;
    const bsMainVal = hasBsMain ? toRawAmount(amtEntry.BSMAINAMT, where) : null;
    const plSubVal  = hasPlSub  ? toRawAmount(amtEntry.PLSUBAMT, where)  : null;

    if (bsMainVal !== null && plSubVal !== null) {
      throw new TallyParseError(
        `P&L line ${i + 1} ("${lineLabel}"): ` +
        'PLAMT has both BSMAINAMT and PLSUBAMT populated — ambiguous',
      );
    }

    // If both are blank, BSMAINAMT tag presence decides (group total by convention).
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

// Alternating BSNAME/BSAMT siblings; same BSMAINAMT/BSSUBAMT selection rule as parseProfitAndLoss.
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

    const where = `Balance Sheet line ${i + 1} ("${lineLabel}")`;
    const bsMainVal = hasBsMain ? toRawAmount(amtEntry.BSMAINAMT, where) : null;
    const bsSubVal  = hasBsSub  ? toRawAmount(amtEntry.BSSUBAMT, where)  : null;

    if (bsMainVal !== null && bsSubVal !== null) {
      throw new TallyParseError(
        `Balance Sheet line ${i + 1} ("${lineLabel}"): ` +
        'BSAMT has both BSMAINAMT and BSSUBAMT populated — ambiguous',
      );
    }

    // If both are blank, BSMAINAMT tag presence decides (group total by convention).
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
