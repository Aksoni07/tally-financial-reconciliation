import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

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
  id: 4, company_name: 'Venkateshwara Traders', from_date: '2020-04-01', to_date: '2021-03-31',
  fetched_at: '2026-10-27 11:02:29', status: 'OK', voucher_count: 736, period_check: 'ALL_WITHIN_REQUESTED',
};

const VOUCHER_ROW = {
  id: 55, voucher_date: '2020-12-15', voucher_type: 'Sales', voucher_number: 'INV-001',
  narration: 'Sold goods', is_cancelled: false, is_optional: false, affects_accounts: true,
  entries_balance: true, entry_count: '2', debit_total: '-1000.00', credit_total: '1000.00',
};

// ── POST /api/voucher-extractions ─────────────────────────────────────────────

test('POST /api/voucher-extractions: extracts and saves a new period from Tally', async () => {
  const queries: { text: string; values?: unknown[] }[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    const rows = text.includes('INSERT INTO companies') ? [{ id: 1 }]
      : text.includes('INSERT INTO voucher_extractions') ? [{ id: 27 }]
        : [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const pool = {
    query,
    connect: async () => ({ query, release: () => {} }),
  } as unknown as Pool;
  const companyList = `<ENVELOPE><BODY><DATA><COLLECTION><COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>`;
  const emptyCollection = '<ENVELOPE><BODY><DATA><COLLECTION /></DATA></BODY></ENVELOPE>';
  const sent: string[] = [];
  let fetchCount = 0;
  const tallyFetchFn: typeof fetch = async (_url, init) => {
    sent.push(String(init?.body ?? ''));
    return new Response(fetchCount++ === 0 ? companyList : emptyCollection, { status: 200 });
  };

  await withServer({ pool, tallyFetchFn }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Venkateshwara Traders',
        fromDate: '2021-01-01',
        toDate: '2021-01-30',
      }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.extractionId, 27);
    assert.equal(body.status, 'NO_DATA');
    assert.equal(body.total, 0);
  });
  assert.equal(sent.length, 3);
  assert.deepEqual(queries.find((q) => q.text.includes('INSERT INTO voucher_extractions'))?.values?.slice(1, 3), [
    '2021-01-01', '2021-01-30',
  ]);
});

test('POST /api/voucher-extractions: rejects invalid dates before contacting Tally or the database', async () => {
  const { pool, queries } = sequencedPool([]);
  let fetchCount = 0;
  await withServer({
    pool,
    tallyFetchFn: async () => {
      fetchCount++;
      return new Response('', { status: 200 });
    },
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Venkateshwara Traders',
        fromDate: '2021-02-29',
        toDate: '2021-03-01',
      }),
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error.message, /Invalid|valid|calendar/i);
  });
  assert.equal(fetchCount, 0);
  assert.equal(queries.length, 0);
});

test('POST /api/voucher-extractions: refuses to extract unless the requested company is the only one loaded', async () => {
  const { pool, queries } = sequencedPool([]);
  const companies = `<ENVELOPE><BODY><DATA><COLLECTION>
    <COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME></COMPANY>
    <COMPANY><NAME TYPE="String">Another Company</NAME></COMPANY>
  </COLLECTION></DATA></BODY></ENVELOPE>`;
  await withServer({
    pool,
    tallyFetchFn: async () => new Response(companies, { status: 200 }),
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Venkateshwara Traders',
        fromDate: '2021-01-01',
        toDate: '2021-01-31',
      }),
    });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error.message, /only company loaded/);
  });
  assert.equal(queries.length, 0);
});

// ── GET /api/voucher-extractions ──────────────────────────────────────────────

test('GET /api/voucher-extractions: returns real extractions, newest first', async () => {
  const { pool, queries } = sequencedPool([[{ count: '1' }], [EXTRACTION_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.extractions[0].id, 4);
    assert.ok(!queries[1].text.includes('WHERE'));
  });
});

test('GET /api/voucher-extractions: filters by companyName', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions?companyName=Venkateshwara+Traders`);
    assert.equal(res.status, 200);
    assert.deepEqual(queries[1].values?.slice(0, 1), ['Venkateshwara Traders']);
  });
});

// ── GET /api/voucher-extractions/:id ──────────────────────────────────────────

test('GET /api/voucher-extractions/:id: returns metadata and distinct voucher types', async () => {
  const { pool } = sequencedPool([
    [{ ...EXTRACTION_ROW, period_note: null, observed_from_date: '2020-04-01', observed_to_date: '2021-03-31', error_message: null }],
    [{ voucher_type: 'Payment' }, { voucher_type: 'Sales' }],
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.id, 4);
    assert.deepEqual(body.voucherTypes, ['Payment', 'Sales']);
  });
});

test('GET /api/voucher-extractions/:id: 404 for an unknown id', async () => {
  const { pool } = sequencedPool([[]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/999999`);
    assert.equal(res.status, 404);
  });
});

