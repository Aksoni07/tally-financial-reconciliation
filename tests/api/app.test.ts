import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

// ── Helpers ───────────────────────────────────────────────────────────────────

function mockPool(queryFn: () => Promise<unknown>): Pool {
  return { query: queryFn } as unknown as Pool;
}

function okPool(): Pool {
  return mockPool(async () => ({ rows: [{ '?column?': 1 }] }));
}

function failingPool(): Pool {
  return mockPool(async () => {
    throw new Error('connection refused to 10.0.0.5 with password SuperSecret123');
  });
}

function mockFetchOk(body: string): typeof fetch {
  return async () => new Response(body, { status: 200 });
}

// "Default off" must be asserted explicitly, never assumed — a developer's own .env (e.g. set for
// manual testing of the voucher-diff feature) is loaded by dotenv in this same process.
async function withVoucherDiffFlagOff(fn: () => Promise<void>): Promise<void> {
  const prev = process.env.ENABLE_VOUCHER_DIFF;
  delete process.env.ENABLE_VOUCHER_DIFF;
  try {
    await fn();
  } finally {
    if (prev !== undefined) process.env.ENABLE_VOUCHER_DIFF = prev;
  }
}

function mockFetchNetworkError(): typeof fetch {
  return async () => {
    throw new Error('ECONNREFUSED 127.0.0.1:9000');
  };
}

const COMPANY_LIST_XML = `<ENVELOPE><BODY><DATA><COLLECTION>
  <COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const EMPTY_COLLECTION_XML = `<ENVELOPE><BODY><DATA><COLLECTION></COLLECTION></DATA></BODY></ENVELOPE>`;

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

// ── /api/health ──────────────────────────────────────────────────────────────

test('GET /api/health: returns ok when the database responds', async () => {
  await withVoucherDiffFlagOff(async () => {
    await withServer({ pool: okPool() }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/health`);
      const body = await res.json();
      assert.equal(res.status, 200);
      // features is additive (ENABLE_VOUCHER_DIFF, default off) — asserted by name, not by exact shape,
      // so this test doesn't need updating again for the next flag.
      assert.equal(body.status, 'ok');
      assert.equal(body.database, 'connected');
      assert.equal(body.features.voucherDiff, false);
    });
  });
});

test('GET /api/health: returns 503 and no internal detail when the database fails', async () => {
  await withServer({ pool: failingPool() }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.status, 'error');
    assert.ok(!JSON.stringify(body).includes('SuperSecret123'));
    assert.ok(!JSON.stringify(body).includes('10.0.0.5'));
  });
});

// ── /api/tally/status ────────────────────────────────────────────────────────

test('GET /api/tally/status: reports reachable true when Tally answers', async () => {
  await withServer(
    { pool: okPool(), tallyFetchFn: mockFetchOk(COMPANY_LIST_XML), tallyHost: '127.0.0.1', tallyPort: 9000 },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/tally/status`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.reachable, true);
      assert.equal(body.endpoint, '127.0.0.1:9000');
    },
  );
});

test('GET /api/tally/status: reports reachable false, with status 200, on connection failure', async () => {
  await withServer(
    { pool: okPool(), tallyFetchFn: mockFetchNetworkError(), tallyHost: '127.0.0.1', tallyPort: 9000 },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/tally/status`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.reachable, false);
      assert.ok(typeof body.message === 'string' && body.message.length > 0);
      assert.equal(body.endpoint, '127.0.0.1:9000');
    },
  );
});

// ── /api/companies ───────────────────────────────────────────────────────────

test('GET /api/companies: returns the companies Tally reports as loaded', async () => {
  await withServer(
    { pool: okPool(), tallyFetchFn: mockFetchOk(COMPANY_LIST_XML) },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/companies`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.deepEqual(body.companies, ['Venkateshwara Traders']);
      assert.ok(typeof body.note === 'string' && body.note.length > 0);
    },
  );
});

test('GET /api/companies: returns an empty list, not an error, when none are loaded', async () => {
  await withServer(
    { pool: okPool(), tallyFetchFn: mockFetchOk(EMPTY_COLLECTION_XML) },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/companies`);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.deepEqual(body.companies, []);
    },
  );
});

test('GET /api/companies: returns 503 when Tally is unreachable', async () => {
  await withServer(
    { pool: okPool(), tallyFetchFn: mockFetchNetworkError() },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/companies`);
      const body = await res.json();
      assert.equal(res.status, 503);
      assert.ok(typeof body.error.message === 'string');
    },
  );
});

// ── misc ──────────────────────────────────────────────────────────────────────

test('unknown route: returns 404 JSON', async () => {
  await withServer({ pool: okPool() }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.ok(body.error.message.includes('/api/does-not-exist'));
  });
});
