/**
 * Tests for src/validate/voucher_live.ts (fetchLiveVouchersForLedger).
 *
 * Tally calls are intercepted via fetchOptions.fetchFn, routed by request body — the same
 * pattern tests/extract/vouchers.test.ts uses for extractVouchers. The happy path replays the
 * real Dec 2020 fixtures (vouchers_dec2020_full.xml / voucher_types.xml); the filtering edge
 * cases use small hand-built XML, the same style as tests/tally/voucher_parser.test.ts.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';
import { fetchLiveVouchersForLedger } from '../../src/validate/voucher_live';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const VOUCHERS = fx('vouchers_dec2020_full.xml');
const TYPES    = fx('voucher_types.xml');

/** Answers each Tally request by its collection name, same convention as tests/extract/vouchers.test.ts. */
function tally(opts: { vouchers?: string; types?: string } = {}): typeof fetch {
  return async (_u, init) => {
    const body = String(init?.body);
    if (body.includes('<TYPE>VoucherType</TYPE>')) return new Response(opts.types ?? TYPES, { status: 200 });
    return new Response(opts.vouchers ?? VOUCHERS, { status: 200 });
  };
}

// ── Real Dec 2020 data ───────────────────────────────────────────────────────

test('real Dec 2020: the single Rent voucher entry is returned with its GUID, date, type and amount', async () => {
  const entries = await fetchLiveVouchersForLedger('Rent', '2020-12-01', '2020-12-31', { fetchFn: tally() });
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], {
    guid: '4f3f4b54-ded8-4f7d-9d4e-4b3b175d09d9-00000201',
    voucherDate: '2020-12-05',
    voucherType: 'Journal',
    voucherNumber: '39',
    amount: '-50000.00',
  });
});

test('real Dec 2020: a ledger name absent from every voucher returns no entries', async () => {
  const entries = await fetchLiveVouchersForLedger('No Such Ledger', '2020-12-01', '2020-12-31', { fetchFn: tally() });
  assert.deepEqual(entries, []);
});

test('real Dec 2020: a date window excluding the Rent voucher\'s own date returns no entries', async () => {
  const entries = await fetchLiveVouchersForLedger('Rent', '2020-12-01', '2020-12-04', { fetchFn: tally() });
  assert.deepEqual(entries, []);
});

// ── Hand-built XML: filtering and grouping edge cases ────────────────────────

const voucher = (over: {
  guid?: string; date?: string; type?: string; number?: string;
  cancelled?: boolean; optional?: boolean; entries?: string;
} = {}): string =>
  '<VOUCHER>' +
  `<GUID>${over.guid ?? 'g-1'}</GUID>` +
  `<DATE>${over.date ?? '20210105'}</DATE>` +
  `<VOUCHERTYPENAME>${over.type ?? 'Payment'}</VOUCHERTYPENAME>` +
  `<VOUCHERNUMBER>${over.number ?? '1'}</VOUCHERNUMBER>` +
  `<ISCANCELLED>${over.cancelled ? 'Yes' : 'No'}</ISCANCELLED>` +
  `<ISOPTIONAL>${over.optional ? 'Yes' : 'No'}</ISOPTIONAL>` +
  (over.entries ?? '') +
  '</VOUCHER>';

const entry = (ledger: string, amount: string): string =>
  `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${ledger}</LEDGERNAME><AMOUNT>${amount}</AMOUNT></ALLLEDGERENTRIES.LIST>`;

const voucherCollection = (inner: string): string =>
  `<ENVELOPE><BODY><DATA><COLLECTION>${inner}</COLLECTION></DATA></BODY></ENVELOPE>`;

const PAYMENT_TYPES = voucherCollection(
  '<VOUCHERTYPE NAME="Payment"><PARENT TYPE="String">Payment</PARENT></VOUCHERTYPE>' +
  '<VOUCHERTYPE NAME="Rent Note"><PARENT TYPE="String">Rent Note</PARENT></VOUCHERTYPE>',
);

test('two entries against the same ledger inside one voucher are summed into one diff entry', async () => {
  const xml = voucherCollection(voucher({
    guid: 'g-split',
    entries: entry('Rent', '-30000.00') + entry('Rent', '-20000.00') + entry('Bank', '50000.00'),
  }));
  const entries = await fetchLiveVouchersForLedger('Rent', '2021-01-01', '2021-01-31', {
    fetchFn: tally({ vouchers: xml, types: PAYMENT_TYPES }),
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].guid, 'g-split');
  assert.equal(entries[0].amount, '-50000.00');
});

test('a cancelled voucher is excluded even though it has an entry for the target ledger', async () => {
  const xml = voucherCollection(voucher({ guid: 'g-cancel', cancelled: true, entries: entry('Rent', '-5000.00') }));
  const entries = await fetchLiveVouchersForLedger('Rent', '2021-01-01', '2021-01-31', {
    fetchFn: tally({ vouchers: xml, types: PAYMENT_TYPES }),
  });
  assert.deepEqual(entries, []);
});

test('a voucher type whose parent isn\'t a posting type is excluded', async () => {
  const xml = voucherCollection(voucher({ guid: 'g-nonposting', type: 'Rent Note', entries: entry('Rent', '-5000.00') }));
  const entries = await fetchLiveVouchersForLedger('Rent', '2021-01-01', '2021-01-31', {
    fetchFn: tally({ vouchers: xml, types: PAYMENT_TYPES }),
  });
  assert.deepEqual(entries, []);
});

test('a voucher type absent from the type master (unknown parent) is excluded, never guessed', async () => {
  const xml = voucherCollection(voucher({ guid: 'g-unknown', type: 'Mystery Type', entries: entry('Rent', '-5000.00') }));
  const entries = await fetchLiveVouchersForLedger('Rent', '2021-01-01', '2021-01-31', {
    fetchFn: tally({ vouchers: xml, types: PAYMENT_TYPES }),
  });
  assert.deepEqual(entries, []);
});