test('GET /api/voucher-extractions/:id: 400 for a non-numeric id', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/abc`);
    assert.equal(res.status, 400);
  });
});

// ── GET /api/voucher-extractions/:id/vouchers ─────────────────────────────────

test('GET /api/voucher-extractions/:id/vouchers: returns real vouchers for that extraction', async () => {
  const { pool, queries } = sequencedPool([[{ count: '1' }], [VOUCHER_ROW]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.total, 1);
    assert.equal(body.vouchers[0].id, 55);
    assert.equal(body.vouchers[0].debitTotal, '-1000.00');
    assert.deepEqual(queries[0].values, [4]);
  });
});

test('GET /api/voucher-extractions/:id/vouchers: applies voucherType and search filters', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers?voucherType=Sales&search=INV`);
    assert.equal(res.status, 200);
    assert.ok(queries[1].text.includes('v.voucher_type ='));
    assert.ok(queries[1].text.includes('ILIKE'));
    assert.ok(queries[1].values?.includes('Sales'));
    assert.ok(queries[1].values?.includes('%INV%'));
  });
});

test('GET /api/voucher-extractions/:id/vouchers: clamps limit to [1,100]', async () => {
  const { pool, queries } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers?limit=9999`);
    const values = queries[1].values as unknown[];
    assert.equal(values[values.length - 2], 100);
  });
});

test('GET /api/voucher-extractions/:id/vouchers: empty result set is reported honestly, not as an error', async () => {
  const { pool } = sequencedPool([[{ count: '0' }], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.vouchers, []);
    assert.equal(body.total, 0);
  });
});

// ── GET /api/voucher-extractions/:id/vouchers/:voucherId ──────────────────────

const VOUCHER_DETAIL_ROW = {
  id: 55, extraction_id: 4, company_name: 'Venkateshwara Traders', voucher_date: '2020-12-15',
  voucher_type: 'Sales', parent_type: 'Sales', voucher_number: 'INV-001', narration: 'Sold goods',
  is_cancelled: false, is_optional: false, affects_accounts: true, in_requested_range: true, entries_balance: true,
};
const ENTRY_ROWS = [
  { entry_order: 1, ledger_name: 'Cash', raw_ledger_name: ' Cash ', raw_amount: '1000', amount: '1000.00', is_deemed_positive: false, match_status: 'MATCHED', match_note: 'matched against chart extraction 462', chart_ledger_id: 42, chart_ledger_name: 'Cash', matched_chart_extraction_id: 462 },
  { entry_order: 2, ledger_name: 'Sales', raw_ledger_name: 'Sales', raw_amount: '-1000.00', amount: '-1000.00', is_deemed_positive: true, match_status: 'NOT_ATTEMPTED', match_note: 'not attempted: historical entry', chart_ledger_id: null, chart_ledger_name: null, matched_chart_extraction_id: null },
];

test('GET .../vouchers/:voucherId: returns the voucher with its real ledger entries', async () => {
  const { pool, queries } = sequencedPool([[VOUCHER_DETAIL_ROW], ENTRY_ROWS]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers/55`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.id, 55);
    assert.equal(body.entries.length, 2);
    assert.equal(body.entries[0].amount, '1000.00');
    assert.equal(body.entries[1].amount, '-1000.00');
    assert.deepEqual(body.entries[0], {
      entryOrder: 1, ledgerName: 'Cash', rawLedgerName: ' Cash ', rawAmount: '1000', amount: '1000.00',
      isDeemedPositive: false, matchStatus: 'MATCHED', matchNote: 'matched against chart extraction 462',
      chartLedgerId: 42, chartLedgerName: 'Cash', matchedChartExtractionId: 462,
      chartMatches: [],
    });
    assert.deepEqual(body.entries[1], {
      entryOrder: 2, ledgerName: 'Sales', rawLedgerName: 'Sales', rawAmount: '-1000.00', amount: '-1000.00',
      isDeemedPositive: true, matchStatus: 'NOT_ATTEMPTED', matchNote: 'not attempted: historical entry',
      chartLedgerId: null, chartLedgerName: null, matchedChartExtractionId: null,
      chartMatches: [],
    });
    assert.deepEqual(queries[0].values, [55, 4]);
  });
});

