/**
 * Tests for POST /api/snapshots/:id/voucher-diff (src/api/app.ts).
 *
 * Feature-flagged behind ENABLE_VOUCHER_DIFF (default off) — most tests set it for the duration
 * of the test and restore it afterward, so this suite never leaks the flag into other test files.
 * DB and Tally are both mocked, the same conventions as tests/api/reconcile.test.ts and
 * tests/api/vouchers.test.ts.
 */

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

/** Runs fn with ENABLE_VOUCHER_DIFF set, restoring the previous value (likely undefined) afterward. */
async function withFlagOn(fn: () => Promise<void>): Promise<void> {
  const prev = process.env.ENABLE_VOUCHER_DIFF;
  process.env.ENABLE_VOUCHER_DIFF = 'true';
  try {
    await fn();
  } finally {
    if (prev === undefined) delete process.env.ENABLE_VOUCHER_DIFF;
    else process.env.ENABLE_VOUCHER_DIFF = prev;
  }
}

// "Default off" must be asserted explicitly, never assumed — a developer's own .env (e.g. set for
// manual testing) is loaded by dotenv in this same process and would otherwise leak in here.
async function withFlagOff(fn: () => Promise<void>): Promise<void> {
  const prev = process.env.ENABLE_VOUCHER_DIFF;
  delete process.env.ENABLE_VOUCHER_DIFF;
  try {
    await fn();
  } finally {
    if (prev !== undefined) process.env.ENABLE_VOUCHER_DIFF = prev;
  }
}

const SNAPSHOT_ROW = {
  id: 57, company_name: 'Venkateshwara Traders', report_type: 'PROFIT_AND_LOSS',
  from_date: '2021-01-01', to_date: '2021-01-31', period_label: '2021-01-01 to 2021-01-31',
  fetched_at: '2026-10-28 10:00:00', status: 'OK', period_status: 'UNVERIFIED',
  period_note: null, error_message: null,
};

const COMPANY_LIST_XML =
  '<ENVELOPE><BODY><DATA><COLLECTION><COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>';
const TWO_COMPANIES_XML =
  '<ENVELOPE><BODY><DATA><COLLECTION>' +
  '<COMPANY><NAME TYPE="String">Venkateshwara Traders</NAME></COMPANY>' +
  '<COMPANY><NAME TYPE="String">Other Co</NAME></COMPANY>' +
  '</COLLECTION></DATA></BODY></ENVELOPE>';

const VOUCHER_TYPES_XML =
  '<ENVELOPE><BODY><DATA><COLLECTION>' +
  '<VOUCHERTYPE NAME="Payment"><PARENT TYPE="String">Payment</PARENT></VOUCHERTYPE>' +
  '</COLLECTION></DATA></BODY></ENVELOPE>';

function voucherCollectionXml(
  entries: { guid: string; date: string; number: string; amount: string }[],
  ledgerName = 'Rent',
): string {
  const vouchers = entries.map((e) =>
    '<VOUCHER>' +
    `<GUID>${e.guid}</GUID><DATE>${e.date}</DATE><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME>` +
    `<VOUCHERNUMBER>${e.number}</VOUCHERNUMBER><ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL>` +
    `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${ledgerName}</LEDGERNAME><AMOUNT>${e.amount}</AMOUNT></ALLLEDGERENTRIES.LIST>` +
    '</VOUCHER>',
  ).join('');
  return `<ENVELOPE><BODY><DATA><COLLECTION>${vouchers}</COLLECTION></DATA></BODY></ENVELOPE>`;
}

const BS_SNAPSHOT_ROW = {
  ...SNAPSHOT_ROW, report_type: 'BALANCE_SHEET', from_date: '2020-12-01', to_date: '2020-12-31',
};

/** Routes each Tally call by request body: company list, voucher types, else the voucher collection. */
function tallyFetchFn(opts: { companies?: string; voucherXml?: string } = {}): typeof fetch {
  return async (_url, init) => {
    const body = String(init?.body ?? '');
    if (body.includes('List of Companies')) return new Response(opts.companies ?? COMPANY_LIST_XML, { status: 200 });
    if (body.includes('<TYPE>VoucherType</TYPE>')) return new Response(VOUCHER_TYPES_XML, { status: 200 });
    return new Response(opts.voucherXml ?? voucherCollectionXml([]), { status: 200 });
  };
}

