import { XMLParser } from 'fast-xml-parser';
import { RawReportLine, TallyParseError } from './types';
import { checkForTallyError } from './parser';
import { isValidAmount, amountStorageProblem, toPlainDecimal } from './amount';
import { decodeCharRefs } from './xml_text';

export interface RawDetailLine {
  /** 1-based. */
  detailOrder: number;
  parentLineOrder: number;
  parentLabel: string;
  lineLabel: string;
  rawLabel: string;
  amountField: string;
  rawAmount: string | null;
  /** Chart-of-accounts ledger GUID this line resolves to, when validation has a linked chart to check against; absent/null otherwise. */
  guid?: string | null;
}

export interface ParsedReport {
  summary: RawReportLine[];
  details: RawDetailLine[];
}

type Node = Record<string, unknown>;

const ORDERED = new XMLParser({
  preserveOrder: true,
  parseTagValue: false,
  trimValues:    false,
});

function tagOf(n: Node): string {
  return Object.keys(n).find((k) => k !== ':@') ?? '';
}

function kids(n: Node): Node[] {
  const v = n[tagOf(n)];
  return Array.isArray(v) ? (v as Node[]) : [];
}

function textOf(n: Node): string {
  return kids(n)
    .filter((c) => tagOf(c) === '#text')
    .map((c) => String(c['#text'] ?? ''))
    .join('');
}

function find(nodes: Node[], tag: string): Node | null {
  for (const n of nodes) {
    if (tagOf(n) === tag) return n;
    const inner = find(kids(n), tag);
    if (inner) return inner;
  }
  return null;
}

function findItemList(nodes: Node[]): Node[] | null {
  if (nodes.some((n) => tagOf(n) === 'PLAMT' || tagOf(n) === 'BSAMT')) return nodes;
  for (const n of nodes) {
    const inner = findItemList(kids(n));
    if (inner) return inner;
  }
  return null;
}

function labelOf(n: Node): { raw: string; label: string } {
  const disp = find(kids(n), 'DSPDISPNAME');
  const raw = disp ? decodeCharRefs(textOf(disp)) : '';
  return { raw, label: raw.trim() };
}

interface Amounts { has: Record<string, boolean>; val: Record<string, string | null> }

function amountsOf(n: Node, where: string): Amounts {
  const has: Record<string, boolean> = {};
  const val: Record<string, string | null> = {};
  for (const c of kids(n)) {
    const t = tagOf(c);
    if (t !== 'BSMAINAMT' && t !== 'PLSUBAMT' && t !== 'BSSUBAMT') continue;
    has[t] = true;
    const s = textOf(c);
    if (s.trim() === '') { val[t] = null; continue; }
    if (!isValidAmount(s)) {
      throw new TallyParseError(`${where}: invalid numeric amount ${JSON.stringify(s.trim())}`);
    }
    const problem = amountStorageProblem(s);
    if (problem !== null) {
      throw new TallyParseError(`${where}: amount ${JSON.stringify(s.trim())} ${problem}`);
    }
    val[t] = s;
  }
  return { has, val };
}


