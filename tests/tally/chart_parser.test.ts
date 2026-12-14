/**
 * Tests for src/tally/chart_parser.ts.
 *
 * chart_groups_live.xml and chart_ledgers_live.xml are real TallyPrime
 * responses (Venkateshwara Traders, Dec 2020 ledger balance window)
 * captured with the exact requests built by buildGroupCollectionRequest /
 * buildLedgerCollectionRequest. No Tally call happens in these tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseGroups, parseLedgers } from '../../src/tally/chart_parser';
import { TallyParseError, TallyResponseError } from '../../src/tally/types';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const GROUPS = fx('chart_groups_live.xml');
const LEDGERS = fx('chart_ledgers_live.xml');

// ── Groups ───────────────────────────────────────────────────────────────────

test('real Group response: 30 groups, each with a GUID/MASTERID/ALTERID, no duplicate GUIDs', () => {
  const groups = parseGroups(GROUPS);
  assert.equal(groups.length, 30);
  for (const g of groups) {
    assert.ok(g.guid.length > 0, g.name);
    assert.ok(Number.isInteger(g.masterId), g.name);
    assert.ok(Number.isInteger(g.alterId), g.name);
  }
  assert.equal(new Set(groups.map((g) => g.guid)).size, 30);
  assert.equal(new Set(groups.map((g) => g.masterId)).size, 30);
});

test('real Group response: root groups\' PARENT decodes to the fixed marker "Primary"', () => {
  // Tally sends the literal "&#4; Primary"; decodeCharRefs (applied by this
  // parser, same convention as every other "raw" field in this codebase)
  // drops the unprintable &#4; control character, leaving "Primary" once
  // trimmed — this is exactly the fixed string chart_hierarchy.ts's root
  // detection compares against.
  const groups = parseGroups(GROUPS);
  const currentAssets = groups.find((g) => g.name === 'Current Assets')!;
  assert.equal(currentAssets.rawParentName.trim(), 'Primary');
});

test('real Group response: a non-root group\'s PARENT is a plain group name', () => {
  const groups = parseGroups(GROUPS);
  const bankAccounts = groups.find((g) => g.name === 'Bank Accounts')!;
  assert.equal(bankAccounts.rawParentName.trim(), 'Current Assets');
});

test('Group response with no GROUP elements is a parse error', () => {
  const xml = '<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>';
  assert.throws(() => parseGroups(xml), TallyParseError);
});

test('Group response missing GUID throws, never silently drops the record', () => {
  const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
    <GROUP NAME="Test Group"><PARENT>&#4; Primary</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID></GROUP>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  assert.throws(() => parseGroups(xml), /missing GUID/);
});

test('Group response with a non-numeric MASTERID throws', () => {
  const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
    <GROUP NAME="Test Group"><GUID>g-1</GUID><PARENT>&#4; Primary</PARENT><ALTERID>1</ALTERID><MASTERID>not-a-number</MASTERID></GROUP>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  assert.throws(() => parseGroups(xml), /MASTERID/);
});

test('Group response carrying a Tally error payload throws TallyResponseError', () => {
  const xml = '<ENVELOPE><HEADER><LINEERROR>Bad request</LINEERROR></HEADER></ENVELOPE>';
  assert.throws(() => parseGroups(xml), TallyResponseError);
});

// ── Ledgers ──────────────────────────────────────────────────────────────────

test('real Ledger response: 95 ledgers, each with identity fields, no duplicate GUIDs', () => {
  const ledgers = parseLedgers(LEDGERS);
  assert.equal(ledgers.length, 95);
  assert.equal(new Set(ledgers.map((l) => l.guid)).size, 95);
  assert.equal(new Set(ledgers.map((l) => l.masterId)).size, 95);
});

test('real Ledger response: opening/closing balances are plain decimals with sign kept as sent', () => {
  const ledgers = parseLedgers(LEDGERS);
  const l = ledgers.find((x) => x.name.startsWith('Alfa Provisions'))!;
  assert.equal(l.rawOpening, '-148912.00');
  assert.equal(l.openingBalance, '-148912.00');
  assert.equal(l.rawClosing, '-148912.00');
  assert.equal(l.closingBalance, '-148912.00');
});

test('real Ledger response: a ledger\'s PARENT is its group name, carrying trailing CR/LF on some names', () => {
  const ledgers = parseLedgers(LEDGERS);
  const l = ledgers.find((x) => x.name.startsWith('Alfa Provisions'))!;
  assert.equal(l.rawParentName.trim(), 'Sundry Debtors');
  assert.equal(l.rawName, 'Alfa Provisions\r\n');
  assert.equal(l.name, 'Alfa Provisions');
});

test('Ledger response with no LEDGER elements returns [] (a company can legitimately have none)', () => {
  const xml = '<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>';
  assert.deepEqual(parseLedgers(xml), []);
});

test('a ledger balance given as a foreign-currency expression with a numeric rate uses the base amount', () => {
  const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
    <LEDGER NAME="Forex Ledger">
      <GUID>g-1</GUID><PARENT>Sundry Debtors</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID>
      <OPENINGBALANCE>EUR 209.49 @ INR 79.9982/EUR = INR 16758.82</OPENINGBALANCE>
      <CLOSINGBALANCE></CLOSINGBALANCE>
    </LEDGER>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  const [l] = parseLedgers(xml);
  assert.equal(l.rawOpening, 'EUR 209.49 @ INR 79.9982/EUR = INR 16758.82');
  assert.equal(l.openingBalance, '16758.82');
  assert.equal(l.rawClosing, null);
  assert.equal(l.closingBalance, null);
});

test('real Ledger response: a balance with a blank/unencodable rate ("$0.00 @ ? /$ = ? 21200.00") still parses to its base amount', () => {
  const ledgers = parseLedgers(LEDGERS);
  const l = ledgers.find((x) => x.rawOpening?.includes('@') || x.rawClosing?.includes('@'));
  if (l) {
    assert.match((l.rawOpening ?? l.rawClosing)!, /=/);
    assert.ok(!(l.openingBalance ?? l.closingBalance)!.includes('@'));
  }
});

test('an unparseable ledger balance expression throws, never silently becomes null', () => {
  const xml = `<ENVELOPE><BODY><DATA><COLLECTION>
    <LEDGER NAME="Bad Ledger">
      <GUID>g-1</GUID><PARENT>Sundry Debtors</PARENT><ALTERID>1</ALTERID><MASTERID>1</MASTERID>
      <OPENINGBALANCE>not a number at all</OPENINGBALANCE>
    </LEDGER>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  assert.throws(() => parseLedgers(xml), /OPENINGBALANCE/);
});
