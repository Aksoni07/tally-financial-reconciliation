import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

type Row = Record<string, unknown>;

const SNAPSHOT_ROW: Row = {
  id: 57,
  report_type: 'PROFIT_AND_LOSS',
  status: 'OK',
  from_date: '2021-01-01',
  to_date: '2021-01-31',
  company_name: 'Ashish Demo Company',
  chart_link_status: 'LINKED',
  chart_extraction_id: 106,
  chart_extraction_status: 'OK',
  chart_balance_from_date: '2020-04-01',
  chart_balance_to_date: '2021-03-31',
};

const VOUCHER_ROW: Row = {
  voucher_id: 55,
  voucher_extraction_id: 4,
  voucher_date: '2021-01-15',
  voucher_type: 'Journal',
  voucher_number: 'JV-1',
  narration: 'Sales entry',
  is_cancelled: false,
  is_optional: false,
  affects_accounts: true,
  entries_balance: true,
  entry_id: 101,
  entry_order: 1,
  ledger_name: 'Sales',
  raw_ledger_name: 'Sales',
  raw_amount: '100.00',
  amount: '100.00',
  is_deemed_positive: false,
  match_note: 'matched to chart extraction 106',
};

function mockPool(options: {
  snapshot?: Row | null;
  groups?: Row[];
  ledgerExtractionId?: number;
  voucherRows?: Row[];
  monthRows?: Row[];
} = {}) {
  const queries: { text: string; values?: unknown[] }[] = [];
  const rows = (items: Row[]) => ({ rows: items, rowCount: items.length, command: '', oid: 0, fields: [] });
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    if (text.includes('FROM report_snapshots rs')) {
      return rows(options.snapshot === null ? [] : [options.snapshot ?? SNAPSHOT_ROW]);
    }
    if (text.includes('SELECT status, report_type, chart_extraction_id')) {
      const snapshot = options.snapshot === null ? null : options.snapshot ?? SNAPSHOT_ROW;
      return rows(snapshot ? [{
        status: snapshot.status,
        report_type: snapshot.report_type,
        chart_extraction_id: snapshot.chart_extraction_id,
        from_date: snapshot.from_date,
        to_date: snapshot.to_date,
      }] : []);
    }
    if (text.includes('FROM report_lines rl')) return rows(options.groups ?? [{
      line_order: 1,
      line_label: 'Sales Accounts',
      reported_amount: '100.00',
      chart_group_guid: 'group-sales',
      chart_group_name: 'Sales Accounts',
    }]);
    if (text.includes('WITH RECURSIVE matched_groups')) {
      return rows((options.ledgerExtractionId ?? 106) === 106 ? [{ id: 10 }] : []);
    }
    if (text.includes('FROM chart_ledgers cl')) {
      return rows([{
        guid: 'ledger-sales',
        name: 'Sales',
        extraction_id: options.ledgerExtractionId ?? 106,
        company_id: 2,
        company_name: 'Ashish Demo Company',
      }]);
    }
    if (text.includes("GROUP BY date_trunc('month'")) {
      return rows(options.monthRows ?? [
        { month: '2021-01-01', voucher_count: '1', debit_total: '0.00', credit_total: '100.00' },
      ]);
    }
    if (text.includes('SELECT COUNT(*)')) return rows([{ count: String((options.voucherRows ?? [VOUCHER_ROW]).length) }]);
    if (text.includes('LIMIT $5 OFFSET $6')) return rows(options.voucherRows ?? [VOUCHER_ROW]);
    if (text.includes('LIMIT $3 OFFSET $4')) return rows(options.voucherRows ?? [VOUCHER_ROW]);
    return rows([]);
  };
  return { pool: { query } as unknown as Pool, queries };
}

