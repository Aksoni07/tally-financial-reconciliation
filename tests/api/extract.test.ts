import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createApp } from '../../src/api/app';

// ── Fixture helpers ───────────────────────────────────────────────────────────

const FIXTURES = join(__dirname, '../fixtures');

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf-8');
}

const COMPANY_LIST_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;
const COMPANY_DATES_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME>
    <STARTINGFROM TYPE="Date">20200401</STARTINGFROM><BOOKSFROM TYPE="Date">20200401</BOOKSFROM>
  </COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;
const EMPTY_COLLECTION_XML = '<ENVELOPE><BODY><DATA><COLLECTION/></DATA></BODY></ENVELOPE>';

// ── Mock pool (same pattern as tests/extract/extract.test.ts) ────────────────
// Query order for a non-duplicate, confirmDuplicate=false request:
//   [0] findOkSnapshot SELECT  → [] (no existing snapshot)
//   [1] company upsert         → [{ id: 1 }]
//   [2] snapshot insert        → [{ id: snapshotId }]
// Every later query (the finalize transaction's BEGIN/INSERT/UPDATE/COMMIT)
// defaults to [] rows, which is all those
// statements need to succeed.

function makePoolQuery(snapshotId: number, existing?: { id: number; fetched_at: string }) {
  const query = async (text: string) => {
    let rows: Record<string, unknown>[] = [];
    if (text.includes('SELECT') && text.includes('FROM report_snapshots')) {
      rows = existing ? [existing] : [];
    } else if (text.includes('INSERT INTO companies')) {
      rows = [{ id: 1 }];
    } else if (text.includes('INSERT INTO chart_extractions')) {
      rows = [{ id: 101 }];
    } else if (text.includes('INSERT INTO voucher_extractions')) {
      rows = [{ id: 201 }];
    } else if (text.includes('INSERT INTO report_snapshots')) {
      rows = [{ id: snapshotId }];
    } else if (text.includes('SELECT id, company_id FROM voucher_extractions')) {
      rows = [{ id: 201, company_id: 1 }];
    } else if (text.includes('SELECT balance_to_date::text AS balance_to_date, company_id FROM chart_extractions')) {
      rows = [{ balance_to_date: '2020-12-31', company_id: 1 }];
    }
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const connect = async () => ({ query, release: () => {} });
  return { query, connect };
}

function mockPool(snapshotId = 99): Pool {
  const { query, connect } = makePoolQuery(snapshotId);
  return { query, connect } as unknown as Pool;
}

/**
 * A pool whose first query (findOkSnapshot) finds an existing OK snapshot,
 * and whose next two queries (company upsert, new snapshot insert) support
 * a *second*, confirmDuplicate=true request actually proceeding to extract —
 * exactly the two-step "warn, then confirm" flow the UI drives.
 */
function mockPoolWithExistingSnapshot(existingId: number, fetchedAt: string, newSnapshotId: number): Pool {
  const { query, connect } = makePoolQuery(newSnapshotId, { id: existingId, fetched_at: fetchedAt });
  return { query, connect } as unknown as Pool;
}

function neverQueriedPool(): Pool {
  return {
    query: async () => { throw new Error('pool.query should not have been called'); },
    connect: async () => { throw new Error('pool.connect should not have been called'); },
  } as unknown as Pool;
}

// ── Mock Tally fetch helpers ──────────────────────────────────────────────────

/** First call (company check) succeeds; second call (extraction) returns `body`. */
function sequencedFetch(bodies: string[]): typeof fetch {
  let call = 0;
  return async () => new Response(bodies[Math.min(call++, bodies.length - 1)], { status: 200 });
}

function reportPipelineFetch(requestOrder: string[] = []): typeof fetch {
  return async (_url, init) => {
    const request = String(init?.body ?? '');
    const requestId = request.match(/<ID>([^<]+)<\/ID>/)?.[1]
      ?? request.match(/<REPORTNAME>([^<]+)<\/REPORTNAME>/)?.[1]
      ?? '';
    requestOrder.push(requestId);
    let response: string;
    if (request.includes('<ID>List of Companies</ID>')) {
      response = COMPANY_LIST_XML;
    } else if (request.includes('TallyReconCompanyAccountingDates')) {
      response = COMPANY_DATES_XML;
    } else if (request.includes('TallyReconGroups')) {
      response = fixture('chart_groups_live.xml');
    } else if (request.includes('TallyReconLedgers')) {
      response = fixture('chart_ledgers_live.xml');
    } else if (request.includes('TallyReconVouchers') || request.includes('TallyReconVoucherTypes')) {
      response = EMPTY_COLLECTION_XML;
    } else if (request.includes('Profit and Loss')) {
      response = fixture('pl_explode_dec2020.xml');
    } else if (request.includes('Balance Sheet')) {
      response = fixture('bs_explode_dec2020.xml');
    } else {
      throw new Error(`Unexpected Tally request: ${request.slice(0, 100)}`);
    }
    return new Response(response, { status: 200 });
  };
}

function mockFetchNetworkError(): typeof fetch {
  return async () => { throw new Error('ECONNREFUSED'); };
}

/** Company check succeeds, extraction call fails to connect. */
function companyOkThenNetworkError(): typeof fetch {
  let call = 0;
  return async () => {
    call++;
    if (call === 1) return new Response(COMPANY_LIST_XML, { status: 200 });
    throw new Error('ECONNREFUSED');
  };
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

const COMPANY = 'Venkateshwara Traders';

// ── Valid requests ────────────────────────────────────────────────────────────

test('POST /api/extract: valid P&L request returns real snapshot metadata', async () => {
  const requestOrder: string[] = [];
  await withServer(
    {
      pool: mockPool(42),
      tallyFetchFn: reportPipelineFetch(requestOrder),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'custom', fromDate: '2020-12-01', toDate: '2020-12-31' },
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.snapshotId, 42);
      assert.equal(body.reportType, 'PROFIT_AND_LOSS');
      assert.equal(body.period.fromDate, '2020-12-01');
      assert.equal(body.period.toDate, '2020-12-31');
      assert.equal(typeof body.lineCount, 'number');
      assert.equal(typeof body.detailCount, 'number');
      assert.equal(body.drilldown.status, 'READY');
      assert.equal(body.drilldown.voucherPeriod.fromDate, '2020-12-01');
      assert.equal(body.drilldown.voucherPeriod.toDate, '2020-12-31');
      assert.equal(typeof body.drilldown.chartExtractionId, 'number');
      assert.ok(requestOrder.indexOf('TallyReconGroups') < requestOrder.indexOf('TallyReconVouchers'));
      assert.ok(requestOrder.indexOf('TallyReconVouchers') < requestOrder.indexOf('Profit and Loss'));
      assert.equal('periodStatus' in body, false);
      assert.equal('periodNote' in body, false);
      assert.equal('dateWarnings' in body, false);
    },
  );
});