async function postVoucherDiff(
  baseUrl: string, snapshotId: number | string, body: Record<string, unknown> = { ledgerName: 'Rent' },
): Promise<Response> {
  return fetch(`${baseUrl}/api/snapshots/${snapshotId}/voucher-diff`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

// ── Feature flag ──────────────────────────────────────────────────────────────

test('POST voucher-diff: feature disabled by default → 404, DB never touched', async () => {
  await withFlagOff(async () => {
    await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57);
      assert.equal(res.status, 404);
      assert.match((await res.json()).error.message, /not enabled/);
    });
  });
});

test('GET /api/health reflects the flag', async () => {
  await withFlagOff(async () => {
    const { pool } = sequencedPool([[{ ok: 1 }]]);
    await withServer({ pool }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/health`);
      const body = await res.json();
      assert.equal(body.features.voucherDiff, false);
    });
  });
  await withFlagOn(async () => {
    const { pool: pool2 } = sequencedPool([[{ ok: 1 }]]);
    await withServer({ pool: pool2 }, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/health`);
      assert.equal((await res.json()).features.voucherDiff, true);
    });
  });
});

// ── Input validation (flag on) ────────────────────────────────────────────────

test('POST voucher-diff: missing ledgerName → 400, DB never touched', async () => {
  await withFlagOn(async () => {
    await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, {});
      assert.equal(res.status, 400);
      assert.match((await res.json()).error.message, /"ledgerName" is required/);
    });
  });
});

test('POST voucher-diff: non-integer snapshot id → 400', async () => {
  await withFlagOn(async () => {
    await withServer({ pool: neverQueriedPool() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 'abc');
      assert.equal(res.status, 400);
    });
  });
});

// ── Eligibility ────────────────────────────────────────────────────────────────

test('POST voucher-diff: unknown snapshot id → 404', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([[]]);
    await withServer({ pool }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 999999);
      assert.equal(res.status, 404);
    });
  });
});

// Balance Sheet is now a supported report type for this route (see the "Balance Sheet branch"
// section below) — this 400 only remains for a genuinely unsupported report type.
test('POST voucher-diff: an unsupported report type → 400, never reaches the voucher fetch', async () => {
  await withFlagOn(async () => {
    const { pool, queries } = sequencedPool([[{ ...SNAPSHOT_ROW, report_type: 'CASH_FLOW' }]]);
    await withServer({ pool }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57);
      assert.equal(res.status, 400);
      assert.match((await res.json()).error.message, /Profit & Loss and Balance Sheet snapshots only/);
      assert.equal(queries.length, 1);
    });
  });
});

test('POST voucher-diff: a non-OK snapshot → 409', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([[{ ...SNAPSHOT_ROW, status: 'ERROR' }]]);
    await withServer({ pool }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57);
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /has status ERROR/);
    });
  });
});

test('POST voucher-diff: more than one company loaded in Tally → 409, never reaches the voucher fetch', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([[SNAPSHOT_ROW]]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ companies: TWO_COMPANIES_XML }) }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57);
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /only company loaded/);
    });
  });
});

test('POST voucher-diff: no covering voucher extraction → 409', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([[SNAPSHOT_ROW], []]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57);
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /No OK voucher extraction covering/);
    });
  });
});

// ── Happy path ─────────────────────────────────────────────────────────────────