async function withServer(pool: Pool, run: (baseUrl: string) => Promise<void>) {
  const server = createApp({ pool }).listen(0);
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('chart drill-down returns only the report groups matched in the exact linked chart', async () => {
  const { pool, queries } = mockPool();
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-drilldown`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.snapshotId, 57);
    assert.equal(body.chartExtractionId, 106);
    assert.equal(body.groups[0].chartGroupGuid, 'group-sales');
    assert.equal(body.groups[0].reportedAmount, '100.00');
  });
  assert.deepEqual(queries.find((query) => query.text.includes('FROM report_lines rl'))?.values, [57, 106]);
  assert.ok(queries.find((query) => query.text.includes('FROM report_lines rl'))?.text.includes("rl.match_status = 'MATCHED'"));
});

test('chart drill-down returns an explicit unlinked state without querying guessed groups', async () => {
  const { pool, queries } = mockPool({
    snapshot: { ...SNAPSHOT_ROW, chart_link_status: 'NO_EXTRACTION_AVAILABLE', chart_extraction_id: null },
  });
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-drilldown`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.chartExtractionId, null);
    assert.deepEqual(body.groups, []);
  });
  assert.equal(queries.some((query) => query.text.includes('FROM report_lines rl')), false);
});

test('report ledger vouchers use the exact linked chart and the report snapshot date range', async () => {
  const { pool, queries } = mockPool();
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/vouchers?limit=5&offset=2`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.chartExtractionId, 106);
    assert.equal(body.total, 1);
    assert.equal(body.vouchers[0].voucherDate, '2021-01-15');
  });
  const voucherQuery = queries.find((query) => query.text.includes('LIMIT $5 OFFSET $6'));
  assert.deepEqual(voucherQuery?.values, [10, 106, '2021-01-01', '2021-01-31', 5, 2]);
  assert.ok(voucherQuery?.text.includes('v.voucher_date BETWEEN $3 AND $4'));
  assert.ok(voucherQuery?.text.includes('m.chart_extraction_id = $2'));
  const allowedLedgerQuery = queries.find((query) => query.text.includes('WITH RECURSIVE matched_groups'));
  assert.deepEqual(allowedLedgerQuery?.values, [57, 106, 10]);
});

test('report ledger vouchers reject a ledger from a different chart extraction', async () => {
  const { pool, queries } = mockPool({ ledgerExtractionId: 999 });
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/vouchers`);
    assert.equal(response.status, 404);
  });
  assert.equal(queries.some((query) => query.text.includes('SELECT COUNT(*)')), false);
});

test('report ledger vouchers reject snapshots with no saved chart link', async () => {
  const { pool } = mockPool({
    snapshot: { ...SNAPSHOT_ROW, chart_extraction_id: null, chart_link_status: 'NO_EXTRACTION_AVAILABLE' },
  });
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/vouchers`);
    assert.equal(response.status, 409);
  });
});

test('report ledger vouchers: ?month narrows further, composed with the report\'s own period scope', async () => {
  const { pool, queries } = mockPool();
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/vouchers?month=2021-01-01`);
    assert.equal(response.status, 200);
  });
  const voucherQuery = queries.find((query) => query.text.includes("date_trunc('month', v.voucher_date)") && query.text.includes('ORDER BY'));
  assert.ok(voucherQuery);
  assert.ok(voucherQuery!.values?.includes('2021-01-01'));
});

test('report ledger vouchers: ?month is rejected with 400 when malformed, never silently ignored', async () => {
  const { pool } = mockPool();
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/vouchers?month=not-a-date`);
    assert.equal(response.status, 400);
  });
});

test('report ledger voucher-months: uses the exact linked chart and the report snapshot date range, grouped by month', async () => {
  const { pool, queries } = mockPool();
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/voucher-months`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.chartExtractionId, 106);
    assert.deepEqual(body.months, [
      { month: '2021-01-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '100.00' },
    ]);
  });
  const monthsQuery = queries.find((query) => query.text.includes("GROUP BY date_trunc('month'"));
  assert.deepEqual(monthsQuery?.values, [10, 106, '2021-01-01', '2021-01-31']);
  const allowedLedgerQuery = queries.find((query) => query.text.includes('WITH RECURSIVE matched_groups'));
  assert.deepEqual(allowedLedgerQuery?.values, [57, 106, 10]);
});

test('report ledger voucher-months: rejects a ledger from a different chart extraction', async () => {
  const { pool, queries } = mockPool({ ledgerExtractionId: 999 });
  await withServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshots/57/chart-ledgers/10/voucher-months`);
    assert.equal(response.status, 404);
  });
  assert.equal(queries.some((query) => query.text.includes("GROUP BY date_trunc('month'")), false);
});
