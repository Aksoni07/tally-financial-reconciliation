import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  parseProfitAndLoss,
  parseBalanceSheet,
  checkForTallyError,
  parseCompanyAccountingDates,
} from '../../src/tally/parser';

const fixtures = join(__dirname, '../fixtures');

function fixture(name: string): string {
  return readFileSync(join(fixtures, name), 'utf-8');
}

test('parseCompanyAccountingDates: returns validated dates for the requested company', () => {
  const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
    <COMPANY><NAME>Venkateshwara Traders</NAME><STARTINGFROM TYPE="Date">20260401</STARTINGFROM>
      <BOOKSFROM TYPE="Date">20250401</BOOKSFROM></COMPANY>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  assert.deepEqual(parseCompanyAccountingDates(xml, 'Venkateshwara Traders'), {
    companyName: 'Venkateshwara Traders',
    startingFrom: '2026-04-01',
    booksFrom: '2025-04-01',
  });
});

test('parseCompanyAccountingDates: rejects missing company metadata rather than guessing', () => {
  assert.throws(
    () => parseCompanyAccountingDates('<ENVELOPE><BODY><DATA><COLLECTION/></DATA></BODY></ENVELOPE>', 'Missing'),
    /did not return accounting dates/,
  );
});

test('parseCompanyAccountingDates: rejects invalid company dates', () => {
  const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
    <COMPANY><NAME>Venkateshwara Traders</NAME><STARTINGFROM>20260230</STARTINGFROM>
      <BOOKSFROM>20250401</BOOKSFROM></COMPANY>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  assert.throws(() => parseCompanyAccountingDates(xml, 'Venkateshwara Traders'), /invalid StartingFrom date/);
});

// ── P&L ──────────────────────────────────────────────────────────────────────

test('parseProfitAndLoss: correct line count', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  assert.equal(lines.length, 5);
});

test('parseProfitAndLoss: lineOrder is 1-based and sequential', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  lines.forEach((line, i) => {
    assert.equal(line.lineOrder, i + 1);
  });
});

test('parseProfitAndLoss: group total line (BSMAINAMT)', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  assert.equal(lines[0].lineLabel,    'Gross Profit b/f');
  assert.equal(lines[0].isGroupTotal, true);
  assert.equal(lines[0].amountField,  'BSMAINAMT');
  assert.equal(lines[0].rawAmount,    '15828135.60');
});

test('parseProfitAndLoss: group total with negative amount', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  assert.equal(lines[1].lineLabel,    'Indirect Expenses');
  assert.equal(lines[1].isGroupTotal, true);
  assert.equal(lines[1].amountField,  'BSMAINAMT');
  assert.equal(lines[1].rawAmount,    '-20580889.95');
});

test('parseProfitAndLoss: detail line (PLSUBAMT)', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  assert.equal(lines[2].lineLabel,    'Office Expenses');
  assert.equal(lines[2].isGroupTotal, false);
  assert.equal(lines[2].amountField,  'PLSUBAMT');
  assert.equal(lines[2].rawAmount,    '-681732.00');
});

test('parseProfitAndLoss: empty element → rawAmount is null', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  assert.equal(lines[3].lineLabel, 'Travelling Expenses');
  assert.equal(lines[3].rawAmount, null);
});

test('parseProfitAndLoss: sign preserved exactly — no negation', () => {
  const lines = parseProfitAndLoss(fixture('pl_fy2020_21.xml'));
  // Net Loss is negative as Tally returns it; we must not negate it.
  assert.equal(lines[4].lineLabel,   'Net Loss');
  assert.equal(lines[4].rawAmount,   '-5434486.35');
});

test('parseProfitAndLoss: throws TallyResponseError on RESPONSE error', () => {
  assert.throws(
    () => parseProfitAndLoss(fixture('error_unknown_request.xml')),
    { name: 'TallyResponseError' },
  );
});