test('POST voucher-diff: reports added/removed/changed and the live-consistency check', async () => {
  await withFlagOn(async () => {
    const { pool, queries } = sequencedPool([
      [SNAPSHOT_ROW],                                      // getSnapshotById
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],  // findCoveringVoucherExtraction
      [                                                     // getStoredVoucherEntriesByGuid
        { guid: 'g-1', voucher_date: '2021-01-05', voucher_type: 'Payment', voucher_number: '12', s: '-50000.00' },
        { guid: 'g-2', voucher_date: '2021-01-20', voucher_type: 'Payment', voucher_number: '13', s: '-10000.00' },
      ],
    ]);
    const liveXml = voucherCollectionXml([
      { guid: 'g-1', date: '20210105', number: '12', amount: '-50000.00' }, // unchanged
      { guid: 'g-3', date: '20210128', number: '14', amount: '-7000.00' },  // added
      // g-2 (removed): no longer present live
    ]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Rent', tallyLiveAmount: '-57000.00' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.snapshotId, 57);
      assert.equal(body.voucherExtractionId, 12);
      assert.equal(body.ledgerName, 'Rent');
      assert.equal(body.added.length, 1);
      assert.equal(body.added[0].guid, 'g-3');
      assert.equal(body.removed.length, 1);
      assert.equal(body.removed[0].guid, 'g-2');
      assert.equal(body.changed.length, 0);
      assert.equal(body.unchangedCount, 1);
      assert.equal(body.liveVoucherSum, '-57000.00');
      assert.equal(body.consistency, 'MATCH');
      // No chart extraction linked to this snapshot (queries run out → getChartOpeningBalances abstains).
      assert.equal(body.openingBalanceUsed, '0.00');
      // Covering-extraction lookup and stored-entry lookup are scoped to the snapshot's own window.
      assert.deepEqual(queries[1].values, ['Venkateshwara Traders', '2021-01-01', '2021-01-31']);
      assert.deepEqual(queries[2].values, [12, '2021-01-01', '2021-01-31', 'Rent']);
    });
  });
});

// A ledger can carry a manually-entered opening balance on its master, which Tally folds into its
// own reported P&L figure — the live consistency check must accept that explanation too, the same
// either/or rule reconcileLedgers already applies on the stored side (src/validate/reconcile.ts).
test('POST voucher-diff: a ledger whose Tally figure includes a carried-in opening balance still MATCHes', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [SNAPSHOT_ROW],                                                                          // getSnapshotById
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],                                       // findCoveringVoucherExtraction
      [{ guid: 'g-1', voucher_date: '2021-01-05', voucher_type: 'Payment', voucher_number: '12', s: '20000.00' }], // getStoredVoucherEntriesByGuid
      [{ id: 5, balance_from_date: '2021-01-01', fy_anchor_date: null, company_name: 'Venkateshwara Traders' }],   // getChartOpeningBalances: chart lookup
      [{ name: 'Rent', s: '76000.00' }],                                                        // getChartOpeningBalances: chart_ledgers sum
    ]);
    const liveXml = voucherCollectionXml([{ guid: 'g-1', date: '20210105', number: '12', amount: '20000.00' }]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      // Tally's live figure (96000.00) is opening (76000.00) + this period's vouchers (20000.00) —
      // the live voucher sum alone (20000.00) would never equal it.
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Rent', tallyLiveAmount: '96000.00' });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.liveVoucherSum, '20000.00');
      assert.equal(body.openingBalanceUsed, '76000.00');
      assert.equal(body.consistency, 'MATCH');
    });
  });
});

test('POST voucher-diff: a mismatched live sum is reported, not silently corrected', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [SNAPSHOT_ROW],
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
      [{ guid: 'g-1', voucher_date: '2021-01-05', voucher_type: 'Payment', voucher_number: '12', s: '-50000.00' }],
    ]);
    const liveXml = voucherCollectionXml([{ guid: 'g-1', date: '20210105', number: '12', amount: '-50000.00' }]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Rent', tallyLiveAmount: '-999.00' });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.consistency, 'MISMATCH');
    });
  });
});

// ── Balance Sheet branch ───────────────────────────────────────────────────────
// A Balance Sheet snapshot's own from_date is not the real reconciliation window (it's just
// "first of the calendar month") — runLiveBsVoucherDiff resolves the real window from the Chart
// of Accounts extraction itself (getChartLedgerBalance), so these tests mock the chart_extractions/
// chart_ledgers queries, not a direct pass-through of the snapshot's own dates.

