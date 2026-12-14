/**
 * Tests for src/tally/voucher_parser.ts.
 *
 * vouchers_dec2020_full.xml and voucher_types.xml are real TallyPrime
 * responses (Dec 2020 → 42 vouchers; the voucher-type master) captured with the
 * exact requests built by buildVoucherCollectionRequest / buildVoucherTypesRequest.
 * No Tally call happens in these tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseVouchers, parseVoucherTypes } from '../../src/tally/voucher_parser';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const DEC = fx('vouchers_dec2020_full.xml');
// Captured from a live TallyPrime response (Venkateshwara Traders, 1-Feb-2021, Sales voucher #100
// and Receipt voucher #57), trimmed to the fields this parser reads.
const INV = fx('vouchers_inventory_sample.xml');

// ── Real response ────────────────────────────────────────────────────────────

test('real Dec 2020 response: 42 vouchers, all dated in December, 108 entries', () => {
  const v = parseVouchers(DEC);
  assert.equal(v.length, 42);
  assert.ok(v.every((x) => x.date >= '2020-12-01' && x.date <= '2020-12-31'));
  assert.equal(v.reduce((n, x) => n + x.entries.length, 0), 108);
  assert.equal(new Set(v.map((x) => x.guid)).size, 42);
});

test('real response: only the direct ledger entries are read (no multiples of the same amount)', () => {
  const sales = parseVouchers(DEC).find((x) => x.voucherType === 'Sales' && x.voucherNumber === '87')!;
  assert.equal(sales.entries.length, 2);
  assert.deepEqual(sales.entries.map((e) => [e.ledgerName, e.rawAmount]), [
    ['Sunday to Monday', '-7800.00'],
    ['Sales Nil Rated', '7800.00'],
  ]);
});

test('real response: every voucher balances to zero on its direct entries alone', () => {
  const cents = (s: string): bigint => {
    const neg = s.startsWith('-'); const [i, f = ''] = (neg ? s.slice(1) : s).split('.');
    const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2)); return neg ? -c : c;
  };
  for (const v of parseVouchers(DEC)) {
    const sum = v.entries.reduce((s, e) => s + (e.rawAmount ? cents(e.rawAmount) : 0n), 0n);
    assert.equal(sum, 0n, `voucher ${v.voucherType} ${v.voucherNumber}`);
  }
});

test('real response: signs kept as sent; deemed-positive side parsed', () => {
  const pay = parseVouchers(DEC).find((x) => x.voucherType === 'Payment')!;
  const debit = pay.entries.find((e) => e.rawAmount!.startsWith('-'))!;
  const credit = pay.entries.find((e) => !e.rawAmount!.startsWith('-'))!;
  assert.equal(debit.isDeemedPositive, true);
  assert.equal(credit.isDeemedPositive, false);
});

test('real response: ledger names are trimmed, the verbatim name keeps Tally\'s CR/LF', () => {
  const e = parseVouchers(DEC)[0].entries[0];
  assert.equal(e.ledgerName, 'Sunday to Monday');
  assert.equal(e.rawLedgerName, 'Sunday to Monday\r\n');
});

test('real response: types, numbers, narration, flags and master id', () => {
  const j = parseVouchers(DEC).find((x) => x.voucherType === 'Journal')!;
  assert.equal(j.narration, 'Recurrent Rent expenses');
  assert.equal(j.masterId, '513');
  assert.equal(j.isCancelled, false);
  assert.equal(j.isOptional, false);
  assert.equal(j.date, '2020-12-05');
  const types = new Set(parseVouchers(DEC).map((x) => x.voucherType));
  assert.ok(['Sales', 'Sales Order', 'Delivery Note', 'Credit Note', 'Journal', 'Payment', 'Receipt'].every((t) => types.has(t)));
});

test('the CMPINFO <VOUCHER>0</VOUCHER> header element is not mistaken for a voucher', () => {
  assert.ok(DEC.includes('<VOUCHER>0</VOUCHER>'));
  assert.equal(parseVouchers(DEC).length, 42);
});

// ── Inventory entries ────────────────────────────────────────────────────────

test('real response: a voucher with no stock items parses an empty inventoryEntries, not an error', () => {
  const receipt = parseVouchers(INV).find((x) => x.voucherType === 'Receipt')!;
  assert.deepEqual(receipt.inventoryEntries, []);
  assert.equal(receipt.entries.length, 2); // ledger entries are unaffected
});

test('real response: stock item name, rate, qty and amount are read verbatim, never summed into entries', () => {
  const sale = parseVouchers(INV).find((x) => x.voucherType === 'Sales')!;
  assert.equal(sale.inventoryEntries.length, 2);
  const cigars = sale.inventoryEntries[0];
  assert.equal(cigars.stockItemName, 'Garcia Vega Cigars');
  assert.equal(cigars.rawStockItemName, 'Garcia Vega Cigars\r\n');
  assert.equal(cigars.rate, '2400.00/Pcs');
  assert.equal(cigars.actualQty, '20 Pcs');
  assert.equal(cigars.billedQty, '20 Pcs');
  assert.equal(cigars.rawAmount, '48000.00');
  assert.equal(cigars.baseAmount, '48000.00');
  assert.equal(cigars.isDeemedPositive, false);
  assert.equal(cigars.discountPercent, '0'); // a real zero is kept, never coerced to null
  // Inventory amounts (48000 + 70000 = 118000) are never added to the ledger entries' own sum.
  assert.equal(sale.entries.length, 3);
});

test('real response: a non-zero discount is trimmed of Tally\'s leading-space quirk and kept verbatim', () => {
  const sale = parseVouchers(INV).find((x) => x.voucherType === 'Sales')!;
  assert.equal(sale.inventoryEntries[1].stockItemName, 'Dutch Masters Cigars');
  assert.equal(sale.inventoryEntries[1].discountPercent, '2');
});

test('real response: inventory entries keep their own entryOrder, independent of ledger entries', () => {
  const sale = parseVouchers(INV).find((x) => x.voucherType === 'Sales')!;
  assert.deepEqual(sale.inventoryEntries.map((e) => [e.entryOrder, e.stockItemName]), [
    [1, 'Garcia Vega Cigars'],
    [2, 'Dutch Masters Cigars'],
  ]);
});

test('an invalid inventory AMOUNT is rejected the same way an invalid ledger AMOUNT is', () => {
  const bad = INV.replace('<AMOUNT TYPE="Amount">48000.00</AMOUNT>', '<AMOUNT TYPE="Amount">48x00.00</AMOUNT>');
  assert.throws(() => parseVouchers(bad), { name: 'TallyParseError', message: /inventory entry 1.*invalid numeric amount/s });
});

// ── Voucher types ────────────────────────────────────────────────────────────

test('real voucher-type master: 24 types mapped to their parents', () => {
  const m = parseVoucherTypes(fx('voucher_types.xml'));
  assert.equal(m.size, 24);
  assert.equal(m.get('Sales'), 'Sales');
  assert.equal(m.get('Delivery Note'), 'Delivery Note');
  assert.equal(m.get('Credit Note'), 'Credit Note');
});

test('a custom voucher type maps to its predefined parent', () => {
  const xml = '<ENVELOPE><BODY><DATA><COLLECTION>' +
    '<VOUCHERTYPE NAME="Tax Invoice" RESERVEDNAME=""><PARENT TYPE="String">Sales</PARENT></VOUCHERTYPE>' +
    '<VOUCHERTYPE NAME="Owner&apos;s Receipt"><PARENT>Receipt</PARENT></VOUCHERTYPE>' +
    '</COLLECTION></DATA></BODY></ENVELOPE>';
  const m = parseVoucherTypes(xml);
  assert.equal(m.get('Tax Invoice'), 'Sales');
  assert.equal(m.get("Owner's Receipt"), 'Receipt');
});

// ── Values and errors ────────────────────────────────────────────────────────

const voucher = (over: { guid?: string; date?: string; type?: string; entries?: string } = {}): string =>
  '<VOUCHER>' +
  (over.guid === '' ? '' : `<GUID>${over.guid ?? 'g-1'}</GUID>`) +
  `<DATE>${over.date ?? '20201201'}</DATE>` +
  `<VOUCHERTYPENAME>${over.type ?? 'Journal'}</VOUCHERTYPENAME><VOUCHERNUMBER>1</VOUCHERNUMBER>` +
  `<ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL>` +
  (over.entries ?? '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash</LEDGERNAME><AMOUNT>-5.00</AMOUNT></ALLLEDGERENTRIES.LIST>' +
    '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Rent</LEDGERNAME><AMOUNT>5.00</AMOUNT></ALLLEDGERENTRIES.LIST>') +
  '</VOUCHER>';
const wrap = (inner: string): string => `<ENVELOPE><BODY><DATA><COLLECTION>${inner}</COLLECTION></DATA></BODY></ENVELOPE>`;

test('an empty Collection is a valid answer: no vouchers', () => {
  assert.deepEqual(parseVouchers(wrap('')), []);
  assert.deepEqual(parseVouchers('<ENVELOPE><BODY><DATA><COLLECTION ISCMPDEPTYPE="Yes"/></DATA></BODY></ENVELOPE>'), []);
});

test('no Collection at all → TallyParseError; Tally error envelope → TallyResponseError', () => {
  assert.throws(() => parseVouchers('<ENVELOPE><BODY></BODY></ENVELOPE>'), { name: 'TallyParseError' });
  assert.throws(() => parseVouchers(fx('error_unknown_request.xml')), { name: 'TallyResponseError' });
});

test('blank amount → null (never zero); comma amount kept verbatim; zero stays 0.00', () => {
  const [v] = parseVouchers(wrap(voucher({ entries:
    '<ALLLEDGERENTRIES.LIST><LEDGERNAME>A</LEDGERNAME><AMOUNT></AMOUNT></ALLLEDGERENTRIES.LIST>' +
    '<ALLLEDGERENTRIES.LIST><LEDGERNAME>B</LEDGERNAME><AMOUNT>-1,234.50</AMOUNT></ALLLEDGERENTRIES.LIST>' +
    '<ALLLEDGERENTRIES.LIST><LEDGERNAME>C</LEDGERNAME><AMOUNT>0.00</AMOUNT></ALLLEDGERENTRIES.LIST>' +
    '<ALLLEDGERENTRIES.LIST><LEDGERNAME>D</LEDGERNAME></ALLLEDGERENTRIES.LIST>' })));
  assert.deepEqual(v.entries.map((e) => e.rawAmount), [null, '-1,234.50', '0.00', null]);
});

test('invalid or unstorable amounts → TallyParseError naming the voucher and ledger', () => {
  assert.throws(
    () => parseVouchers(wrap(voucher({ entries: '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash</LEDGERNAME><AMOUNT>12abc</AMOUNT></ALLLEDGERENTRIES.LIST>' }))),
    (e: Error) => e.name === 'TallyParseError' && e.message.includes('Cash') && e.message.includes('12abc'),
  );
  assert.throws(
    () => parseVouchers(wrap(voucher({ entries: '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash</LEDGERNAME><AMOUNT>1.005</AMOUNT></ALLLEDGERENTRIES.LIST>' }))),
    /decimal places/,
  );
});

test('a duplicate GUID is rejected rather than counted twice', () => {
  assert.throws(
    () => parseVouchers(wrap(voucher({ guid: 'same' }) + voucher({ guid: 'same' }))),
    (e: Error) => e.name === 'TallyParseError' && e.message.includes('appears twice'),
  );
});

test('missing GUID, bad DATE, impossible DATE and missing type → TallyParseError', () => {
  assert.throws(() => parseVouchers(wrap(voucher({ guid: '' }))), /missing GUID/);
  assert.throws(() => parseVouchers(wrap(voucher({ date: '2020-12-01' }))), /invalid DATE/);
  assert.throws(() => parseVouchers(wrap(voucher({ date: '20201341' }))), /impossible DATE/);
  assert.throws(() => parseVouchers(wrap(voucher({ type: '' }))), /missing VOUCHERTYPENAME/);
});

test('cancelled and optional flags are read; anything else is false', () => {
  const x = wrap(
    '<VOUCHER><GUID>a</GUID><DATE>20201201</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><ISCANCELLED>Yes</ISCANCELLED><ISOPTIONAL>Yes</ISOPTIONAL></VOUCHER>' +
    '<VOUCHER><GUID>b</GUID><DATE>20201201</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME></VOUCHER>');
  const [a, b] = parseVouchers(x);
  assert.deepEqual([a.isCancelled, a.isOptional, b.isCancelled, b.isOptional], [true, true, false, false]);
});

// ── Foreign-currency entries (real 4 Jan 2021 vouchers) ──────────────────────

test('forex vouchers: raw expression kept verbatim, base-currency amount used, flagged foreign', () => {
  const vs = parseVouchers(fx('vouchers_forex_jan2021.xml'));
  assert.equal(vs.length, 4);
  assert.deepEqual(vs.map((v) => v.voucherType).sort(), ['Delivery Note', 'Receipt', 'Sales', 'Sales Order']);
  const so = vs.find((v) => v.voucherType === 'Sales Order')!;
  const first = so.entries[0];
  assert.ok(first.rawAmount!.includes('@') && first.rawAmount!.includes(' = '));
  assert.equal(first.baseAmount, '-16758.82');
  assert.equal(first.isForeign, true);
  assert.equal(so.entries[1].baseAmount, '11992.00');
});

test('forex vouchers: every one balances to zero on the base-currency amounts', () => {
  for (const v of parseVouchers(fx('vouchers_forex_jan2021.xml'))) {
    let c = 0n;
    for (const e of v.entries) {
      const n = e.baseAmount!; const neg = n.startsWith('-'); const [i, f = ''] = (neg ? n.slice(1) : n).split('.');
      const x = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2)); c += neg ? -x : x;
    }
    assert.equal(c, 0n, v.voucherType);
  }
});

test('plain entries are not foreign and carry their own amount as the base amount', () => {
  const [v] = parseVouchers(wrap(voucher()));
  assert.deepEqual(v.entries.map((e) => [e.rawAmount, e.baseAmount, e.isForeign]), [
    ['-5.00', '-5.00', false], ['5.00', '5.00', false],
  ]);
  const [c] = parseVouchers(wrap(voucher({ entries: '<ALLLEDGERENTRIES.LIST><LEDGERNAME>A</LEDGERNAME><AMOUNT>1,234.50</AMOUNT></ALLLEDGERENTRIES.LIST>' })));
  assert.deepEqual([c.entries[0].rawAmount, c.entries[0].baseAmount], ['1,234.50', '1234.50']);
});

test('a malformed foreign-currency expression is still an error, never guessed', () => {
  const bad = fx('vouchers_forex_jan2021.xml').replace('= ? 11992.00', '= ? 119x2.00');
  assert.notEqual(bad, fx('vouchers_forex_jan2021.xml'));
  assert.throws(() => parseVouchers(bad), (e: Error) => e.name === 'TallyParseError' && e.message.includes('invalid numeric amount'));
});