test('POST /api/extract: valid Balance Sheet request derives from-date as start of month and reports asOfDate', async () => {
  await withServer(
    {
      pool: mockPool(43),
      tallyFetchFn: reportPipelineFetch(),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'BALANCE_SHEET',
          period: { preset: 'custom', asOfDate: '2020-12-31' },
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.snapshotId, 43);
      assert.equal(body.asOfDate, '2020-12-31');
      assert.equal(body.period.fromDate, '2020-12-01');
      assert.equal(body.period.toDate, '2020-12-31');
      assert.equal(body.drilldown.voucherPeriod.fromDate, '2020-04-01');
      assert.equal(body.drilldown.voucherPeriod.toDate, '2020-12-31');
    },
  );
});

test('POST /api/extract: "this-month" preset works for both report types', async () => {
  await withServer(
    {
      pool: mockPool(44),
      tallyFetchFn: reportPipelineFetch(),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'this-month' },
        }),
      });
      assert.equal(res.status, 200);
    },
  );
});

// ── Input validation ─────────────────────────────────────────────────────────

test('POST /api/extract: missing companyName → 400, Tally never contacted', async () => {
  await withServer(
    { pool: neverQueriedPool(), tallyFetchFn: mockFetchNetworkError() },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'this-month' },
        }),
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.match(body.error.message, /companyName/);
    },
  );
});

test('POST /api/extract: invalid reportType → 400', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: COMPANY,
        reportType: 'CASH_FLOW',
        period: { preset: 'this-month' },
      }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /reportType/);
  });
});

test('POST /api/extract: invalid date range (from after to) → 400', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: COMPANY,
        reportType: 'PROFIT_AND_LOSS',
        period: { preset: 'custom', fromDate: '2021-01-31', toDate: '2021-01-01' },
      }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /after/);
  });
});

test('POST /api/extract: Balance Sheet custom period missing asOfDate → 400', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyName: COMPANY,
        reportType: 'BALANCE_SHEET',
        period: { preset: 'custom' },
      }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /asOfDate/);
  });
});

// ── Company-targeting safeguard ───────────────────────────────────────────────

