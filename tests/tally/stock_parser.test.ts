/**
 * Tests for src/tally/stock_parser.ts — parses TallyPrime's Stock Item master collection, the
 * data source for the Opening Stock / Closing Stock drill-down. Mirrors chart_parser.ts's
 * parseLedgers tests, since the parsing approach (and most of the underlying code) is the same;
 * the one real difference is that quantity fields are kept as raw text, never parsed.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStockItems } from '../../src/tally/stock_parser';
import { TallyResponseError } from '../../src/tally/types';

function envelope(items: string): string {
  return `<ENVELOPE><BODY><DATA><COLLECTION>${items}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

function item(opts: {
  name: string; guid: string; parent?: string; masterId?: number; alterId?: number;
  baseUnits?: string; opening?: string; openingValue?: string; closing?: string; closingValue?: string;
}): string {
  const {
    name, guid, parent = 'Primary', masterId = 1, alterId = 1, baseUnits = 'Pcs',
    opening = '', openingValue = '', closing = '', closingValue = '',
  } = opts;
  return `<STOCKITEM NAME="${name}">
    <GUID>${guid}</GUID><PARENT>${parent}</PARENT><ALTERID>${alterId}</ALTERID><MASTERID>${masterId}</MASTERID>
    <BASEUNITS>${baseUnits}</BASEUNITS>
    <OPENINGBALANCE>${opening}</OPENINGBALANCE><OPENINGVALUE>${openingValue}</OPENINGVALUE>
    <CLOSINGBALANCE>${closing}</CLOSINGBALANCE><CLOSINGVALUE>${closingValue}</CLOSINGVALUE>
  </STOCKITEM>`;
}

test('multiple stock items parse with distinct GUIDs/MASTERIDs and their own identity fields', () => {
  const xml = envelope(
    item({ name: 'Item A', guid: 'g-1', masterId: 1 }) +
    item({ name: 'Item B', guid: 'g-2', masterId: 2 }),
  );
  const items = parseStockItems(xml);
  assert.equal(items.length, 2);
  assert.equal(new Set(items.map((i) => i.guid)).size, 2);
  assert.equal(new Set(items.map((i) => i.masterId)).size, 2);
});

test('opening/closing quantity is kept as raw text, never parsed into a number', () => {
  const xml = envelope(item({
    name: 'Biscuits', guid: 'g-1', opening: ' 500 Pcs', closing: ' 1205 Pcs',
    openingValue: '-8500.00', closingValue: '-12276.29',
  }));
  const [i] = parseStockItems(xml);
  assert.equal(i.rawOpeningQty, '500 Pcs');
  assert.equal(i.rawClosingQty, '1205 Pcs');
  assert.equal(i.openingValue, '-8500.00');
  assert.equal(i.closingValue, '-12276.29');
  assert.equal(i.rawOpeningValue, '-8500.00');
  assert.equal(i.rawClosingValue, '-12276.29');
});

test('a blank quantity or value is null, not an empty string or zero', () => {
  const xml = envelope(item({ name: 'Untouched Item', guid: 'g-1' }));
  const [i] = parseStockItems(xml);
  assert.equal(i.rawOpeningQty, null);
  assert.equal(i.rawClosingQty, null);
  assert.equal(i.openingValue, null);
  assert.equal(i.rawOpeningValue, null);
  assert.equal(i.closingValue, null);
  assert.equal(i.rawClosingValue, null);
});

test('PARENT is the stock group name, trimmed name/raw name follow the same convention as ledgers', () => {
  // Real Tally sends trailing CR/LF as character references (&#13;&#10;), not raw bytes — using
  // the same encoding here so decodeCharRefs is exercised exactly as it is on a real response.
  const xml = envelope(item({ name: 'Ambika Appalam&#13;&#10;', guid: 'g-1', parent: 'Papad' }));
  const [i] = parseStockItems(xml);
  assert.equal(i.rawParentName.trim(), 'Papad');
  assert.equal(i.rawName, 'Ambika Appalam\r\n');
  assert.equal(i.name, 'Ambika Appalam');
});

test('a value given as a foreign-currency expression with a numeric rate uses the base amount', () => {
  const xml = envelope(`<STOCKITEM NAME="Forex Item">
    <GUID>g-1</GUID><PARENT>Primary</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID>
    <OPENINGVALUE>EUR 209.49 @ INR 79.9982/EUR = INR 16758.82</OPENINGVALUE>
    <CLOSINGVALUE></CLOSINGVALUE>
  </STOCKITEM>`);
  const [i] = parseStockItems(xml);
  assert.equal(i.rawOpeningValue, 'EUR 209.49 @ INR 79.9982/EUR = INR 16758.82');
  assert.equal(i.openingValue, '16758.82');
  assert.equal(i.rawClosingValue, null);
  assert.equal(i.closingValue, null);
});

test('Stock Item response with no STOCKITEM elements returns [] (a company can legitimately have none)', () => {
  const xml = '<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>';
  assert.deepEqual(parseStockItems(xml), []);
});

test('Stock Item response missing GUID throws, never silently drops the record', () => {
  const xml = envelope(`<STOCKITEM NAME="Test Item"><PARENT>Primary</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID></STOCKITEM>`);
  assert.throws(() => parseStockItems(xml), /missing GUID/);
});

test('Stock Item response with a non-numeric MASTERID throws', () => {
  const xml = envelope(`<STOCKITEM NAME="Test Item"><GUID>g-1</GUID><PARENT>Primary</PARENT><ALTERID>1</ALTERID><MASTERID>not-a-number</MASTERID></STOCKITEM>`);
  assert.throws(() => parseStockItems(xml), /MASTERID/);
});

test('an unparseable value expression throws, never silently becomes null', () => {
  const xml = envelope(`<STOCKITEM NAME="Bad Item">
    <GUID>g-1</GUID><PARENT>Primary</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID>
    <OPENINGVALUE>not a number at all</OPENINGVALUE>
  </STOCKITEM>`);
  assert.throws(() => parseStockItems(xml), /OPENINGVALUE/);
});

test('Stock Item response carrying a Tally error payload throws TallyResponseError', () => {
  const xml = '<ENVELOPE><HEADER><LINEERROR>Bad request</LINEERROR></HEADER></ENVELOPE>';
  assert.throws(() => parseStockItems(xml), TallyResponseError);
});

test('empty BASEUNITS is null, not an empty string', () => {
  const xml = envelope(`<STOCKITEM NAME="No Unit Item">
    <GUID>g-1</GUID><PARENT>Primary</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID>
  </STOCKITEM>`);
  const [i] = parseStockItems(xml);
  assert.equal(i.baseUnits, null);
});