test('parseProfitAndLoss: throws TallyResponseError on LINEERROR', () => {
  assert.throws(
    () => parseProfitAndLoss(fixture('error_lineerror.xml')),
    { name: 'TallyResponseError' },
  );
});

test('parseProfitAndLoss: throws TallyParseError on completely empty XML', () => {
  assert.throws(
    () => parseProfitAndLoss('<ENVELOPE></ENVELOPE>'),
    { name: 'TallyParseError' },
  );
});

// ── P&L dual-tag (real TallyPrime XML structure) ──────────────────────────────
// Real TallyPrime responses always emit both BSMAINAMT and PLSUBAMT inside
// every PLAMT element — one populated, one empty.  The following tests verify
// that the parser selects by content, not by tag presence.

test('parseProfitAndLoss: dual-tag — correct line count', () => {
  const lines = parseProfitAndLoss(fixture('pl_dual_tag.xml'));
  assert.equal(lines.length, 5);
});

test('parseProfitAndLoss: dual-tag — BSMAINAMT populated, PLSUBAMT blank → group total', () => {
  const lines = parseProfitAndLoss(fixture('pl_dual_tag.xml'));
  assert.equal(lines[0].lineLabel,    'Gross Profit b/f');
  assert.equal(lines[0].isGroupTotal, true);
  assert.equal(lines[0].amountField,  'BSMAINAMT');
  assert.equal(lines[0].rawAmount,    '15828135.60');
});

test('parseProfitAndLoss: dual-tag — PLSUBAMT populated, BSMAINAMT blank → detail line', () => {
  const lines = parseProfitAndLoss(fixture('pl_dual_tag.xml'));
  assert.equal(lines[2].lineLabel,    'Office Expenses');
  assert.equal(lines[2].isGroupTotal, false);
  assert.equal(lines[2].amountField,  'PLSUBAMT');
  assert.equal(lines[2].rawAmount,    '-681732.00');
});

test('parseProfitAndLoss: dual-tag — both tags blank → BSMAINAMT fallback, rawAmount null', () => {
  // Travelling Expenses in the dual-tag fixture has both tags empty.
  // Parser must fall back to BSMAINAMT (group total by convention).
  const lines = parseProfitAndLoss(fixture('pl_dual_tag.xml'));
  assert.equal(lines[3].lineLabel,    'Travelling Expenses');
  assert.equal(lines[3].isGroupTotal, true);
  assert.equal(lines[3].amountField,  'BSMAINAMT');
  assert.equal(lines[3].rawAmount,    null);
});

test('parseProfitAndLoss: dual-tag — both BSMAINAMT and PLSUBAMT populated → throws TallyParseError', () => {
  const xml =
    '<ENVELOPE><BODY><DATA><COLLECTION>' +
    '<DSPACCNAME><DSPDISPNAME>Ambiguous</DSPDISPNAME></DSPACCNAME>' +
    '<PLAMT><BSMAINAMT>100.00</BSMAINAMT><PLSUBAMT>200.00</PLSUBAMT></PLAMT>' +
    '</COLLECTION></DATA></BODY></ENVELOPE>';
  assert.throws(
    () => parseProfitAndLoss(xml),
    { name: 'TallyParseError' },
  );
});

// ── Balance Sheet ─────────────────────────────────────────────────────────────

test('parseBalanceSheet: correct line count', () => {
  const lines = parseBalanceSheet(fixture('bs_fy2020_21.xml'));
  assert.equal(lines.length, 5);
});

test('parseBalanceSheet: lineOrder is 1-based and sequential', () => {
  const lines = parseBalanceSheet(fixture('bs_fy2020_21.xml'));
  lines.forEach((line, i) => {
    assert.equal(line.lineOrder, i + 1);
  });
});

