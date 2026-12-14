/**
 * Tests for src/tally/detail_parser.ts.
 *
 * pl_explode_dec2020.xml and bs_explode_dec2020.xml are real TallyPrime
 * responses (EXPLODEFLAG=Yes, Dec 2020) captured earlier and re-captured
 * byte-identical in this work. No Tally call happens in these tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  parseReportWithDetail,
  checkParentChildTotals,
} from '../../src/tally/detail_parser';
import { parseProfitAndLoss, parseBalanceSheet } from '../../src/tally/parser';
import { groupParentMap, parseGroups } from '../../src/tally/chart_parser';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');

const PL_EXPLODED = fx('pl_explode_dec2020.xml');
const BS_EXPLODED = fx('bs_explode_dec2020.xml');
const GROUP_PARENTS = groupParentMap(parseGroups(fx('chart_groups_live.xml')));

// ── Summary lines are unchanged by explosion ─────────────────────────────────

test('P&L exploded: summary lines equal the summary parser output', () => {
  const { summary } = parseReportWithDetail(PL_EXPLODED, 'PROFIT_AND_LOSS');
  assert.deepEqual(summary, parseProfitAndLoss(PL_EXPLODED));
  assert.equal(summary.length, 8);
});

test('P&L exploded: summary equals the non-exploded Dec 2020 response (#15)', () => {
  const plain = fx('pl_dec2020_stored_response.xml');
  assert.deepEqual(parseReportWithDetail(PL_EXPLODED, 'PROFIT_AND_LOSS').summary, parseProfitAndLoss(plain));
});

test('B/S exploded: summary lines equal the non-exploded Dec 2020 response (#16)', () => {
  const plain = fx('bs_dec2020_stored_response.xml');
  const { summary } = parseReportWithDetail(BS_EXPLODED, 'BALANCE_SHEET');
  assert.deepEqual(summary, parseBalanceSheet(plain));
  assert.equal(summary.length, 7);
});

test('non-exploded responses parse to summary only, no details', () => {
  const pl = parseReportWithDetail(fx('pl_dec2020_stored_response.xml'), 'PROFIT_AND_LOSS');
  const bs = parseReportWithDetail(fx('bs_dec2020_stored_response.xml'), 'BALANCE_SHEET');
  assert.equal(pl.details.length, 0);
  assert.equal(bs.details.length, 0);
});

// ── Children are tied to the right parent by document order ──────────────────

test('P&L exploded: ledgers are attached to their own group', () => {
  const { details } = parseReportWithDetail(PL_EXPLODED, 'PROFIT_AND_LOSS');
  const by = (parent: string) => details.filter((d) => d.parentLabel === parent);
  assert.equal(details.length, 26);
  assert.equal(by('Sales Accounts').length, 10);
  assert.equal(by('Direct Expenses').length, 5);
  assert.equal(by('Indirect Expenses').length, 11);
  const sales = details.find((d) => d.lineLabel === 'Sales' && d.parentLabel === 'Sales Accounts')!;
  assert.equal(sales.rawAmount, '77709.40');
  assert.equal(sales.amountField, 'BSSUBAMT');
});

test('P&L exploded: two ledgers named "Rent" stay distinct by parent', () => {
  const { details } = parseReportWithDetail(PL_EXPLODED, 'PROFIT_AND_LOSS');
  const rents = details.filter((d) => d.lineLabel === 'Rent');
  assert.equal(rents.length, 2);
  assert.deepEqual(rents.map((r) => r.parentLabel).sort(), ['Direct Expenses', 'Indirect Expenses']);
  assert.equal(rents.find((r) => r.parentLabel === 'Direct Expenses')!.rawAmount, '-50000.00');
  assert.equal(rents.find((r) => r.parentLabel === 'Indirect Expenses')!.rawAmount, null);
  // The verbatim name keeps Tally's CR/LF noise; the label is trimmed.
  assert.ok(rents.find((r) => r.parentLabel === 'Indirect Expenses')!.rawLabel.includes('\n'));
});

test('B/S exploded: children follow their group; sub-amounts keep their sign', () => {
  const { details } = parseReportWithDetail(BS_EXPLODED, 'BALANCE_SHEET');
  assert.equal(details.length, 22);
  const cap = details.filter((d) => d.parentLabel === 'Capital Account');
  assert.deepEqual(cap.map((d) => [d.lineLabel, d.rawAmount]), [
    ['Drawings of Owner', '-518000.00'],
    ["Owner's Capital", '60018000.00'],
  ]);
  assert.equal(details.filter((d) => d.parentLabel === 'Current Assets').length, 9);
  assert.equal(details.filter((d) => d.parentLabel === 'Profit & Loss A/c').length, 0);
});

for (const sample of [
  {
    name: 'October 31, 2026',
    xml: fx('bs_ashish_oct2026.xml'),
    currentAssets: '-162000.00',
    debtors: '-72000.00',
    bank: '-90000.00',
  },
  {
    name: 'November 3, 2026',
    xml: fx('bs_ashish_nov2026.xml'),
    currentAssets: '-228000.00',
    debtors: '-120000.00',
    bank: '-108000.00',
  },
]) {
  test(`B/S ${sample.name}: Group parents keep Current Assets groups as siblings`, () => {
    const parsed = parseReportWithDetail(sample.xml, 'BALANCE_SHEET', GROUP_PARENTS);
    const rawSummary = parseReportWithDetail(sample.xml, 'BALANCE_SHEET').summary;
    const summaryAmounts = (rows: typeof parsed.summary) =>
      rows.filter((line) => line.rawAmount !== null).map((line) => [line.lineLabel, line.rawAmount]);

    assert.deepEqual(summaryAmounts(parsed.summary), summaryAmounts(rawSummary));
    assert.equal(parsed.summary.find((line) => line.lineLabel === 'Current Assets')?.rawAmount, sample.currentAssets);
    assert.equal(parsed.summary.some((line) => line.lineLabel === 'Cash-in-Hand'), false);
    assert.equal(GROUP_PARENTS.get('Cash-in-Hand'), 'Current Assets');
    assert.equal(GROUP_PARENTS.get('Bank Accounts'), 'Current Assets');

    const currentAssetsDetails = parsed.details.filter((line) => line.parentLabel === 'Current Assets');
    assert.deepEqual(
      currentAssetsDetails.map((line) => [line.lineLabel, line.rawAmount]),
      [
        ['Sundry Debtors', sample.debtors],
        ['Cash-in-Hand', null],
        ['Bank Accounts', sample.bank],
      ],
    );
    assert.equal(
      parsed.summary.find((line) => line.lineLabel === 'Loans (Liability)')?.isGroupTotal,
      true,
      'a blank root group must remain a summary line',
    );

    const currentAssetsCheck = checkParentChildTotals(parsed)
      .find((check) => check.parentLabel === 'Current Assets');
    assert.equal(currentAssetsCheck?.difference, '0.00');
    assert.equal(currentAssetsCheck?.childSum, sample.currentAssets);
  });
}

test('B/S rejects a Group parent that conflicts with the flattened report context', () => {
  const mismatchedParents = new Map(GROUP_PARENTS);
  mismatchedParents.set('Bank Accounts', 'Cash-in-Hand');

  assert.throws(
    () => parseReportWithDetail(fx('bs_ashish_oct2026.xml'), 'BALANCE_SHEET', mismatchedParents),
    /Tally Group parent "Cash-in-Hand" does not match the current report section "Current Assets"/,
  );
});

test('detailOrder is 1-based and sequential; parentLineOrder points at a real summary line', () => {
  for (const [xml, type] of [[PL_EXPLODED, 'PROFIT_AND_LOSS'], [BS_EXPLODED, 'BALANCE_SHEET']] as const) {
    const { summary, details } = parseReportWithDetail(xml, type);
    details.forEach((d, i) => {
      assert.equal(d.detailOrder, i + 1);
      assert.equal(summary[d.parentLineOrder - 1].lineLabel, d.parentLabel);
    });
  }
});

// ── Parent / child consistency ───────────────────────────────────────────────

test('B/S exploded: every parent equals the sum of its children, exactly', () => {
  const checks = checkParentChildTotals(parseReportWithDetail(BS_EXPLODED, 'BALANCE_SHEET'));
  assert.equal(checks.length, 6);
  assert.ok(checks.every((c) => c.difference === '0.00'), JSON.stringify(checks));
});

test('P&L exploded: Sales Accounts children differ from the parent by 700.00 — reported, not hidden', () => {
  const checks = checkParentChildTotals(parseReportWithDetail(PL_EXPLODED, 'PROFIT_AND_LOSS'));
  const by = Object.fromEntries(checks.map((c) => [c.parentLabel, c]));
  assert.equal(by['Direct Expenses'].difference, '0.00');
  assert.equal(by['Indirect Expenses'].difference, '0.00');
  assert.equal(by['Sales Accounts'].parentAmount, '687109.40');
  assert.equal(by['Sales Accounts'].childSum, '687809.40');
  assert.equal(by['Sales Accounts'].difference, '700.00');
});

test('checkParentChildTotals: exact cents arithmetic, blanks skipped, parentless omitted', () => {
  const checks = checkParentChildTotals({
    summary: [
      { lineOrder: 1, lineLabel: 'A', isGroupTotal: true, amountField: 'BSMAINAMT', rawAmount: '0.30' },
      { lineOrder: 2, lineLabel: 'B', isGroupTotal: true, amountField: 'BSMAINAMT', rawAmount: null },
      { lineOrder: 3, lineLabel: 'C', isGroupTotal: true, amountField: 'BSMAINAMT', rawAmount: '5.00' },
    ],
    details: [
      { detailOrder: 1, parentLineOrder: 1, parentLabel: 'A', lineLabel: 'x', rawLabel: 'x', amountField: 'BSSUBAMT', rawAmount: '0.10' },
      { detailOrder: 2, parentLineOrder: 1, parentLabel: 'A', lineLabel: 'y', rawLabel: 'y', amountField: 'BSSUBAMT', rawAmount: '0.20' },
      { detailOrder: 3, parentLineOrder: 1, parentLabel: 'A', lineLabel: 'z', rawLabel: 'z', amountField: 'BSSUBAMT', rawAmount: null },
      { detailOrder: 4, parentLineOrder: 2, parentLabel: 'B', lineLabel: 'w', rawLabel: 'w', amountField: 'BSSUBAMT', rawAmount: '-1,000.50' },
    ],
  });
  assert.equal(checks.length, 2);
  assert.deepEqual([checks[0].childSum, checks[0].difference], ['0.30', '0.00']); // 0.1 + 0.2 is exact
  // A blank parent over a non-zero child sum is a difference too (blank counts as nothing)
  assert.deepEqual([checks[1].childSum, checks[1].difference], ['-1000.50', '-1000.50']);
});

// ── Errors ───────────────────────────────────────────────────────────────────

const wrap = (inner: string): string => `<ENVELOPE>${inner}</ENVELOPE>`;
const name = (n: string, tag = 'BSNAME'): string =>
  `<${tag}><DSPACCNAME><DSPDISPNAME>${n}</DSPDISPNAME></DSPACCNAME></${tag}>`;

test('invalid numeric child amount → TallyParseError naming the line', () => {
  const xml = wrap(
    name('Group') + '<BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT>10.00</BSMAINAMT></BSAMT>' +
    name('Child') + '<BSAMT><BSSUBAMT>1.2.3</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>',
  );
  assert.throws(
    () => parseReportWithDetail(xml, 'BALANCE_SHEET'),
    (e: Error) => e.name === 'TallyParseError' && e.message.includes('Child') && e.message.includes('1.2.3'),
  );
});

test('child amount needing rounding → TallyParseError', () => {
  const xml = wrap(
    name('Group') + '<BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT>10.00</BSMAINAMT></BSAMT>' +
    name('Child') + '<BSAMT><BSSUBAMT>1.005</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>',
  );
  assert.throws(() => parseReportWithDetail(xml, 'BALANCE_SHEET'), /decimal places/);
});

test('a detail line before any summary line → TallyParseError', () => {
  const xml = wrap(name('Orphan') + '<BSAMT><BSSUBAMT>5.00</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>');
  assert.throws(() => parseReportWithDetail(xml, 'BALANCE_SHEET'), /before any summary line/);
});

test('a name with no amount, and an amount with no name → TallyParseError', () => {
  assert.throws(
    () => parseReportWithDetail(wrap(name('Group') + '<BSAMT><BSMAINAMT>1.00</BSMAINAMT></BSAMT>' + name('Dangling')), 'BALANCE_SHEET'),
    /no amount/,
  );
  assert.throws(
    () => parseReportWithDetail(wrap('<BSAMT><BSMAINAMT>1.00</BSMAINAMT></BSAMT>'), 'BALANCE_SHEET'),
    /no preceding name/,
  );
});

test('both amount tags populated → TallyParseError (ambiguous)', () => {
  const xml = wrap(name('Group') + '<BSAMT><BSSUBAMT>1.00</BSSUBAMT><BSMAINAMT>2.00</BSMAINAMT></BSAMT>');
  assert.throws(() => parseReportWithDetail(xml, 'BALANCE_SHEET'), /ambiguous/);
});

test('Tally error envelope → TallyResponseError; empty structure → TallyParseError', () => {
  assert.throws(
    () => parseReportWithDetail(fx('error_unknown_request.xml'), 'PROFIT_AND_LOSS'),
    { name: 'TallyResponseError' },
  );
  assert.throws(
    () => parseReportWithDetail('<ENVELOPE><BODY></BODY></ENVELOPE>', 'PROFIT_AND_LOSS'),
    { name: 'TallyParseError' },
  );
});

test('P&L child with a populated BSMAINAMT is rejected rather than misread', () => {
  const xml = wrap(
    name('Sales Accounts', 'DSPACCNAME') + '<PLAMT><PLSUBAMT></PLSUBAMT><BSMAINAMT>5.00</BSMAINAMT></PLAMT>' +
    name('Ledger') + '<BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT>5.00</BSMAINAMT></BSAMT>',
  );
  assert.throws(() => parseReportWithDetail(xml, 'PROFIT_AND_LOSS'), /unexpected/);
});

test('blank/zero semantics: a blank child stays null, a genuine zero stays 0.00', () => {
  const xml = wrap(
    name('Group') + '<BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT>0.00</BSMAINAMT></BSAMT>' +
    name('Blank')  + '<BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>',
  );
  // For a Balance Sheet a both-blank line is a blank group (documented ambiguity).
  const r = parseReportWithDetail(xml, 'BALANCE_SHEET');
  assert.equal(r.summary[0].rawAmount, '0.00');
  assert.equal(r.summary[1].rawAmount, null);
  const pl = parseReportWithDetail(wrap(
    name('Sales Accounts', 'DSPACCNAME') + '<PLAMT><PLSUBAMT></PLSUBAMT><BSMAINAMT>0.00</BSMAINAMT></PLAMT>' +
    name('Ledger A') + '<BSAMT><BSSUBAMT></BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>' +
    name('Ledger B') + '<BSAMT><BSSUBAMT>0.00</BSSUBAMT><BSMAINAMT></BSMAINAMT></BSAMT>',
  ), 'PROFIT_AND_LOSS');
  assert.deepEqual(pl.details.map((d) => d.rawAmount), [null, '0.00']);
});

// ── Evidence: Tally's Sales Accounts total is not the sum of its ledger lines ─
// Real exploded P&L responses captured live from TallyPrime (Venkateshwara
// Traders). The TallyPrime screen shows the same gap for Jan 2021: P&L Sales
// Accounts 80,114.00 against 63,822.00 in its own Group Summary drill-down.

const sales = (file: string) => {
  const p = parseReportWithDetail(fx(file), 'PROFIT_AND_LOSS');
  return { parsed: p, check: checkParentChildTotals(p).find((c) => c.parentLabel === 'Sales Accounts')! };
};

test('Jan 2021 (as on the TallyPrime screen): total 80,114.00, child ledgers 63,822.00, gap reported', () => {
  const { check } = sales('pl_explode_jan2021_1_31.xml');
  assert.equal(check.parentAmount, '80114.00');
  assert.equal(check.childSum, '63822.00');
  assert.equal(check.difference, '-16292.00');
  assert.equal(check.childrenAllBlank, false);
});

test('Jan 2–31 vs Jan 1–31: the Sales total moves by exactly 268.00 while every Sales ledger line is unchanged', () => {
  const a = sales('pl_explode_jan2021_1_31.xml');
  const b = sales('pl_explode_jan2021_2_31.xml');
  // 268.00 is the Rejections In voucher of 1 Jan (stock lines -268.00, no ledger entries)
  assert.equal(b.check.parentAmount, '80382.00');
  assert.equal(a.check.parentAmount, '80114.00');
  const salesLines = (p: typeof a.parsed) =>
    p.details.filter((d) => d.parentLabel === 'Sales Accounts').map((d) => [d.lineLabel, d.rawAmount]);
  assert.deepEqual(salesLines(b.parsed), salesLines(a.parsed));
  assert.equal(a.check.childSum, b.check.childSum);
  // The only ledger line that changes is Rent: the -50,000.00 journal dated 1 Jan drops out of Jan 2–31.
  const changed = a.parsed.details.filter((d, i) => d.rawAmount !== b.parsed.details[i].rawAmount);
  assert.deepEqual(changed.map((d) => [d.parentLabel, d.lineLabel, d.rawAmount]), [['Direct Expenses', 'Rent', '-50000.00']]);
});

test('1 Jan 2021 alone: Sales Accounts is -268.00 although every ledger line is blank (not hidden)', () => {
  const { parsed, check } = sales('pl_explode_2021-01-01.xml');
  assert.equal(check.parentAmount, '-268.00');
  assert.equal(parsed.details.filter((d) => d.parentLabel === 'Sales Accounts').every((d) => d.rawAmount === null), true);
  assert.equal(check.childrenAllBlank, true);
  assert.equal(check.childSum, '0.00');
  assert.equal(check.difference, '268.00');       // reported, not skipped
});

test('31 Oct 2020 alone: Sales Accounts is 11,060.00 with every ledger line blank (a delivery with no invoice)', () => {
  const { check } = sales('pl_explode_2020-10-31.xml');
  assert.equal(check.parentAmount, '11060.00');
  assert.equal(check.childrenAllBlank, true);
  assert.equal(check.difference, '-11060.00');
});

test('31 Jan 2021 alone: total equals the child ledgers (18,210.00); the same-day delivery note and order add nothing', () => {
  const { check } = sales('pl_explode_2021-01-31.xml');
  assert.deepEqual([check.parentAmount, check.childSum, check.difference], ['18210.00', '18210.00', '0.00']);
});

test('checkParentChildTotals: an amount over all-blank children, and a blank parent over amounts, are both differences', () => {
  const line = (n: number, label: string, raw: string | null) =>
    ({ lineOrder: n, lineLabel: label, isGroupTotal: true, amountField: 'BSMAINAMT', rawAmount: raw });
  const kid = (n: number, parent: number, plabel: string, raw: string | null) =>
    ({ detailOrder: n, parentLineOrder: parent, parentLabel: plabel, lineLabel: `k${n}`, rawLabel: `k${n}`, amountField: 'BSSUBAMT', rawAmount: raw });
  const r = checkParentChildTotals({
    summary: [line(1, 'A', '-5.00'), line(2, 'B', null), line(3, 'C', null)],
    details: [kid(1, 1, 'A', null), kid(2, 2, 'B', '7.00'), kid(3, 3, 'C', null)],
  });
  assert.deepEqual(r.map((c) => [c.parentLabel, c.difference, c.childrenAllBlank]), [
    ['A', '5.00', true], ['B', '7.00', false], ['C', null, true],   // C: nothing on either side
  ]);
});
