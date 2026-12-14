/**
 * Tests for chart-of-accounts extraction (src/extract/chart.ts,
 * chart_store.ts). Real Group/Ledger responses are used as fixtures; the
 * pool is a routing mock and Tally is a canned fetch that answers by
 * collection name. No live calls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { extractChartOfAccounts } from '../../src/extract/chart';
import { buildGroupCollectionRequest, buildLedgerCollectionRequest } from '../../src/tally/requests';

const fx = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const GROUPS = fx('chart_groups_live.xml');
const LEDGERS = fx('chart_ledgers_live.xml');
const COMPANY = 'Any Company';
const WINDOW = {
  fromDate: '2020-12-01', toDate: '2020-12-31',
  fromDateTally: '20201201', toDateTally: '20201231',
};

interface Rec { text: string; values?: unknown[] }

function tally(opts: { groups?: string; ledgers?: string; sent?: string[] } = {}): typeof fetch {
  return async (_u, init) => {
    const body = String(init?.body);
    opts.sent?.push(body);
    if (body.includes('<TYPE>Group</TYPE>')) return new Response(opts.groups ?? GROUPS, { status: 200 });
    return new Response(opts.ledgers ?? LEDGERS, { status: 200 });
  };
}

function routingPool(failOn?: string) {
  const queries: Rec[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (failOn && text.includes(failOn)) throw new Error('simulated database failure');
    let rows: Record<string, unknown>[] = [];
    if (text.includes('INSERT INTO companies')) rows = [{ id: 1 }];
    else if (text.includes('INSERT INTO chart_extractions')) rows = [{ id: 9 }];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

// ── Requests ─────────────────────────────────────────────────────────────────

test('group request: no dates, asks for Name/Parent/GUID/MasterID/AlterID', () => {
  const x = buildGroupCollectionRequest();
  assert.ok(!x.includes('SVFROMDATE'));
  assert.ok(x.includes('<FETCH>Name, Parent, GUID, MasterID, AlterID</FETCH>'));
  assert.ok(x.includes('<TYPE>Group</TYPE>'));
});

test('group request can be scoped to the requested company', () => {
  const x = buildGroupCollectionRequest('Ashish & Sons');
  assert.ok(x.includes('<SVCURRENTCOMPANY>Ashish &amp; Sons</SVCURRENTCOMPANY>'));
});

test('ledger request: carries the date window, asks for balances too', () => {
  const x = buildLedgerCollectionRequest('20201201', '20201231');
  assert.ok(x.includes('<SVFROMDATE type="Date">20201201</SVFROMDATE>'));
  assert.ok(x.includes('<SVTODATE type="Date">20201231</SVTODATE>'));
  assert.ok(x.includes('OpeningBalance, ClosingBalance'));
});

// ── Success ──────────────────────────────────────────────────────────────────

test('successful extraction with both Group and Ledger: 30 groups, 95 ledgers', async () => {
  const { pool, queries } = routingPool();
  const r = await extractChartOfAccounts({
    companyName: COMPANY,
    balanceWindow: WINDOW,
    pool,
    fetchOptions: { fetchFn: tally() },
  });
  assert.equal(r.groupCount, 30);
  assert.equal(r.ledgerCount, 95);
  // The real company data has exactly one ledger ("Profit & Loss A/c") whose
  // own PARENT is the root marker, not a group — verified live to be a
  // legitimate Tally structure (a reserved ledger, RESERVEDNAME == NAME,
  // sitting directly under Primary), so it is marked isRoot and raises no
  // integrity issue (see chart_hierarchy.test.ts for the isolated case).
  assert.equal(r.status, 'OK');
  assert.equal(r.issueCount, 0);
  assert.deepEqual(r.issuesByType, {});

  const pendingInsert = queries.find((q) => q.text.includes('INSERT INTO chart_extractions'));
  assert.ok(pendingInsert);
  assert.deepEqual(pendingInsert!.values, [1, '2020-12-01', '2020-12-31', buildGroupCollectionRequest(), buildLedgerCollectionRequest('20201201', '20201231')]);

  const finalUpdate = queries.find((q) => q.text.includes('UPDATE chart_extractions'));
  assert.ok(finalUpdate);
  assert.equal(finalUpdate!.values![6], 'OK');
});

test('Group-only extraction (no balanceWindow) sends no Ledger request and no date fields', async () => {
  const { pool } = routingPool();
  const sent: string[] = [];
  const r = await extractChartOfAccounts({
    companyName: COMPANY,
    pool,
    fetchOptions: { fetchFn: tally({ sent }) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.ledgerCount, 0);
  assert.equal(sent.length, 1); // only the Group request was sent
  assert.ok(!sent[0].includes('<TYPE>Ledger</TYPE>'));
});

// ── FY-anchor correction ─────────────────────────────────────────────────────

const COMPANY_DATES_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
<COMPANY><NAME>${COMPANY}</NAME><STARTINGFROM>20200401</STARTINGFROM><BOOKSFROM>20200401</BOOKSFROM></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const FY_LEDGERS = `<ENVELOPE><BODY><DATA><COLLECTION>
<LEDGER NAME="Purchase">
<GUID>4f3f4b54-ded8-4f7d-9d4e-4b3b175d09d9-00000190</GUID>
<MASTERID>190</MASTERID><ALTERID>591</ALTERID><PARENT>Purchase Accounts</PARENT>
<OPENINGBALANCE>-10000000.00</OPENINGBALANCE><CLOSINGBALANCE>-11076017.33</CLOSINGBALANCE>
</LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

function tallyWithFyCorrection(): typeof fetch {
  let ledgerCalls = 0;
  return async (_u, init) => {
    const body = String(init?.body);
    if (body.includes('<TYPE>Group</TYPE>')) return new Response(GROUPS, { status: 200 });
    if (body.includes('TallyReconCompanyAccountingDates')) return new Response(COMPANY_DATES_XML, { status: 200 });
    // First Ledger request is the original window, second is the FY-anchored correction.
    ledgerCalls++;
    return new Response(ledgerCalls === 1 ? LEDGERS : FY_LEDGERS, { status: 200 });
  };
}

test('a window not starting at the true FY start triggers one extra correction fetch, stored on the extraction and its ledgers', async () => {
  const { pool, queries } = routingPool();
  const r = await extractChartOfAccounts({
    companyName: COMPANY,
    balanceWindow: WINDOW, // '2020-12-01', not a financial-year start
    pool,
    fetchOptions: { fetchFn: tallyWithFyCorrection() },
  });
  assert.equal(r.status, 'OK');

  const finalUpdate = queries.find((q) => q.text.includes('UPDATE chart_extractions'))!;
  assert.equal(finalUpdate.values![6], 'OK');
  assert.equal(finalUpdate.values![7], '2020-04-01'); // fy_anchor_date
  assert.ok(String(finalUpdate.values![8]).includes('20200401')); // fy_ledger_request
  assert.equal(finalUpdate.values![9], FY_LEDGERS); // fy_ledger_response

  const purchaseInsert = queries.find((q) =>
    q.text.includes('INSERT INTO chart_ledgers') &&
    (q.values as unknown[])?.[4] === 'Purchase',
  )!;
  assert.equal(purchaseInsert.values![14], '-10000000.00'); // fy_opening_balance
  assert.equal(purchaseInsert.values![16], '-11076017.33'); // fy_closing_balance
});

test('a window already starting at the true FY start never attempts the correction fetch', async () => {
  const { pool, queries } = routingPool();
  const fyWindow = {
    fromDate: '2020-04-01', toDate: '2020-08-02',
    fromDateTally: '20200401', toDateTally: '20200802',
  };
  let companyDatesCalls = 0;
  const fetchFn: typeof fetch = async (_u, init) => {
    const body = String(init?.body);
    if (body.includes('<TYPE>Group</TYPE>')) return new Response(GROUPS, { status: 200 });
    if (body.includes('TallyReconCompanyAccountingDates')) {
      companyDatesCalls++;
      return new Response(COMPANY_DATES_XML, { status: 200 });
    }
    return new Response(LEDGERS, { status: 200 });
  };
  await extractChartOfAccounts({ companyName: COMPANY, balanceWindow: fyWindow, pool, fetchOptions: { fetchFn } });

  // The company-dates fetch still happens (we don't know the anchor until we ask), but since it
  // resolves to the same date already requested, no second (FY-anchored) Ledger fetch follows.
  assert.equal(companyDatesCalls, 1);
  const finalUpdate = queries.find((q) => q.text.includes('UPDATE chart_extractions'))!;
  assert.equal(finalUpdate.values![7], null); // fy_anchor_date stays null — nothing to correct
});

// ── Failure ──────────────────────────────────────────────────────────────────

test('Tally connection failure marks the extraction ERROR and rethrows', async () => {
  const { pool, queries } = routingPool();
  const failFetch: typeof fetch = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(
    extractChartOfAccounts({ companyName: COMPANY, balanceWindow: WINDOW, pool, fetchOptions: { fetchFn: failFetch } }),
  );
  const errorUpdate = queries.find((q) => q.text.includes("status          = 'ERROR'"));
  assert.ok(errorUpdate);
});

test('a database failure during finalize leaves the extraction PENDING (caller must failChartExtraction)', async () => {
  const { pool } = routingPool('INSERT INTO chart_groups');
  await assert.rejects(
    extractChartOfAccounts({ companyName: COMPANY, balanceWindow: WINDOW, pool, fetchOptions: { fetchFn: tally() } }),
  );
});