test('POST voucher-diff: a Balance Sheet ledger whose opening + live vouchers match Tally\'s live closing → MATCH', async () => {
  await withFlagOn(async () => {
    const { pool, queries } = sequencedPool([
      [BS_SNAPSHOT_ROW],                                                                        // getSnapshotById
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }], // chart lookup
      [{ id: 5, parent_group: 'Bank Accounts', opening: '100.00', closing: '600.00', fy_opening: null, fy_closing: null }], // chart_ledgers (by name)
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],                                        // findCoveringVoucherExtraction
      [{ guid: 'g-1', voucher_date: '2020-12-05', voucher_type: 'Payment', voucher_number: '1', s: '500.00' }], // getStoredVoucherEntriesByGuid
    ]);
    const liveXml = voucherCollectionXml(
      [{ guid: 'g-1', date: '20201205', number: '1', amount: '500.00' }], 'Bank',
    );
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Bank', tallyLiveAmount: '600.00' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.reportType, 'BALANCE_SHEET');
      assert.equal(body.chartExtractionId, 63);
      assert.equal(body.openingBalanceUsed, '100.00');
      assert.equal(body.liveVoucherSum, '500.00');
      assert.equal(body.consistency, 'MATCH');
      assert.equal(body.added.length, 0);
      assert.equal(body.removed.length, 0);
      assert.equal(body.unchangedCount, 1);
      // The covering-extraction and stored-entry lookups use the CHART's own window, not the snapshot's.
      assert.deepEqual(queries[3].values, ['Venkateshwara Traders', '2020-12-01', '2020-12-31']);
      assert.deepEqual(queries[4].values, [12, '2020-12-01', '2020-12-31', 'Bank']);
    });
  });
});

// A Validation detail line can name a GROUP, not a ledger (e.g. Tally's built-in "Cash-in-Hand",
// which usually contains just one ledger, "Cash") — resolved transparently when unambiguous.
test('POST voucher-diff: a single-ledger group (e.g. "Cash-in-Hand") resolves transparently to its one ledger', async () => {
  await withFlagOn(async () => {
    const { pool, queries } = sequencedPool([
      [BS_SNAPSHOT_ROW],                                                                        // getSnapshotById
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }], // chart lookup
      [],                                                                                        // chart_ledgers by name "Cash-in-Hand" — not a ledger
      [{ guid: 'grp-cash-in-hand' }],                                                            // chart_groups by name "Cash-in-Hand"
      [{ id: 433, name: 'Cash', parent_group: 'Cash-in-Hand', opening: '0.00', closing: '-128788.00', fy_opening: null, fy_closing: null }], // chart_ledgers, children of the group
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],                                        // findCoveringVoucherExtraction
      [{ guid: 'g-1', voucher_date: '2020-12-05', voucher_type: 'Payment', voucher_number: '1', s: '-128788.00' }], // getStoredVoucherEntriesByGuid, keyed by "Cash"
    ]);
    const liveXml = voucherCollectionXml(
      [{ guid: 'g-1', date: '20201205', number: '1', amount: '-178788.00' }], 'Cash',
    );
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Cash-in-Hand', tallyLiveAmount: '-178788.00' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ledgerName, 'Cash');
      assert.equal(body.resolvedFromGroup, 'Cash-in-Hand');
      assert.equal(body.consistency, 'MATCH');
      assert.equal(body.changed.length, 1);
      assert.equal(body.changed[0].liveAmount, '-178788.00');
      // The group lookup, its child-ledger lookup, and the voucher lookups are all scoped to "Cash", not "Cash-in-Hand".
      assert.deepEqual(queries[3].values, [63, 'Cash-in-Hand']);
      assert.deepEqual(queries[6].values, [12, '2020-12-01', '2020-12-31', 'Cash']);
    });
  });
});

test('POST voucher-diff: a Balance Sheet ledger with a genuine gap → DISCREPANCY, not silently matched', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [BS_SNAPSHOT_ROW],
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }],
      [{ id: 5, parent_group: 'Bank Accounts', opening: '100.00', closing: '600.00', fy_opening: null, fy_closing: null }],
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
      [{ guid: 'g-1', voucher_date: '2020-12-05', voucher_type: 'Payment', voucher_number: '1', s: '500.00' }],
    ]);
    const liveXml = voucherCollectionXml(
      [{ guid: 'g-1', date: '20201205', number: '1', amount: '500.00' }], 'Bank',
    );
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      // A voucher was posted live that the snapshot doesn't know about yet (closing should be 650, not 600).
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Bank', tallyLiveAmount: '650.00' });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.consistency, 'DISCREPANCY');
    });
  });
});

