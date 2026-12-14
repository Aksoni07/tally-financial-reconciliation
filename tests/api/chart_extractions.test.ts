/**
 * Tests for POST/GET /api/chart-extractions, GET /api/chart-extractions/:id, and
 * GET /api/chart-extractions/:id/tree (Phase C Phase 2) — src/api/app.ts.
 * Mocked pool; no live Tally/PostgreSQL.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createApp } from '../../src/api/app';

const FIXTURES = join(__dirname, '../fixtures');
const COMPANY = 'Venkateshwara Traders';
const COMPANY_LIST_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <COMPANY><NAME TYPE="String">${COMPANY}</NAME></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;
const EMPTY_COLLECTION_XML = '<ENVELOPE><BODY><DATA><COLLECTION /></DATA></BODY></ENVELOPE>';

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf-8');
}

function chartPool(): { pool: Pool; queries: string[] } {
  const queries: string[] = [];
  const query = async (text: string) => {
    queries.push(text);
    const rows = text.includes('INSERT INTO companies')
      ? [{ id: 1 }]
      : text.includes('INSERT INTO chart_extractions')
        ? [{ id: 73 }]
        : text.includes('INSERT INTO voucher_extractions')
          ? [{ id: 88 }]
          : text.includes('SELECT id, company_id,') && text.includes('FROM chart_extractions')
            ? [{ id: 73, company_id: 1, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }]
            : text.includes('SELECT DISTINCT ON (v.guid)')
              ? []
        : [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const clientQuery = async (text: string) => {
    queries.push(text);
    const rows = text.includes('FROM chart_ledgers WHERE extraction_id')
      ? []
      : [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  return {
    pool: {
      query,
      connect: async () => ({ query: clientQuery, release: () => {} }),
    } as unknown as Pool,
    queries,
  };
}

function sequencedPool(responses: Record<string, unknown>[][]): { pool: Pool; queries: { text: string; values?: unknown[] }[] } {
  const queries: { text: string; values?: unknown[] }[] = [];
  let idx = 0;
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    const rows = responses[idx++] ?? [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  return { pool: { query } as unknown as Pool, queries };
}

async function withServer(
  deps: Parameters<typeof createApp>[0],
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = createApp(deps);
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const EXTRACTION_ROW = {
  id: 42, company_name: 'Venkateshwara Traders', balance_from_date: '2020-04-01', balance_to_date: '2021-03-31',
  fetched_at: '2026-11-02 10:00:00+05:30', status: 'OK', group_count: 2, ledger_count: 3, integrity_issue_count: 0,
};
const EXTRACTION_DETAIL_ROW = { ...EXTRACTION_ROW, error_message: null };

test('POST /api/chart-extractions: extracts and stores a new chart snapshot', async () => {
  const { pool, queries } = chartPool();
  const sent: string[] = [];
  let fetchCount = 0;
  const tallyFetchFn: typeof fetch = async (_url, init) => {
    const request = String(init?.body ?? '');
    sent.push(request);
    if (fetchCount++ === 0) {
      return new Response(COMPANY_LIST_XML, { status: 200 });
    }
    if (request.includes('<TYPE>Group</TYPE>')) {
      return new Response(fixture('chart_groups_live.xml'), { status: 200 });
    }
    if (request.includes('<TYPE>Ledger</TYPE>')) {
      return new Response(fixture('chart_ledgers_live.xml'), { status: 200 });
    }
    if (request.includes('<TYPE>Company</TYPE>')) {
      return new Response(COMPANY_LIST_XML, { status: 200 });
    }
    return new Response(EMPTY_COLLECTION_XML, { status: 200 });
  };
  await withServer({ pool, tallyFetchFn }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: COMPANY, fromDate: '2020-12-01', toDate: '2020-12-31' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.extractionId, 73);
    assert.equal(body.status, 'OK');
    assert.equal(body.groupCount, 30);
    assert.equal(body.ledgerCount, 95);
    assert.deepEqual(body.voucherMatching, {
      status: 'COMPLETED',
      voucherExtractionId: 88,
      totalEntries: 0,
      matched: 0,
      ambiguous: 0,
      unmatched: 0,
      periodCheck: 'EMPTY',
      periodNote: 'Tally returned no vouchers for the request.',
    });
  });
  // 7, not 6: the chart extraction's fromDate ('2020-12-01') isn't a financial-year start, so
  // extractChartOfAccounts also tries one extra CompanyAccountingDates fetch (fy-anchor correction,
  // src/extract/chart_fy_correction.ts) right after its own Ledger request — this mock's catch-all
  // <TYPE>Company</TYPE> branch answers it with COMPANY_LIST_XML, which has no StartingFrom/BooksFrom
  // and so fails to parse, so the correction is skipped (best-effort), but the extra fetch still happened.
  assert.equal(sent.length, 7);
  assert.match(sent[2], /<SVFROMDATE type="Date">20201201<\/SVFROMDATE>/);
  assert.match(sent[2], /<SVTODATE type="Date">20201231<\/SVTODATE>/);
  assert.match(sent[5], /<SVFROMDATE type="Date">20201201<\/SVFROMDATE>/);
  assert.match(sent[5], /<SVTODATE type="Date">20201231<\/SVTODATE>/);
  assert.ok(queries.some((query) => query.includes('INSERT INTO chart_extractions')));
  assert.ok(queries.some((query) => query.includes('INSERT INTO voucher_extractions')));
  assert.ok(queries.some((query) => query.includes('SELECT DISTINCT ON (v.guid)')));
});

test('POST /api/chart-extractions: rejects an invalid date range before contacting Tally or the database', async () => {
  const { pool, queries } = chartPool();
  let fetchCount = 0;
  await withServer({
    pool,
    tallyFetchFn: async () => {
      fetchCount++;
      return new Response(COMPANY_LIST_XML, { status: 200 });
    },
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: COMPANY, fromDate: '2021-01-01', toDate: '2020-12-31' }),
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error.message, /after to-date/);
  });
  assert.equal(fetchCount, 0);
  assert.equal(queries.length, 0);
});

test('POST /api/chart-extractions: refuses extraction when multiple companies are loaded', async () => {
  const { pool, queries } = chartPool();
  const companies = `<ENVELOPE><BODY><DATA><COLLECTION>
    <COMPANY><NAME TYPE="String">${COMPANY}</NAME></COMPANY>
    <COMPANY><NAME TYPE="String">Another Company</NAME></COMPANY>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  await withServer({
    pool,
    tallyFetchFn: async () => new Response(companies, { status: 200 }),
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: COMPANY, fromDate: '2020-12-01', toDate: '2020-12-31' }),
    });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error.message, /only company loaded/);
  });
  assert.equal(queries.length, 0);
});

test('GET /api/chart-extractions: lists extractions newest-first, with total', async () => {
  const { pool, queries } = sequencedPool([[{ count: '1' }], [EXTRACTION_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions?companyName=Venkateshwara+Traders`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.extractions[0].id, 42);
    assert.equal(body.extractions[0].companyName, 'Venkateshwara Traders');
    assert.equal(body.extractions[0].balanceToDate, '2021-03-31');
    assert.equal(body.extractions[0].groupCount, 2);
  });
  assert.match(queries[0].text, /chart_extractions/);
});

test('GET /api/chart-extractions: company scoping — a companyName filter is passed through to the query', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    await fetch(`${baseUrl}/api/chart-extractions?companyName=Other+Company`);
  });
  assert.deepEqual(queries[0].values, ['Other Company']);
  assert.deepEqual(queries[1].values, ['Other Company', 20, 0]);
});

test('GET /api/chart-extractions: no company filter lists across all companies', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 0);
    assert.deepEqual(body.extractions, []);
  });
  assert.deepEqual(queries[0].values, []);
});

test('GET /api/chart-extractions/:id: returns one extraction detail', async () => {
  const { pool } = sequencedPool([[EXTRACTION_DETAIL_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/42`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.id, 42);
    assert.equal(body.integrityIssueCount, 0);
    assert.equal(body.errorMessage, null);
  });
});

test('GET /api/chart-extractions/:id: 404 for an unknown id', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/999999`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/chart-extractions/:id: 400 for a non-integer id', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/not-a-number`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/chart-extractions/:id/tree: 404 for an unknown extraction id (never falls through to an empty tree)', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/999999/tree`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/chart-extractions/:id/tree: 400 for a non-integer id', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/not-a-number/tree`);
    assert.equal(res.status, 400);
  });
});

test('GET /api/chart-extractions/:id/tree: an extraction with zero groups/ledgers returns an empty tree, not an error', async () => {
  const { pool } = sequencedPool([[EXTRACTION_DETAIL_ROW], [], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/42/tree`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.roots, []);
    assert.deepEqual(body.rootLedgers, []);
    assert.deepEqual(body.unplaced.groups, []);
    assert.deepEqual(body.unplaced.ledgers, []);
  });
});

test('GET /api/chart-extractions/:id/tree: assembles a real multi-level tree via the existing getChartTree (no new hierarchy logic)', async () => {
  const groupRows = [
    { id: 1, guid: 'g-root', master_id: 1, alter_id: 1, name: 'Current Assets', raw_name: 'Current Assets', parent_guid: null, raw_parent_name: 'Primary', is_root: true, depth: 0 },
    { id: 2, guid: 'g-sub', master_id: 2, alter_id: 1, name: 'Bank Accounts', raw_name: 'Bank Accounts', parent_guid: 'g-root', raw_parent_name: 'Current Assets', is_root: false, depth: 1 },
  ];
  const ledgerRows = [
    { id: 10, guid: 'l-1', master_id: 10, alter_id: 1, name: 'HDFC Bank', raw_name: 'HDFC Bank', parent_group_guid: 'g-sub', raw_parent_name: 'Bank Accounts', is_root: false, raw_opening: '1000.00', opening_balance: '1000.00', raw_closing: '2000.00', closing_balance: '2000.00' },
  ];
  const { pool } = sequencedPool([[EXTRACTION_DETAIL_ROW], groupRows, ledgerRows]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chart-extractions/42/tree`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.roots.length, 1);
    assert.equal(body.roots[0].name, 'Current Assets');
    assert.equal(body.roots[0].children.length, 1);
    assert.equal(body.roots[0].children[0].name, 'Bank Accounts');
    assert.equal(body.roots[0].children[0].ledgers.length, 1);
    assert.equal(body.roots[0].children[0].ledgers[0].name, 'HDFC Bank');
    assert.equal(body.roots[0].children[0].ledgers[0].openingBalance, '1000.00');
    assert.equal(body.roots[0].children[0].ledgers[0].closingBalance, '2000.00');
  });
});
