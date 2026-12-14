import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { createApp } from '../../src/api/app';

// ── Mock pool: queued responses consumed in call order ───────────────────────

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

function neverQueriedPool(): Pool {
  return { query: async () => { throw new Error('pool.query should not have been called'); } } as unknown as Pool;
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

// getSnapshotById's row shape (src/extract/store.ts): one query, by primary key.
const SNAPSHOT_ROW = {
  id: 57, company_name: 'Venkateshwara Traders', report_type: 'PROFIT_AND_LOSS',
  from_date: '2021-01-01', to_date: '2021-01-31', period_label: '2021-01-01 to 2021-01-31',
  fetched_at: '2026-10-28 10:00:00', status: 'OK', period_status: 'UNVERIFIED',
  period_note: null, error_message: null,
};

async function postReconcile(baseUrl: string, snapshotId: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/reconcile`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshotId }),
  });
}

// ── Input validation ─────────────────────────────────────────────────────────

test('POST /api/reconcile: missing snapshotId → 400, DB never touched', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, undefined);
    assert.equal(res.status, 400);
  });
});

test('POST /api/reconcile: non-numeric snapshotId → 400', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 'abc');
    assert.equal(res.status, 400);
  });
});

// ── Eligibility ───────────────────────────────────────────────────────────────

test('POST /api/reconcile: unknown snapshot id → 404', async () => {
  const { pool } = sequencedPool([[]]); // getSnapshotById finds nothing
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 999999);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.match(body.error.message, /No snapshot found with id 999999/);
  });
});

test('POST /api/reconcile: a Balance Sheet snapshot with no matching chart extraction → INSUFFICIENT', async () => {
  const { pool, queries } = sequencedPool([
    [{ ...SNAPSHOT_ROW, report_type: 'BALANCE_SHEET' }], // getSnapshotById
    [],                                                  // exact chart-extraction lookup finds nothing
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.reportType, 'BALANCE_SHEET');
    assert.equal(body.status, 'INSUFFICIENT');
    assert.equal(body.chartExtractionId, null);
    assert.match(body.note, /No Chart of Accounts extraction as of/);
    assert.equal(queries.length, 2); // getSnapshotById + chart-extraction lookup; never more
  });
});

test('POST /api/reconcile: a Balance Sheet snapshot corroborates via opening + vouchers = closing', async () => {
  const { pool, queries } = sequencedPool([
    [{ ...SNAPSHOT_ROW, report_type: 'BALANCE_SHEET', from_date: '2020-12-01', to_date: '2020-12-31' }], // getSnapshotById
    [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK' }],          // chart lookup
    [{ id: 1, period_check: 'ALL_WITHIN_REQUESTED' }],                                                   // covering voucher extraction
    [{ id: 2, name: 'Bank of Baroda-Savings A/c', parent_group: 'Bank Accounts', opening: '-1729703.89', closing: '-2100399.49' }], // chart_ledgers
    [{ ledger_name: 'Bank of Baroda-Savings A/c', s: '-370695.60', n: '8' }],                            // voucher sums
    [{ n: '8' }],                                                                                        // vouchersUsed
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.reportType, 'BALANCE_SHEET');
    assert.equal(body.requestedSnapshotId, 57);
    assert.equal(body.snapshotId, 57);
    assert.equal(body.status, 'CORROBORATED');
    assert.equal(body.matched, 1);
    assert.equal(body.discrepancies, 0);
    assert.equal(body.chartExtractionId, 63);
    assert.equal(body.voucherExtractionId, 1);
    assert.equal(body.ledgers[0].result, 'MATCH');
    assert.equal(body.ledgers[0].chartLedgerId, 2);
    assert.equal(body.ledgers[0].expectedClosing, body.ledgers[0].tallyClosing);
    assert.equal(queries.length, 6);
    assert.deepEqual(queries[0].values, [57]); // snapshot resolved by exact id
  });
});

test('POST /api/reconcile: a non-OK snapshot (e.g. ERROR) → 409', async () => {
  const { pool, queries } = sequencedPool([[{ ...SNAPSHOT_ROW, status: 'ERROR' }]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.match(body.error.message, /has status ERROR/);
    assert.equal(queries.length, 1);
  });
});

// ── reconcileReport's own ReconcileInputError surfaces as 409 ────────────────

test('POST /api/reconcile: an explicitly selected snapshot without detail lines is rejected', async () => {
  const { pool, queries } = sequencedPool([
    [SNAPSHOT_ROW],
    [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
    [],
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error.message, /Snapshot #57 has no P&L detail lines/);
  });
  assert.deepEqual(queries[2].values, [57]);
});

test('POST /api/reconcile: no covering voucher extraction → 409 with the actionable backend message', async () => {
  const { pool } = sequencedPool([
    [SNAPSHOT_ROW], // getSnapshotById
    [],             // exact snapshot reconciliation's voucher-extraction lookup finds nothing
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.match(body.error.message, /No OK voucher extraction covering/);
    assert.match(body.error.message, /npm run extract-vouchers/);
  });
});

// ── Successful reconciliation ────────────────────────────────────────────────

test('POST /api/reconcile: corroborated ledgers → CORROBORATED, requestedSnapshotId echoed', async () => {
  const { pool, queries } = sequencedPool([
    [SNAPSHOT_ROW],                                   // getSnapshotById
    [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }], // voucher extraction lookup
    [{ parent_label: 'Direct Expenses', line_label: 'Rent', raw_amount: '50000.00', amount: '50000.00' }], // detail lines
    [{ line_label: 'Direct Expenses', raw_amount: '50000.00' }],                                            // parent lines
    [{ ledger_name: 'Rent', s: '50000.00', n: '1' }],   // voucher sums
    [],                                                 // no chart extraction linked to this snapshot
    [{ n: '1' }],                                       // vouchersUsed
    [],                                                 // nonPostingInRange
    [{ unknown: '0', unbalanced: '0' }],                // flags
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.requestedSnapshotId, 57);
    assert.equal(body.snapshotId, 57);
    assert.equal(body.voucherExtractionId, 12);
    assert.equal(body.status, 'CORROBORATED');
    assert.equal(body.matched, 1);
    assert.equal(body.mismatched, 0);
    assert.equal(body.vouchersUsed, 1);
    assert.equal(body.openingBalanceChartExtractionId, null);
    assert.equal(queries.length, 9); // getSnapshotById + exact-snapshot reconciliation's 8 queries
    assert.deepEqual(queries[0].values, [57]);
    assert.deepEqual(queries[2].values, [57]); // detail rows come from the explicitly selected id
  });
});

test('POST /api/reconcile: a genuine ledger difference → DISCREPANCY, visible per-ledger', async () => {
  const { pool } = sequencedPool([
    [SNAPSHOT_ROW],
    [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
    [{ parent_label: 'Direct Expenses', line_label: 'Rent', raw_amount: '50000.00', amount: '50000.00' }],
    [{ line_label: 'Direct Expenses', raw_amount: '50000.00' }],
    [{ ledger_name: 'Rent', s: '40000.00', n: '1' }], // vouchers disagree with Tally's figure
    [], // no chart extraction linked to this snapshot
    [{ n: '1' }],
    [],
    [{ unknown: '0', unbalanced: '0' }],
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 57);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.status, 'DISCREPANCY');
    assert.equal(body.mismatched, 1);
    const rent = body.ledgers.find((l: { ledger: string }) => l.ledger === 'Rent');
    assert.equal(rent.tallyAmount, '50000.00');
    assert.equal(rent.voucherSum, '40000.00');
    assert.equal(rent.result, 'MISMATCH');
  });
});

// ── Duplicate-submission protection ───────────────────────────────────────────

test('POST /api/reconcile: duplicate-period snapshots reconcile the exact first or second selected id', async () => {
  for (const [snapshotId, tallyAmount] of [[57, '50000.00'], [58, '60000.00']] as const) {
    const selectedSnapshot = { ...SNAPSHOT_ROW, id: snapshotId };
    const { pool, queries } = sequencedPool([
      [selectedSnapshot],
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
      [{ parent_label: 'Direct Expenses', line_label: 'Rent', raw_amount: tallyAmount, amount: tallyAmount }],
      [{ line_label: 'Direct Expenses', raw_amount: tallyAmount }],
      [{ ledger_name: 'Rent', s: tallyAmount, n: '1' }],
      [], // no chart extraction linked to this snapshot
      [{ n: '1' }],
      [],
      [{ unknown: '0', unbalanced: '0' }],
    ]);
    await withServer({ pool }, async (baseUrl) => {
      const res = await postReconcile(baseUrl, snapshotId);
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.requestedSnapshotId, snapshotId);
      assert.equal(body.snapshotId, snapshotId);
      assert.equal(body.ledgers[0].tallyAmount, tallyAmount);
    });
    const detailQuery = queries.find((query) => query.text.includes('FROM report_detail_lines'))!;
    assert.deepEqual(detailQuery.values, [snapshotId]);
    assert.equal(queries.filter((query) => query.text.includes('rs.from_date = $2')).length, 0);
  }
});

test('POST /api/reconcile: derives company and reporting period from the exact selected snapshot', async () => {
  const otherCompanySnapshot = {
    ...SNAPSHOT_ROW,
    id: 88,
    company_name: 'Other Company',
    from_date: '2021-02-01',
    to_date: '2021-02-28',
  };
  const { pool, queries } = sequencedPool([
    [otherCompanySnapshot],
    [{ id: 19, period_check: 'ALL_WITHIN_REQUESTED' }],
    [{ parent_label: 'Direct Expenses', line_label: 'Rent', raw_amount: '10.00', amount: '10.00' }],
    [{ line_label: 'Direct Expenses', raw_amount: '10.00' }],
    [{ ledger_name: 'Rent', s: '10.00', n: '1' }],
    [], // no chart extraction linked to this snapshot
    [{ n: '1' }],
    [],
    [{ unknown: '0', unbalanced: '0' }],
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await postReconcile(baseUrl, 88);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.snapshotId, 88);
    assert.deepEqual([body.fromDate, body.toDate], ['2021-02-01', '2021-02-28']);
  });
  const voucherQuery = queries.find((query) => query.text.includes('FROM voucher_extractions vx'))!;
  assert.deepEqual(voucherQuery.values, ['Other Company', '2021-02-01', '2021-02-28']);
  const detailQuery = queries.find((query) => query.text.includes('FROM report_detail_lines'))!;
  assert.deepEqual(detailQuery.values, [88]);
});

// ── GET /api/snapshots/:id/pnl-ledger-vouchers (P&L ledger drill-down) ────────

function getPnlDrill(baseUrl: string, id: number | string, ledgerName?: string): Promise<Response> {
  const qs = ledgerName === undefined ? '' : `?ledgerName=${encodeURIComponent(ledgerName)}`;
  return fetch(`${baseUrl}/api/snapshots/${id}/pnl-ledger-vouchers${qs}`);
}

test('GET pnl-ledger-vouchers: missing ledgerName → 400, DB never touched', async () => {
  await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
    const res = await getPnlDrill(baseUrl, 57);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error.message, /"ledgerName" is required/);
  });
});

test('GET pnl-ledger-vouchers: a Balance Sheet snapshot → 400 (P&L only)', async () => {
  const { pool, queries } = sequencedPool([[{ ...SNAPSHOT_ROW, report_type: 'BALANCE_SHEET' }]]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await getPnlDrill(baseUrl, 57, 'Rent');
    assert.equal(res.status, 400);
    assert.match((await res.json()).error.message, /Profit & Loss snapshots only/);
    assert.equal(queries.length, 1); // getSnapshotById only; no voucher work
  });
});

test('GET pnl-ledger-vouchers: no covering voucher extraction → 409', async () => {
  const { pool } = sequencedPool([[SNAPSHOT_ROW], []]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await getPnlDrill(baseUrl, 57, 'Rent');
    assert.equal(res.status, 409);
    assert.match((await res.json()).error.message, /No OK voucher extraction covering/);
  });
});

test('GET pnl-ledger-vouchers: lists the posting entries and derives window + extraction from the snapshot', async () => {
  const { pool, queries } = sequencedPool([
    [SNAPSHOT_ROW],                                      // getSnapshotById
    [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],  // covering voucher extraction
    [{ n: '2', s: '90000.00' }],                         // totals (count + sum)
    [                                                    // entry rows
      { voucher_id: 801, extraction_id: 12, voucher_date: '2021-01-05', voucher_type: 'Sales',
        voucher_number: '1', narration: null, is_cancelled: false, is_optional: false,
        entries_balance: true, entry_order: 2, raw_ledger_name: 'Sales', amount: '50000.00', is_deemed_positive: true },
      { voucher_id: 802, extraction_id: 12, voucher_date: '2021-01-18', voucher_type: 'Sales',
        voucher_number: '2', narration: null, is_cancelled: false, is_optional: false,
        entries_balance: true, entry_order: 2, raw_ledger_name: 'Sales', amount: '40000.00', is_deemed_positive: true },
    ],
  ]);
  await withServer({ pool }, async (baseUrl) => {
    const res = await getPnlDrill(baseUrl, 57, 'Sales');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.snapshotId, 57);
    assert.equal(body.voucherExtractionId, 12);
    assert.equal(body.ledgerName, 'Sales');
    assert.deepEqual([body.fromDate, body.toDate], ['2021-01-01', '2021-01-31']);
    assert.equal(body.total, 2);
    assert.equal(body.totalAmount, '90000.00');
    assert.equal(body.entries.length, 2);
    assert.equal(body.entries[0].voucherId, 801);
    assert.equal(body.entries[0].voucherExtractionId, 12); // used for the voucher deep link
    assert.equal(body.entries[1].amount, '40000.00');
    // The covering-extraction lookup is scoped to the snapshot's own company and dates.
    assert.deepEqual(queries[1].values, ['Venkateshwara Traders', '2021-01-01', '2021-01-31']);
    // The entry query is scoped to that extraction, window and ledger name — the sum's exact filter.
    assert.deepEqual(queries[3].values, [12, '2021-01-01', '2021-01-31', 'Sales', 50, 0]);
  });
});

test('POST /api/reconcile: a second concurrent request for the same snapshot is rejected', async () => {
  let resolveFirst: (() => void) | undefined;
  const queries: { text: string; values?: unknown[] }[] = [];
  const responses: Record<string, unknown>[][] = [
    [SNAPSHOT_ROW],
    [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
    [{ parent_label: 'Direct Expenses', line_label: 'Rent', raw_amount: '0.00', amount: '0.00' }],
    [],
    [],
    [], // no chart extraction linked to this snapshot
    [{ n: '0' }],
    [],
    [{ unknown: '0', unbalanced: '0' }],
  ];
  let idx = 0;
  const pool = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      if (idx === 0) {
        await new Promise<void>((resolve) => { resolveFirst = resolve; });
      }
      const rows = responses[idx++] ?? [];
      return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
    },
  } as unknown as Pool;

  await withServer({ pool }, async (baseUrl) => {
    const firstReq = postReconcile(baseUrl, 57);

    await new Promise((r) => setTimeout(r, 50));

    const secondRes = await postReconcile(baseUrl, 57);
    assert.equal(secondRes.status, 409);

    resolveFirst?.();
    const firstRes = await firstReq;
    assert.equal(firstRes.status, 200);
  });
});
