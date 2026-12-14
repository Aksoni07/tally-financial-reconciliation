/**
 * Tests for src/extract/chart_fy_correction.ts — the best-effort FY-anchor
 * correction fetch, and merging its results back onto a chart's ledgers by GUID.
 * No live Tally/PostgreSQL.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { tryFetchFyAnchorCorrection, applyFyCorrection } from '../../src/extract/chart_fy_correction';
import type { ResolvedLedger } from '../../src/extract/chart_hierarchy';

const COMPANY_DATES_XML = (startingFrom: string, booksFrom: string) => `<ENVELOPE><BODY><DATA><COLLECTION>
<COMPANY>
<NAME>Venkateshwara Traders</NAME>
<STARTINGFROM>${startingFrom}</STARTINGFROM>
<BOOKSFROM>${booksFrom}</BOOKSFROM>
</COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const LEDGER_XML = (guid: string, opening: string, closing: string) => `<ENVELOPE><BODY><DATA><COLLECTION>
<LEDGER NAME="Purchase">
<GUID>${guid}</GUID>
<MASTERID>190</MASTERID>
<ALTERID>591</ALTERID>
<PARENT>Purchase Accounts</PARENT>
<OPENINGBALANCE>${opening}</OPENINGBALANCE>
<CLOSINGBALANCE>${closing}</CLOSINGBALANCE>
</LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

function fetchFn(responses: string[]): typeof fetch {
  let i = 0;
  return async () => new Response(responses[i++] ?? responses[responses.length - 1], { status: 200 });
}

test('tryFetchFyAnchorCorrection: fetches an FY-anchored Ledger response when the window starts after the true FY start', async () => {
  const result = await tryFetchFyAnchorCorrection(
    'Venkateshwara Traders', '2020-04-02', '20200802',
    { fetchFn: fetchFn([COMPANY_DATES_XML('20200401', '20200401'), LEDGER_XML('guid-1', '-10000000.00', '-11076017.33')]) },
  );
  assert.ok(result);
  assert.equal(result!.anchorDate, '2020-04-01');
  assert.equal(result!.ledgers.length, 1);
  assert.equal(result!.ledgers[0].guid, 'guid-1');
  assert.equal(result!.ledgers[0].openingBalance, '-10000000.00');
  assert.equal(result!.ledgers[0].closingBalance, '-11076017.33');
});

test('tryFetchFyAnchorCorrection: skips entirely when the requested window already starts at the FY start', async () => {
  const result = await tryFetchFyAnchorCorrection(
    'Venkateshwara Traders', '2020-04-01', '20200802',
    { fetchFn: fetchFn([COMPANY_DATES_XML('20200401', '20200401')]) },
  );
  assert.equal(result, null);
});

test('tryFetchFyAnchorCorrection: a Tally/parse failure is swallowed — returns null, never throws', async () => {
  const result = await tryFetchFyAnchorCorrection(
    'Venkateshwara Traders', '2020-04-02', '20200802',
    { fetchFn: async () => new Response('<ENVELOPE><BODY><DATA><COLLECTION/></DATA></BODY></ENVELOPE>', { status: 200 }) },
  );
  assert.equal(result, null);
});

test('tryFetchFyAnchorCorrection: a connection failure is swallowed — returns null, never throws', async () => {
  const result = await tryFetchFyAnchorCorrection(
    'Venkateshwara Traders', '2020-04-02', '20200802',
    { fetchFn: async () => { throw new Error('ECONNREFUSED'); } },
  );
  assert.equal(result, null);
});

const BASE_LEDGER: ResolvedLedger = {
  guid: 'guid-1', masterId: 190, alterId: 591, name: 'Purchase', rawName: 'Purchase',
  parentGroupGuid: 'guid-group', rawParentName: 'Purchase Accounts', isRoot: false,
  rawOpening: '0.00', openingBalance: '0.00', rawClosing: '-450162.12', closingBalance: '-450162.12',
};

test('applyFyCorrection: merges by GUID, leaving everything else on the ledger untouched', () => {
  const [merged] = applyFyCorrection([BASE_LEDGER], [
    { guid: 'guid-1', masterId: 190, alterId: 591, name: 'Purchase', rawName: 'Purchase', rawParentName: 'Purchase Accounts',
      rawOpening: '-10000000.00', openingBalance: '-10000000.00', rawClosing: '-11076017.33', closingBalance: '-11076017.33' },
  ]);
  assert.equal(merged.fyOpeningBalance, '-10000000.00');
  assert.equal(merged.fyClosingBalance, '-11076017.33');
  assert.equal(merged.openingBalance, '0.00'); // the original, uncorrected field is untouched
  assert.equal(merged.name, 'Purchase');
});

test('applyFyCorrection: a ledger absent from the FY-anchored response is left uncorrected, never guessed', () => {
  const [merged] = applyFyCorrection([BASE_LEDGER], [
    { guid: 'guid-some-other-ledger', masterId: 1, alterId: 1, name: 'Sales', rawName: 'Sales', rawParentName: 'Sales Accounts',
      rawOpening: null, openingBalance: null, rawClosing: null, closingBalance: null },
  ]);
  assert.equal(merged.fyOpeningBalance, undefined);
  assert.equal(merged.fyClosingBalance, undefined);
});