test('parseBalanceSheet: group total line (BSMAINAMT)', () => {
  const lines = parseBalanceSheet(fixture('bs_fy2020_21.xml'));
  assert.equal(lines[0].lineLabel,    'Capital Account');
  assert.equal(lines[0].isGroupTotal, true);
  assert.equal(lines[0].amountField,  'BSMAINAMT');
  assert.equal(lines[0].rawAmount,    '5000000.00');
});

test('parseBalanceSheet: detail line (BSSUBAMT)', () => {
  const lines = parseBalanceSheet(fixture('bs_fy2020_21.xml'));
  assert.equal(lines[1].lineLabel,    'Ashish Capital');
  assert.equal(lines[1].isGroupTotal, false);
  assert.equal(lines[1].amountField,  'BSSUBAMT');
  assert.equal(lines[1].rawAmount,    '5000000.00');
});

test('parseBalanceSheet: empty BSSUBAMT → rawAmount is null', () => {
  const lines = parseBalanceSheet(fixture('bs_fy2020_21.xml'));
  assert.equal(lines[4].lineLabel, 'Intangible Assets');
  assert.equal(lines[4].rawAmount, null);
});

test('parseBalanceSheet: throws TallyResponseError on RESPONSE error', () => {
  assert.throws(
    () => parseBalanceSheet(fixture('error_unknown_request.xml')),
    { name: 'TallyResponseError' },
  );
});

test('parseBalanceSheet: throws TallyResponseError on LINEERROR', () => {
  assert.throws(
    () => parseBalanceSheet(fixture('error_lineerror.xml')),
    { name: 'TallyResponseError' },
  );
});

// ── Balance Sheet dual-tag (real TallyPrime XML structure) ────────────────────

test('parseBalanceSheet: dual-tag — correct line count', () => {
  const lines = parseBalanceSheet(fixture('bs_dual_tag.xml'));
  assert.equal(lines.length, 5);
});

test('parseBalanceSheet: dual-tag — BSMAINAMT populated, BSSUBAMT blank → group total', () => {
  const lines = parseBalanceSheet(fixture('bs_dual_tag.xml'));
  assert.equal(lines[0].lineLabel,    'Capital Account');
  assert.equal(lines[0].isGroupTotal, true);
  assert.equal(lines[0].amountField,  'BSMAINAMT');
  assert.equal(lines[0].rawAmount,    '5000000.00');
});

test('parseBalanceSheet: dual-tag — BSSUBAMT populated, BSMAINAMT blank → detail line', () => {
  const lines = parseBalanceSheet(fixture('bs_dual_tag.xml'));
  assert.equal(lines[1].lineLabel,    'Ashish Capital');
  assert.equal(lines[1].isGroupTotal, false);
  assert.equal(lines[1].amountField,  'BSSUBAMT');
  assert.equal(lines[1].rawAmount,    '5000000.00');
});

test('parseBalanceSheet: dual-tag — both BSMAINAMT and BSSUBAMT populated → throws TallyParseError', () => {
  const xml =
    '<ENVELOPE><BODY><DATA><COLLECTION>' +
    '<BSNAME><DSPACCNAME><DSPDISPNAME>Ambiguous</DSPDISPNAME></DSPACCNAME></BSNAME>' +
    '<BSAMT><BSMAINAMT>100.00</BSMAINAMT><BSSUBAMT>200.00</BSSUBAMT></BSAMT>' +
    '</COLLECTION></DATA></BODY></ENVELOPE>';
  assert.throws(
    () => parseBalanceSheet(xml),
    { name: 'TallyParseError' },
  );
});

test('parseBalanceSheet: dual-tag — both tags blank → BSMAINAMT fallback, rawAmount null', () => {
  // Intangible Assets in bs_dual_tag.xml has both BSSUBAMT and BSMAINAMT empty.
  // Parser must fall back to BSMAINAMT (group total by convention), matching
  // the equivalent P&L behaviour.  Balance Sheet live behaviour is not yet verified.
  const lines = parseBalanceSheet(fixture('bs_dual_tag.xml'));
  assert.equal(lines[4].lineLabel,    'Intangible Assets');
  assert.equal(lines[4].isGroupTotal, true);
  assert.equal(lines[4].amountField,  'BSMAINAMT');
  assert.equal(lines[4].rawAmount,    null);
});

