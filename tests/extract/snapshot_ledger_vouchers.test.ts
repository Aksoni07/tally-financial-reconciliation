import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import {
  getSnapshotLedgerVouchers, getSnapshotLedgerVoucherMonths, SnapshotChartDrilldownError,
} from '../../src/extract/chart_store';

type Snapshot = {
  status: string;
  report_type: string;
  chart_extraction_id: number | null;
  from_date: string;
  to_date: string;
  chart_balance_from_date: string | null;
  chart_balance_to_date: string | null;
};

function mockPool(snapshot: Snapshot) {
  const queries: { text: string; values?: unknown[] }[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    let rows: Record<string, unknown>[] = [];
    if (text.includes('FROM report_snapshots rs')) {
      rows = [snapshot];
    } else if (text.includes('WITH RECURSIVE matched_groups')) {
      rows = [{ id: 12 }];
    } else if (text.includes('FROM chart_ledgers cl') && text.includes('JOIN chart_extractions')) {
      rows = [{
        guid: 'ledger-guid',
        name: 'Cash',
        extraction_id: 42,
        company_id: 2,
        company_name: 'Ashish Demo Company',
      }];
    } else if (text.includes('SELECT COUNT(*)')) {
      rows = [{ count: '0' }];
    } else if (text.includes("GROUP BY date_trunc('month'")) {
      rows = [];
    }
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  return {
    pool: { query } as unknown as Pool,
    queries,
  };
}

function snapshot(reportType: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET'): Snapshot {
  return {
    status: 'OK',
    report_type: reportType,
    chart_extraction_id: 42,
    from_date: '2026-10-01',
    to_date: '2026-10-31',
    chart_balance_from_date: '2026-04-01',
    chart_balance_to_date: '2026-10-31',
  };
}

test('Balance Sheet voucher details use the linked chart financial-year activity window', async () => {
  const { pool, queries } = mockPool(snapshot('BALANCE_SHEET'));
  await getSnapshotLedgerVouchers(pool, 55, 12);

  const voucherQuery = queries.find((entry) => entry.text.includes('LIMIT $5 OFFSET $6'));
  assert.ok(voucherQuery);
  assert.deepEqual(voucherQuery.values, [12, 42, '2026-04-01', '2026-10-31', 20, 0]);
});

test('P&L voucher details stay scoped to the report period', async () => {
  const { pool, queries } = mockPool(snapshot('PROFIT_AND_LOSS'));
  await getSnapshotLedgerVouchers(pool, 55, 12);

  const voucherQuery = queries.find((entry) => entry.text.includes('LIMIT $5 OFFSET $6'));
  assert.ok(voucherQuery);
  assert.deepEqual(voucherQuery.values, [12, 42, '2026-10-01', '2026-10-31', 20, 0]);
});

test('monthly summary (Balance Sheet): uses the linked chart financial-year activity window, same scope as the voucher list', async () => {
  const { pool, queries } = mockPool(snapshot('BALANCE_SHEET'));
  await getSnapshotLedgerVoucherMonths(pool, 55, 12);

  const monthsQuery = queries.find((entry) => entry.text.includes("GROUP BY date_trunc('month'"));
  assert.ok(monthsQuery);
  assert.deepEqual(monthsQuery.values, [12, 42, '2026-04-01', '2026-10-31']);
});

test('monthly summary (P&L): stays scoped to the report period, same scope as the voucher list', async () => {
  const { pool, queries } = mockPool(snapshot('PROFIT_AND_LOSS'));
  await getSnapshotLedgerVoucherMonths(pool, 55, 12);

  const monthsQuery = queries.find((entry) => entry.text.includes("GROUP BY date_trunc('month'"));
  assert.ok(monthsQuery);
  assert.deepEqual(monthsQuery.values, [12, 42, '2026-10-01', '2026-10-31']);
});

test('a report linked to a chart without date coverage reports an explicit error', async () => {
  const noChartWindow = snapshot('BALANCE_SHEET');
  noChartWindow.chart_balance_from_date = null;
  noChartWindow.chart_balance_to_date = null;
  const { pool } = mockPool(noChartWindow);

  await assert.rejects(
    () => getSnapshotLedgerVouchers(pool, 55, 12),
    (error: unknown) =>
      error instanceof SnapshotChartDrilldownError &&
      error.code === 'CHART_PERIOD_UNAVAILABLE',
  );
});

test('monthly summary: the same scope validation applies — a chart without date coverage reports the same explicit error', async () => {
  const noChartWindow = snapshot('BALANCE_SHEET');
  noChartWindow.chart_balance_from_date = null;
  noChartWindow.chart_balance_to_date = null;
  const { pool } = mockPool(noChartWindow);

  await assert.rejects(
    () => getSnapshotLedgerVoucherMonths(pool, 55, 12),
    (error: unknown) =>
      error instanceof SnapshotChartDrilldownError &&
      error.code === 'CHART_PERIOD_UNAVAILABLE',
  );
});