export function parseReportWithDetail(
  xml: string,
  reportType: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET',
  groupParents?: ReadonlyMap<string, string | null>,
): ParsedReport {
  checkForTallyError(xml);

  let tree: Node[];
  try {
    tree = ORDERED.parse(xml) as Node[];
  } catch (err) {
    throw new TallyParseError(
      `Failed to parse ${reportType} XML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const list = findItemList(tree);
  if (!list) {
    throw new TallyParseError(
      `${reportType} response is missing the PLAMT/BSAMT amount elements — unexpected structure`,
    );
  }

  const summary: RawReportLine[] = [];
  const details: RawDetailLine[] = [];
  let pendingName: { raw: string; label: string; tag: string } | null = null;
  let parent: RawReportLine | null = null;

  const addSummary = (
    name: { raw: string; label: string }, mainVal: string | null, subVal: string | null,
    hasMain: boolean, mainTag: string, subTag: string, where: string,
  ): void => {
    if (mainVal !== null && subVal !== null) {
      throw new TallyParseError(`${where}: both ${mainTag} and ${subTag} populated — ambiguous`);
    }
    const isMain = mainVal !== null || (hasMain && subVal === null);
    const line: RawReportLine = {
      lineOrder:    summary.length + 1,
      lineLabel:    name.label,
      isGroupTotal: isMain,
      amountField:  isMain ? mainTag : subTag,
      rawAmount:    isMain ? mainVal : subVal,
    };
    summary.push(line);
    parent = line;
  };

  const addChild = (
    name: { raw: string; label: string }, amt: string | null, amountField: string, where: string,
  ): void => {
    if (parent === null) {
      throw new TallyParseError(`${where}: detail line appears before any summary line`);
    }
    details.push({
      detailOrder:     details.length + 1,
      parentLineOrder: parent.lineOrder,
      parentLabel:     parent.lineLabel,
      lineLabel:       name.label,
      rawLabel:        name.raw,
      amountField,
      rawAmount:       amt,
    });
  };

  for (const node of list) {
    const tag = tagOf(node);
    if (tag === 'DSPACCNAME' || tag === 'BSNAME') {
      pendingName = { ...labelOf(node), tag };
      continue;
    }
    if (tag !== 'PLAMT' && tag !== 'BSAMT') continue;

    const name = pendingName;
    pendingName = null;
    const idx = summary.length + details.length + 1;
    if (name === null) {
      throw new TallyParseError(`${reportType} element ${idx} (${tag}) has no preceding name`);
    }
    const where = `${reportType} element ${idx} ("${name.label}")`;
    const a = amountsOf(node, where);

    if (reportType === 'PROFIT_AND_LOSS') {
      if (tag === 'PLAMT') {
        if (!a.has.BSMAINAMT && !a.has.PLSUBAMT) {
          throw new TallyParseError(`${where}: PLAMT has neither BSMAINAMT nor PLSUBAMT`);
        }
        addSummary(name, a.val.BSMAINAMT ?? null, a.val.PLSUBAMT ?? null,
          !!a.has.BSMAINAMT, 'BSMAINAMT', 'PLSUBAMT', where);
      } else {
        // Child of the latest summary line: amount lives in BSSUBAMT.
        if (a.val.BSMAINAMT != null) {
          throw new TallyParseError(`${where}: detail line has a populated BSMAINAMT — unexpected`);
        }
        addChild(name, a.val.BSSUBAMT ?? null, 'BSSUBAMT', where);
      }
    } else {
      if (!a.has.BSMAINAMT && !a.has.BSSUBAMT) {
        throw new TallyParseError(`${where}: BSAMT has neither BSMAINAMT nor BSSUBAMT`);
      }
      const main = a.val.BSMAINAMT ?? null;
      const sub  = a.val.BSSUBAMT ?? null;
      if (main !== null && sub !== null) {
        throw new TallyParseError(`${where}: both BSMAINAMT and BSSUBAMT populated — ambiguous`);
      }

      if (groupParents?.has(name.label)) {
        const groupParent = groupParents.get(name.label) ?? null;
        if (groupParent === null) {
          addSummary(name, main, sub, !!a.has.BSMAINAMT, 'BSMAINAMT', 'BSSUBAMT', where);
        } else {
          const currentParent = summary[summary.length - 1];
          if (currentParent?.lineLabel !== groupParent) {
            throw new TallyParseError(
              `${where}: Tally Group parent "${groupParent}" does not match the current report section` +
              (currentParent === undefined ? '' : ` "${currentParent.lineLabel}"`),
            );
          }
          addChild(
            name,
            main ?? sub,
            main !== null ? 'BSMAINAMT' : 'BSSUBAMT',
            where,
          );
        }
      } else if (sub !== null) {
        addChild(name, sub, 'BSSUBAMT', where);
      } else if (main === null && groupParents !== undefined) {
        addChild(name, null, 'BSSUBAMT', where);
      } else {
        addSummary(name, main, sub, !!a.has.BSMAINAMT, 'BSMAINAMT', 'BSSUBAMT', where);
      }
    }
  }

  if (pendingName !== null) {
    throw new TallyParseError(`${reportType} response ends with a name that has no amount`);
  }
  if (summary.length === 0) {
    throw new TallyParseError(`${reportType} response contains no summary lines`);
  }
  return { summary, details };
}

export interface ParentCheck {
  parentLineOrder: number;
  parentLabel:     string;
  parentAmount:    string | null;
  childCount:      number;
  /** Sum of non-blank children only; "0.00" if every child is blank. */
  childSum:        string;
  childrenAllBlank: boolean;
  /** childSum minus parentAmount (blank parent counts as 0.00); null only when nothing to compare. */
  difference:      string | null;
}

function toCents(raw: string): bigint {
  const p = toPlainDecimal(raw);
  const neg = p.startsWith('-');
  const [i, f = ''] = (neg ? p.slice(1) : p).split('.');
  const v = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
  return neg ? -v : v;
}

function fromCents(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}


export function checkParentChildTotals(parsed: ParsedReport): ParentCheck[] {
  const out: ParentCheck[] = [];
  for (const p of parsed.summary) {
    const ch = parsed.details.filter((d) => d.parentLineOrder === p.lineOrder);
    if (ch.length === 0) continue;
    const present = ch.filter((d) => d.rawAmount !== null);
    const childCents = present.reduce((s, d) => s + toCents(d.rawAmount as string), 0n);
    const childSum = fromCents(childCents);
    const nothingToCompare = present.length === 0 && p.rawAmount === null;
    const difference = nothingToCompare
      ? null
      : fromCents(childCents - (p.rawAmount === null ? 0n : toCents(p.rawAmount)));
    out.push({
      parentLineOrder: p.lineOrder,
      parentLabel:     p.lineLabel,
      parentAmount:    p.rawAmount,
      childCount:      ch.length,
      childSum,
      childrenAllBlank: present.length === 0,
      difference,
    });
  }
  return out;
}