// ── checkForTallyError ────────────────────────────────────────────────────────

test('checkForTallyError: no-op on normal response XML', () => {
  // Should not throw for a well-formed data response.
  assert.doesNotThrow(() =>
    checkForTallyError('<ENVELOPE><BODY><DATA></DATA></BODY></ENVELOPE>'),
  );
});

test('checkForTallyError: throws on RESPONSE element', () => {
  assert.throws(
    () => checkForTallyError('<ENVELOPE><RESPONSE>Unknown Object</RESPONSE></ENVELOPE>'),
    { name: 'TallyResponseError' },
  );
});

test('checkForTallyError: throws on LINEERROR element', () => {
  assert.throws(
    () => checkForTallyError(
      '<ENVELOPE><HEADER><LINEERROR>Company is not opened</LINEERROR></HEADER></ENVELOPE>',
    ),
    { name: 'TallyResponseError' },
  );
});

test('checkForTallyError: throws on a bare RESPONSE/LINEERROR with no ENVELOPE wrapper', () => {
  // Verified live: this is the exact shape Tally sends when SVCurrentCompany
  // cannot be set to an unloaded company name.
  assert.throws(
    () => checkForTallyError(
      "<RESPONSE>\n <LINEERROR>Could not set 'SVCurrentCompany' to 'Nonexistent Test Company'</LINEERROR>\n</RESPONSE>",
    ),
    { name: 'TallyResponseError', message: /SVCurrentCompany/ },
  );
});

// ── Invalid numeric data ─────────────────────────────────────────────────────

test('parseProfitAndLoss: non-numeric amount → TallyParseError naming the line', () => {
  assert.throws(
    () => parseProfitAndLoss(fixture('pl_invalid_amount.xml')),
    (err: Error) =>
      err.name === 'TallyParseError' &&
      err.message.includes('Sales Accounts') &&
      err.message.includes('1,23'),
  );
});

test('parseProfitAndLoss: genuine zero stays "0.00", blank stays null, they are distinct', () => {
  const lines = parseProfitAndLoss(fixture('pl_mixed_zero.xml'));
  assert.equal(lines.find((l) => l.lineLabel === 'Direct Expenses')!.rawAmount, '0.00');
  assert.equal(lines.find((l) => l.lineLabel === 'Sales Accounts')!.rawAmount, null);
});

test('parseBalanceSheet: non-numeric amount → TallyParseError', () => {
  const xml = fixture('bs_fy2020_21.xml').replace(/<BSMAINAMT>[-\d.]+<\/BSMAINAMT>/, '<BSMAINAMT>12abc</BSMAINAMT>');
  assert.throws(() => parseBalanceSheet(xml), { name: 'TallyParseError' });
});

// ── Formatted (comma-separated) amounts ──────────────────────────────────────

test('parseProfitAndLoss: comma-grouped amounts are valid; raw string and sign preserved', () => {
  const lines = parseProfitAndLoss(fixture('pl_comma_amount.xml'));
  const by = (l: string) => lines.find((x) => x.lineLabel === l)!;
  assert.equal(by('Sales Accounts').rawAmount,     '1,234.00');     // western grouping, verbatim
  assert.equal(by('Cost of Sales').rawAmount,      '-12,34,567.50'); // Indian grouping, sign kept
  assert.equal(by('Direct Expenses').rawAmount,    '0.00');          // genuine zero
  assert.equal(by('Indirect Incomes').rawAmount,   null);            // blank stays null
});

test('parseProfitAndLoss: malformed grouping "1,23" is rejected', () => {
  assert.throws(
    () => parseProfitAndLoss(fixture('pl_invalid_amount.xml')),
    { name: 'TallyParseError' },
  );
});
