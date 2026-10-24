import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  parseProfitAndLoss,
  parseBalanceSheet,
  checkForTallyError,
} from '../../src/tally/parser';

const fixtures = join(__dirname, '../fixtures');

function fixture(name: string): string {
  return readFileSync(join(fixtures, name), 'utf-8');
}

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