test('POST voucher-diff: "Profit & Loss A/c" with a gap is RESERVED, not DISCREPANCY', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [BS_SNAPSHOT_ROW],
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }],
      [{ id: 9, parent_group: null, opening: '0.00', closing: '-543448.00', fy_opening: null, fy_closing: null }],
      [{ id: 12, period_check: 'ALL_WITHIN_REQUESTED' }],
      [], // no stored vouchers posted directly to this reserved ledger
    ]);
    const liveXml = voucherCollectionXml([], 'Profit & Loss A/c');
    await withServer({ pool, tallyFetchFn: tallyFetchFn({ voucherXml: liveXml }) }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Profit & Loss A/c', tallyLiveAmount: '-543448.00' });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.consistency, 'RESERVED');
    });
  });
});

test('POST voucher-diff: a Balance Sheet snapshot with no Chart of Accounts extraction as of its date → 409', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([[BS_SNAPSHOT_ROW], []]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Bank' });
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /No Chart of Accounts extraction as of/);
    });
  });
});

test('POST voucher-diff: a Balance Sheet ledger name absent from the resolved chart → 409, never guessed', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [BS_SNAPSHOT_ROW],
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }],
      [], // no chart_ledgers row named "No Such Ledger"
    ]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'No Such Ledger' });
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /was not found in the Chart of Accounts/);
    });
  });
});

test('POST voucher-diff: a Balance Sheet ledger name that is ambiguous in the chart → 409, never merged', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [BS_SNAPSHOT_ROW],
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }],
      [ // two distinct ledgers named "Loan"
        { id: 5, parent_group: 'Loans (Liability)', opening: '100.00', closing: '100.00', fy_opening: null, fy_closing: null },
        { id: 6, parent_group: 'Secured Loans', opening: '200.00', closing: '200.00', fy_opening: null, fy_closing: null },
      ],
    ]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Loan' });
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /names more than one ledger/);
    });
  });
});

test('POST voucher-diff: a group containing more than one ledger (e.g. "Bank Accounts") → 409, never guessed', async () => {
  await withFlagOn(async () => {
    const { pool } = sequencedPool([
      [BS_SNAPSHOT_ROW],
      [{ id: 63, balance_from_date: '2020-12-01', balance_to_date: '2020-12-31', status: 'OK', fy_anchor_date: null }],
      [],                           // chart_ledgers by name "Bank Accounts" — not a ledger
      [{ guid: 'grp-banks' }],      // chart_groups by name "Bank Accounts"
      [                             // chart_ledgers, children of the group — more than one
        { id: 10, name: 'HDFC Bank', parent_group: 'Bank Accounts', opening: '100.00', closing: '100.00', fy_opening: null, fy_closing: null },
        { id: 11, name: 'ICICI Bank', parent_group: 'Bank Accounts', opening: '200.00', closing: '200.00', fy_opening: null, fy_closing: null },
      ],
    ]);
    await withServer({ pool, tallyFetchFn: tallyFetchFn() }, async (baseUrl) => {
      const res = await postVoucherDiff(baseUrl, 57, { ledgerName: 'Bank Accounts' });
      assert.equal(res.status, 409);
      assert.match((await res.json()).error.message, /group containing 2 ledgers \(HDFC Bank, ICICI Bank\)/);
    });
  });
});

// ── Duplicate-submission protection ───────────────────────────────────────────

test('POST voucher-diff: a second concurrent request for the same snapshot+ledger is rejected', async () => {
  await withFlagOn(async () => {
    let resolveFirst: (() => void) | undefined;
    let idx = 0;
    const responses: Record<string, unknown>[][] = [[SNAPSHOT_ROW], []];
    const pool = {
      query: async (text: string, values?: unknown[]) => {
        if (idx === 0) await new Promise<void>((resolve) => { resolveFirst = resolve; });
        const rows = responses[idx++] ?? [];
        return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
      },
    } as unknown as Pool;

    await withServer({ pool, tallyFetchFn: tallyFetchFn() }, async (baseUrl) => {
      const firstReq = postVoucherDiff(baseUrl, 57);
      await new Promise((r) => setTimeout(r, 50));

      const secondRes = await postVoucherDiff(baseUrl, 57);
      assert.equal(secondRes.status, 409);

      resolveFirst?.();
      const firstRes = await firstReq;
      assert.equal(firstRes.status, 409); // no covering voucher extraction, but the lock itself freed correctly
    });
  });
});