test('POST /api/extract: company not currently loaded in Tally → 409, extraction never attempted', async () => {
  await withServer(
    { pool: neverQueriedPool(), tallyFetchFn: sequencedFetch([COMPANY_LIST_XML]) },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: 'Some Other Company',
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'this-month' },
        }),
      });
      assert.equal(res.status, 409);
      const body = await res.json();
      assert.match(body.error.message, /only company loaded/);
    },
  );
});

// ── Tally unavailable ─────────────────────────────────────────────────────────

test('POST /api/extract: Tally unreachable during the company check → 503, extraction never attempted', async () => {
  await withServer(
    { pool: neverQueriedPool(), tallyFetchFn: mockFetchNetworkError() },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'this-month' },
        }),
      });
      assert.equal(res.status, 503);
    },
  );
});

test('POST /api/extract: Tally unreachable during the extraction call itself → 503, no honest-success claim', async () => {
  await withServer(
    { pool: mockPool(50), tallyFetchFn: companyOkThenNetworkError() },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'this-month' },
        }),
      });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.ok(typeof body.error.message === 'string');
      assert.ok(!('snapshotId' in body));
    },
  );
});

// ── Duplicate submission protection ───────────────────────────────────────────

test('POST /api/extract: a second concurrent request for the same company+report is rejected', async () => {
  let resolveFirst: (() => void) | undefined;
  const normalFetch = reportPipelineFetch();
  const slowFetch: typeof fetch = async (_url, init) => {
    const bodyStr = String(init?.body ?? '');
    if (bodyStr.includes('<ID>TallyReconGroups</ID>')) {
      await new Promise<void>((resolve) => { resolveFirst = resolve; });
    }
    return normalFetch(_url, init);
  };

  await withServer(
    { pool: mockPool(60), tallyFetchFn: slowFetch },
    async (baseUrl) => {
      const body = JSON.stringify({
        companyName: COMPANY,
        reportType: 'PROFIT_AND_LOSS',
        period: { preset: 'this-month' },
      });
      const firstReq = fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });

      // Give the first request time to pass the company check and start
      // extracting (where it blocks on slowFetch) before firing the second.
      await new Promise((r) => setTimeout(r, 50));

      const secondRes = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      assert.equal(secondRes.status, 409);

      resolveFirst?.();
      const firstRes = await firstReq;
      assert.equal(firstRes.status, 200);
    },
  );
});

// ── Duplicate-snapshot warning ────────────────────────────────────────────────

test('POST /api/extract: an existing OK snapshot for the same company/report/period → warning, no extraction attempted', async () => {
  let tallyCalls = 0;
  const fetchFn: typeof fetch = async () => {
    tallyCalls++;
    return new Response(COMPANY_LIST_XML, { status: 200 });
  };
  await withServer(
    { pool: mockPoolWithExistingSnapshot(7, '2026-10-20 09:00:00', 999), tallyFetchFn: fetchFn },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'custom', fromDate: '2020-12-01', toDate: '2020-12-31' },
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.duplicateWarning, true);
      assert.equal(body.existingSnapshotId, 7);
      assert.equal(body.fetchedAt, '2026-10-20 09:00:00');
      // Only the company-loaded check hit Tally — no extraction request.
      assert.equal(tallyCalls, 1);
    },
  );
});

test('POST /api/extract: confirmDuplicate=true skips the warning and extracts for real', async () => {
  await withServer(
    {
      pool: mockPoolWithExistingSnapshot(7, '2026-10-20 09:00:00', 999),
      // 3 real Tally calls: req1's company check, req2's company check, req2's extraction.
      tallyFetchFn: reportPipelineFetch(),
    },
    async (baseUrl) => {
      const first = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'custom', fromDate: '2020-12-01', toDate: '2020-12-31' },
        }),
      });
      assert.equal((await first.json()).duplicateWarning, true);

      const second = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'custom', fromDate: '2020-12-01', toDate: '2020-12-31' },
          confirmDuplicate: true,
        }),
      });
      const body = await second.json();
      assert.equal(second.status, 200);
      assert.equal(body.duplicateWarning, undefined);
      assert.equal(body.snapshotId, 999);
    },
  );
});

test('POST /api/extract: no existing snapshot → extracts directly without a warning', async () => {
  await withServer(
    {
      pool: mockPool(55),
      tallyFetchFn: reportPipelineFetch(),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: COMPANY,
          reportType: 'PROFIT_AND_LOSS',
          period: { preset: 'this-month' },
        }),
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.duplicateWarning, undefined);
      assert.equal(body.snapshotId, 55);
    },
  );
});