test('GET .../vouchers/:voucherId: preserves attempted association and safely returns a missing matched ledger identity', async () => {
  const entries = [
    { entry_order: 1, ledger_name: 'Missing Ledger', raw_ledger_name: 'Missing Ledger', raw_amount: '-50', amount: '-50.00', is_deemed_positive: false, match_status: 'MATCHED', match_note: null, chart_ledger_id: 91, chart_ledger_name: null, matched_chart_extraction_id: 462 },
    { entry_order: 2, ledger_name: 'Unknown Ledger', raw_ledger_name: 'Unknown Ledger', raw_amount: '50', amount: '50.00', is_deemed_positive: true, match_status: 'UNMATCHED', match_note: null, chart_ledger_id: null, chart_ledger_name: null, matched_chart_extraction_id: null },
  ];
  const { pool } = sequencedPool([[VOUCHER_DETAIL_ROW], entries]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers/55`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.entries[0].matchedChartExtractionId, 462);
    assert.equal(body.entries[0].chartLedgerId, 91);
    assert.equal(body.entries[0].chartLedgerName, null);
    assert.equal(body.entries[1].matchStatus, 'UNMATCHED');
    assert.equal(body.entries[1].matchedChartExtractionId, null);
    assert.equal(body.entries[1].rawAmount, '50');
    assert.equal(body.entries[1].isDeemedPositive, true);
  });
});

test('GET .../vouchers/:voucherId: 404 for a voucher that exists but under a different extraction (ownership enforced)', async () => {
  const { pool } = sequencedPool([[]]); // WHERE id=$1 AND extraction_id=$2 matches nothing
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/999/vouchers/55`);
    assert.equal(res.status, 404);
  });
});

test('GET .../vouchers/:voucherId: 400 for non-numeric ids', async () => {
  const { pool } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/4/vouchers/abc`);
    assert.equal(res.status, 400);
  });
});

function voucherMatchingPool(companyIds: [number, number] = [1, 1]) {
  const queries: { text: string; values?: unknown[] }[] = [];
  const updates: { text: string; values?: unknown[] }[] = [];
  const rows = (items: Record<string, unknown>[]) => ({
    rows: items, rowCount: items.length, command: '', oid: 0, fields: [],
  });
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (text.includes('SELECT id, company_id FROM voucher_extractions')) {
      return rows([{ id: values?.[0], company_id: companyIds[0] }]);
    }
    if (text.includes('SELECT balance_to_date::text AS balance_to_date, company_id')) {
      return rows([{ balance_to_date: '2026-10-31', company_id: companyIds[1] }]);
    }
    if (text.includes('FROM voucher_ledger_entries e') && text.includes('JOIN vouchers v')) {
      return rows([
        { id: 1, ledger_name: 'Employee Salaries' },
        { id: 2, ledger_name: 'Office Rent' },
        { id: 3, ledger_name: 'Missing Ledger' },
      ]);
    }
    if (text.includes('FROM chart_ledgers WHERE extraction_id')) {
      return rows([
        { id: 10, guid: 'salary-guid', name: 'Employee Salaries' },
        { id: 11, guid: 'rent-guid-1', name: 'Office Rent' },
        { id: 12, guid: 'rent-guid-2', name: 'Office Rent' },
      ]);
    }
    return rows([]);
  };
  const clientQuery = async (text: string, values?: unknown[]) => {
    if (text.includes('UPDATE voucher_ledger_entries')) updates.push({ text, values });
    return rows([]);
  };
  const pool = {
    query,
    connect: async () => ({ query: clientQuery, release: () => {} }),
  } as unknown as Pool;
  return { pool, queries, updates };
}

test('POST /api/voucher-extractions/:id/match: uses both explicit IDs and returns all matching counts', async () => {
  const { pool, queries, updates } = voucherMatchingPool();
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/40/match`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chartExtractionId: 499 }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body, {
      voucherExtractionId: 40, chartExtractionId: 499, totalEntries: 3,
      matched: 1, ambiguous: 1, unmatched: 1,
    });
  });
  assert.deepEqual(
    queries.find((q) => q.text.includes('FROM chart_ledgers WHERE extraction_id'))?.values,
    [499],
  );
  assert.equal(updates.length, 1); // one bulk UPDATE for all three entries, not one per entry
  assert.deepEqual(updates[0].values?.[2], ['MATCHED', 'AMBIGUOUS', 'UNMATCHED']);
  assert.equal(updates[0].values?.[4], 499);
});

test('POST /api/voucher-extractions/:id/match: rejects cross-company extractions before writes', async () => {
  const { pool, updates } = voucherMatchingPool([1, 2]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/40/match`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chartExtractionId: 499 }),
    });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error.message, /different companies/);
  });
  assert.equal(updates.length, 0);
});

test('POST /api/voucher-extractions/:id/match: requires positive explicit extraction IDs', async () => {
  const { pool, queries } = sequencedPool([]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/voucher-extractions/40/match`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
  });
  assert.equal(queries.length, 0);
});
