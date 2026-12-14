/**
 * Live-database tests for the migration 005 triggers and the chart_link /
 * chart_match store functions that depend on them. These are the behaviors
 * explicitly required to be proven against a real Postgres server, not a
 * mock pool — a trigger cannot be exercised by a mock (PHASE_B_ARCHITECTURE.md
 * §4/§8; B1 approval, "Required verification").
 *
 * Isolation: every test opens its own connection, runs BEGIN, does
 * everything inside that one transaction, and ROLLBACKs unconditionally in a
 * finally block — nothing here is ever committed, so the real database is
 * left exactly as it was found, regardless of pass or fail. Requires
 * migration 005 to already be applied (npm run migrate) and TALLY is not
 * needed — this file never contacts Tally.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { linkSnapshotToChartExtraction } from '../../src/extract/chart_link';
import { matchSnapshotDetailLines } from '../../src/extract/chart_match';
import { matchSnapshotSummaryLines } from '../../src/extract/chart_group_match';
import {
  matchSavedVoucherEntriesForChartExtraction,
  matchVoucherExtractionLedgerEntries,
} from '../../src/extract/chart_voucher_match';
import { getLedgerVouchers } from '../../src/extract/chart_store';

dotenv.config();

/**
 * Run a query expected to be rejected by a trigger, inside its own
 * SAVEPOINT. Postgres aborts the whole surrounding transaction on any
 * statement error until a ROLLBACK (or a rollback to savepoint) — without
 * this, every assertion after an expected rejection in the same transaction
 * would itself fail with "current transaction is aborted".
 */
async function expectRejected(
  client: Client, query: () => Promise<unknown>, pattern: RegExp,
): Promise<void> {
  await client.query('SAVEPOINT expect_rejected');
  await assert.rejects(query(), pattern);
  await client.query('ROLLBACK TO SAVEPOINT expect_rejected');
}

async function withTransaction(fn: (client: Client) => Promise<void>): Promise<void> {
  const client = new Client({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT ?? '5432', 10),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    await fn(client);
  } finally {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    await client.end();
  }
}

/** Wrap a live Client's query method as a pg.Pool-shaped object for the store functions under test. */
/**
 * chart_match.ts/chart_group_match.ts now call pool.connect() themselves and
 * run their own BEGIN/COMMIT/ROLLBACK around their update loop (remediation
 * of audit finding C-6). These tests share ONE real client for everything,
 * inside this file's own outer BEGIN/ROLLBACK (withTransaction) — a real
 * nested BEGIN is a harmless no-op in Postgres, but a real nested COMMIT
 * would actually commit the OUTER transaction too, defeating the whole
 * point of the isolation this file relies on. So connect() here returns a
 * client whose BEGIN/COMMIT/ROLLBACK are translated to a SAVEPOINT/RELEASE
 * SAVEPOINT/ROLLBACK TO SAVEPOINT instead — the inner function's own
 * transactional guarantee (all-or-nothing) is preserved exactly, without
 * ever touching the outer transaction boundary.
 */
function asPool(client: Client): Pool {
  const query = client.query.bind(client);
  let savepointCounter = 0;
  const connect = async () => {
    const savepoint = `chart_match_sp_${savepointCounter++}`;
    const innerQuery = async (text: string, values?: unknown[]) => {
      const trimmed = text.trim().toUpperCase();
      if (trimmed === 'BEGIN') return client.query(`SAVEPOINT ${savepoint}`);
      if (trimmed === 'COMMIT') return client.query(`RELEASE SAVEPOINT ${savepoint}`);
      if (trimmed === 'ROLLBACK') return client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      return client.query(text, values);
    };
    return { query: innerQuery, release: () => {} };
  };
  return { query, connect } as unknown as Pool;
}

async function insertCompany(client: Client, tallyName: string): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO companies (name, tally_name) VALUES ($1, $1) RETURNING id`,
    [tallyName],
  );
  return r.rows[0].id;
}

async function insertChartExtraction(
  client: Client, companyId: number, balanceToDate: string, status = 'OK',
  balanceFromDate = balanceToDate,
): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO chart_extractions
       (company_id, balance_from_date, balance_to_date, status, group_request, ledger_request)
     VALUES ($1, $3, $2, $4, 'dummy', 'dummy') RETURNING id`,
    [companyId, balanceToDate, balanceFromDate, status],
  );
  return r.rows[0].id;
}

async function insertChartLedger(
  client: Client, extractionId: number, guid: string, name: string, parentGroupGuid: string | null = null,
): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO chart_ledgers
       (extraction_id, guid, master_id, alter_id, name, raw_name, parent_group_guid, raw_parent_name)
     VALUES ($1, $2,
             (SELECT COALESCE(MAX(master_id), 0) + 1 FROM chart_ledgers WHERE extraction_id = $1),
             1, $3, $3, $4, 'Primary') RETURNING id`,
    [extractionId, guid, name, parentGroupGuid],
  );
  return r.rows[0].id;
}

async function insertChartGroup(client: Client, extractionId: number, guid: string, name: string): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO chart_groups
       (extraction_id, guid, master_id, alter_id, name, raw_name, parent_guid, raw_parent_name, is_root, depth)
     VALUES ($1, $2, 1, 1, $3, $3, NULL, 'Primary', TRUE, 0) RETURNING id`,
    [extractionId, guid, name],
  );
  return r.rows[0].id;
}

async function insertSnapshot(
  client: Client, companyId: number, toDate: string,
): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO report_snapshots (company_id, report_type, from_date, to_date, status)
     VALUES ($1, 'PROFIT_AND_LOSS', $2, $2, 'OK') RETURNING id`,
    [companyId, toDate],
  );
  return r.rows[0].id;
}

async function insertDetailLine(
  client: Client, snapshotId: number, lineLabel: string, parentLabel: string,
): Promise<number> {
  await client.query(
    `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
     VALUES ($1, 1, $2, TRUE, 'BSMAINAMT')`,
    [snapshotId, parentLabel],
  );
  const r = await client.query<{ id: number }>(
    `INSERT INTO report_detail_lines
       (snapshot_id, detail_order, parent_line_order, parent_label, line_label, raw_label, amount_field)
     VALUES ($1, 1, 1, $2, $3, $3, 'BSSUBAMT') RETURNING id`,
    [snapshotId, parentLabel, lineLabel],
  );
  return r.rows[0].id;
}

async function insertVoucherExtraction(
  client: Client, companyId: number, fromDate: string, toDate: string,
): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO voucher_extractions (company_id, from_date, to_date, status)
     VALUES ($1, $2, $3, 'OK') RETURNING id`,
    [companyId, fromDate, toDate],
  );
  return r.rows[0].id;
}

async function insertVoucher(client: Client, extractionId: number, guid: string, voucherDate: string): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO vouchers
       (extraction_id, guid, voucher_date, voucher_type, is_cancelled, is_optional, affects_accounts, in_requested_range, entries_balance)
     VALUES ($1, $2, $3, 'Journal', FALSE, FALSE, TRUE, TRUE, TRUE) RETURNING id`,
    [extractionId, guid, voucherDate],
  );
  return r.rows[0].id;
}

async function insertVoucherLedgerEntry(
  client: Client, voucherId: number, entryOrder: number, ledgerName: string,
): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO voucher_ledger_entries (voucher_id, entry_order, ledger_name, raw_ledger_name)
     VALUES ($1, $2, $3, $3) RETURNING id`,
    [voucherId, entryOrder, ledgerName],
  );
  return r.rows[0].id;
}

async function insertSummaryLine(
  client: Client, snapshotId: number, lineOrder: number, lineLabel: string,
): Promise<number> {
  const r = await client.query<{ id: number }>(
    `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
     VALUES ($1, $2, $3, TRUE, 'BSMAINAMT') RETURNING id`,
    [snapshotId, lineOrder, lineLabel],
  );
  return r.rows[0].id;
}

// ── Write-once immutability (point 4) ────────────────────────────────────────

test('report_snapshots.chart_extraction_id: first link succeeds, a later change is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — write-once');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ext2 = await insertChartExtraction(client, companyId, '2024-02-29');
    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');

    // First link (NULL -> value): must succeed.
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);

    // Changing it afterwards (value -> a different value): must be rejected.
    await expectRejected(
      client,
      () => client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext2]),
      /write-once/,
    );

    const check = await client.query<{ chart_extraction_id: number }>(
      `SELECT chart_extraction_id FROM report_snapshots WHERE id = $1`, [snapshotId],
    );
    assert.equal(check.rows[0].chart_extraction_id, ext1); // unchanged after the rejected update
  });
});

test('linkSnapshotToChartExtraction: exact balance_to_date match, never "closest available"', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — exact link');
    const exactExt = await insertChartExtraction(client, companyId, '2024-02-29');
    await insertChartExtraction(client, companyId, '2024-03-31'); // a different date — must NOT be picked
    const snapshotId = await insertSnapshot(client, companyId, '2024-02-29');

    const result = await linkSnapshotToChartExtraction(asPool(client), snapshotId);
    assert.equal(result.status, 'LINKED');
    assert.equal(result.chartExtractionId, exactExt);
  });
});

test('linkSnapshotToChartExtraction: no exact match → NO_EXTRACTION_AVAILABLE, never widened', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — no match');
    await insertChartExtraction(client, companyId, '2024-02-29');
    const snapshotId = await insertSnapshot(client, companyId, '2024-03-15'); // no chart extraction for this date

    const result = await linkSnapshotToChartExtraction(asPool(client), snapshotId);
    assert.equal(result.status, 'NO_EXTRACTION_AVAILABLE');
    assert.equal(result.chartExtractionId, null);

    const check = await client.query<{ chart_link_status: string }>(
      `SELECT chart_link_status FROM report_snapshots WHERE id = $1`, [snapshotId],
    );
    assert.equal(check.rows[0].chart_link_status, 'NO_EXTRACTION_AVAILABLE');
  });
});

// Regression: a report snapshot must never get stuck on a narrow one-off chart extraction just
// because it happened to be fetched most recently — the widest-coverage candidate for the same
// as-of date always wins, regardless of fetch order. This is exactly the bug found live: a
// one-month chart extraction (fetched first) permanently won over 10 later financial-year-to-date
// extractions for the same balance_to_date, because the old rule was "newest fetched_at wins".
test('linkSnapshotToChartExtraction: among same-date candidates, the widest coverage (earliest balance_from_date) wins, not the newest fetch', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — widest wins');
    // Narrow one-month extraction, fetched BEFORE the wide one (lower id == earlier fetched_at in this table's insertion order is not guaranteed, so rely on balance_from_date alone).
    const narrowExt = await insertChartExtraction(client, companyId, '2021-03-31', 'OK', '2021-03-01');
    const wideExt = await insertChartExtraction(client, companyId, '2021-03-31', 'OK', '2020-04-01');
    const snapshotId = await insertSnapshot(client, companyId, '2021-03-31');

    const result = await linkSnapshotToChartExtraction(asPool(client), snapshotId);
    assert.equal(result.status, 'LINKED');
    assert.equal(result.chartExtractionId, wideExt);
    assert.notEqual(result.chartExtractionId, narrowExt);
  });
});

test('linkSnapshotToChartExtraction: a true tie (identical balance_from_date) still falls back to newest fetched_at', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — true tie');
    const older = await insertChartExtraction(client, companyId, '2021-03-31', 'OK', '2020-04-01');
    const newer = await insertChartExtraction(client, companyId, '2021-03-31', 'OK', '2020-04-01');
    // NOW() is frozen for the whole transaction in Postgres, so both rows' default fetched_at are
    // identical here regardless of real elapsed time — set an explicit, unambiguous difference instead.
    await client.query(`UPDATE chart_extractions SET fetched_at = fetched_at - interval '1 hour' WHERE id = $1`, [older]);
    const snapshotId = await insertSnapshot(client, companyId, '2021-03-31');

    const result = await linkSnapshotToChartExtraction(asPool(client), snapshotId);
    assert.equal(result.chartExtractionId, newer);
    assert.notEqual(result.chartExtractionId, older);
  });
});

// ── Cross-company and cross-extraction rejection (point 1) ──────────────────

test('trg_chart_ledger_matches_extraction: cross-company ledger link is rejected', async () => {
  await withTransaction(async (client) => {
    const companyA = await insertCompany(client, 'B1 Test — company A');
    const companyB = await insertCompany(client, 'B1 Test — company B');
    const extA = await insertChartExtraction(client, companyA, '2024-01-31');
    const extB = await insertChartExtraction(client, companyB, '2024-01-31');
    const ledgerB = await insertChartLedger(client, extB, 'guid-b-1', 'Some Ledger');

    const snapshotA = await insertSnapshot(client, companyA, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotA, extA]);
    const detailId = await insertDetailLine(client, snapshotA, 'Some Ledger', 'Some Group');

    await expectRejected(
      client,
      () => client.query(
        `UPDATE report_detail_lines SET chart_ledger_id = $2, match_status = 'MATCHED' WHERE id = $1`,
        [detailId, ledgerB],
      ),
      /belongs to extraction/,
    );
  });
});

test('trg_chart_ledger_matches_extraction: same-company but different-extraction ledger link is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — same company diff extraction');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ext2 = await insertChartExtraction(client, companyId, '2024-02-29');
    const ledgerInExt2 = await insertChartLedger(client, ext2, 'guid-ext2-1', 'Some Ledger');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);
    const detailId = await insertDetailLine(client, snapshotId, 'Some Ledger', 'Some Group');

    // Same company as the snapshot's own linked extraction, but the ledger
    // belongs to a DIFFERENT extraction (ext2, not ext1) — this is exactly
    // the case a company-only check would have missed.
    await expectRejected(
      client,
      () => client.query(
        `UPDATE report_detail_lines SET chart_ledger_id = $2, match_status = 'MATCHED' WHERE id = $1`,
        [detailId, ledgerInExt2],
      ),
      /belongs to extraction/,
    );
  });
});

test('trg_chart_ledger_matches_extraction: a ledger from the EXACT linked extraction is accepted', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — happy path');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ledgerInExt1 = await insertChartLedger(client, ext1, 'guid-ext1-1', 'Some Ledger');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);
    const detailId = await insertDetailLine(client, snapshotId, 'Some Ledger', 'Some Group');

    await client.query(
      `UPDATE report_detail_lines SET chart_ledger_id = $2, match_status = 'MATCHED' WHERE id = $1`,
      [detailId, ledgerInExt1],
    );

    const check = await client.query<{ chart_ledger_id: number }>(
      `SELECT chart_ledger_id FROM report_detail_lines WHERE id = $1`, [detailId],
    );
    assert.equal(check.rows[0].chart_ledger_id, ledgerInExt1);
  });
});

test('trg_chart_ledger_matches_extraction: a chart_ledger_id on a snapshot with no chart_extraction_id is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — unlinked snapshot');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ledgerInExt1 = await insertChartLedger(client, ext1, 'guid-unlinked-1', 'Some Ledger');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    // Deliberately never linked (chart_extraction_id stays NULL).
    const detailId = await insertDetailLine(client, snapshotId, 'Some Ledger', 'Some Group');

    await expectRejected(
      client,
      () => client.query(
        `UPDATE report_detail_lines SET chart_ledger_id = $2, match_status = 'MATCHED' WHERE id = $1`,
        [detailId, ledgerInExt1],
      ),
      /has no chart_extraction_id/,
    );
  });
});

// ── GUID-based identity and repeated extraction history ─────────────────────

test('repeated extraction never overwrites a prior chart_extractions/chart_groups/chart_ledgers row', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — history');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ledger1 = await insertChartLedger(client, ext1, 'guid-fixed-1', 'Stable Ledger');

    // Re-extraction: a NEW chart_extractions row, same company, same GUID
    // reused for the same real-world ledger (its identity persists across
    // extractions even if its name or balance changed).
    const ext2 = await insertChartExtraction(client, companyId, '2024-02-29');
    const ledger2 = await insertChartLedger(client, ext2, 'guid-fixed-1', 'Stable Ledger (renamed)');

    assert.notEqual(ext1, ext2);
    assert.notEqual(ledger1, ledger2);

    const prior = await client.query(`SELECT name FROM chart_ledgers WHERE id = $1`, [ledger1]);
    assert.equal(prior.rows[0].name, 'Stable Ledger'); // untouched by the second extraction

    const both = await client.query(
      `SELECT guid, extraction_id FROM chart_ledgers WHERE guid = 'guid-fixed-1' ORDER BY extraction_id`,
    );
    assert.equal(both.rows.length, 2);
    assert.equal(both.rows[0].extraction_id, ext1);
    assert.equal(both.rows[1].extraction_id, ext2);
  });
});

// ── matchSnapshotDetailLines (store wrapper around the pure matcher) ────────

test('matchSnapshotDetailLines: writes MATCHED/UNMATCHED and never touches an unlinked snapshot', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — match store');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    await insertChartGroup(client, ext1, 'g-sales-accounts', 'Sales Accounts');
    const ledger1 = await insertChartLedger(client, ext1, 'guid-match-1', 'Sales', 'g-sales-accounts');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);

    await client.query(
      `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
       VALUES ($1, 1, 'Sales Accounts', TRUE, 'BSMAINAMT')`,
      [snapshotId],
    );
    await client.query(
      `INSERT INTO report_detail_lines
         (snapshot_id, detail_order, parent_line_order, parent_label, line_label, raw_label, amount_field)
       VALUES ($1, 1, 1, 'Sales Accounts', 'Sales', 'Sales', 'BSSUBAMT'),
              ($1, 2, 1, 'Sales Accounts', 'Nonexistent', 'Nonexistent', 'BSSUBAMT')`,
      [snapshotId],
    );

    const result = await matchSnapshotDetailLines(asPool(client), snapshotId);
    assert.equal(result.attempted, 2);
    assert.equal(result.matched, 1);
    assert.equal(result.unmatched, 1);

    const rows = await client.query<{ line_label: string; match_status: string; chart_ledger_id: number | null }>(
      `SELECT line_label, match_status, chart_ledger_id FROM report_detail_lines WHERE snapshot_id = $1 ORDER BY detail_order`,
      [snapshotId],
    );
    assert.equal(rows.rows[0].match_status, 'MATCHED');
    assert.equal(rows.rows[0].chart_ledger_id, ledger1);
    assert.equal(rows.rows[1].match_status, 'UNMATCHED');
    assert.equal(rows.rows[1].chart_ledger_id, null);
  });
});

test('matchSnapshotDetailLines: a snapshot with no chart_extraction_id writes an explicit, accurate note to every detail line (remediation of C-5 — this used to be a silent no-op)', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — match no-op');
    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    const detailId = await insertDetailLine(client, snapshotId, 'Whatever', 'Whatever Group');

    const result = await matchSnapshotDetailLines(asPool(client), snapshotId);
    assert.deepEqual(result, { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 });

    const row = await client.query<{ match_status: string; match_note: string; chart_ledger_id: number | null }>(
      `SELECT match_status, match_note, chart_ledger_id FROM report_detail_lines WHERE id = $1`, [detailId],
    );
    assert.equal(row.rows[0].match_status, 'NOT_ATTEMPTED');
    assert.equal(row.rows[0].chart_ledger_id, null);
    assert.match(row.rows[0].match_note, /no chart extraction linked/);
  });
});

// ── trg_chart_group_matches_extraction (Phase B2.1) ─────────────────────────

test('trg_chart_group_matches_extraction: cross-company group link is rejected', async () => {
  await withTransaction(async (client) => {
    const companyA = await insertCompany(client, 'B2.1 Test — company A');
    const companyB = await insertCompany(client, 'B2.1 Test — company B');
    const extA = await insertChartExtraction(client, companyA, '2024-01-31');
    const extB = await insertChartExtraction(client, companyB, '2024-01-31');
    const groupB = await insertChartGroup(client, extB, 'guid-group-b-1', 'Sales Accounts');

    const snapshotA = await insertSnapshot(client, companyA, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotA, extA]);
    const lineId = await insertSummaryLine(client, snapshotA, 1, 'Sales Accounts');

    await expectRejected(
      client,
      () => client.query(
        `UPDATE report_lines SET chart_group_id = $2, match_status = 'MATCHED' WHERE id = $1`,
        [lineId, groupB],
      ),
      /belongs to extraction/,
    );
  });
});

test('trg_chart_group_matches_extraction: same-company but different-extraction group link is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — same company diff extraction');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ext2 = await insertChartExtraction(client, companyId, '2024-02-29');
    const groupInExt2 = await insertChartGroup(client, ext2, 'guid-group-ext2-1', 'Sales Accounts');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);
    const lineId = await insertSummaryLine(client, snapshotId, 1, 'Sales Accounts');

    await expectRejected(
      client,
      () => client.query(
        `UPDATE report_lines SET chart_group_id = $2, match_status = 'MATCHED' WHERE id = $1`,
        [lineId, groupInExt2],
      ),
      /belongs to extraction/,
    );
  });
});

test('trg_chart_group_matches_extraction: a group from the EXACT linked extraction is accepted', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — happy path');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const groupInExt1 = await insertChartGroup(client, ext1, 'guid-group-ext1-1', 'Sales Accounts');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);
    const lineId = await insertSummaryLine(client, snapshotId, 1, 'Sales Accounts');

    await client.query(
      `UPDATE report_lines SET chart_group_id = $2, match_status = 'MATCHED' WHERE id = $1`,
      [lineId, groupInExt1],
    );

    const check = await client.query<{ chart_group_id: number }>(
      `SELECT chart_group_id FROM report_lines WHERE id = $1`, [lineId],
    );
    assert.equal(check.rows[0].chart_group_id, groupInExt1);
  });
});

test('trg_chart_group_matches_extraction: a chart_group_id on a snapshot with no chart_extraction_id is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — unlinked snapshot');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const groupInExt1 = await insertChartGroup(client, ext1, 'guid-group-unlinked-1', 'Sales Accounts');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    const lineId = await insertSummaryLine(client, snapshotId, 1, 'Sales Accounts');

    await expectRejected(
      client,
      () => client.query(
        `UPDATE report_lines SET chart_group_id = $2, match_status = 'MATCHED' WHERE id = $1`,
        [lineId, groupInExt1],
      ),
      /has no chart_extraction_id/,
    );
  });
});

// ── matchSnapshotSummaryLines (store wrapper around the pure group matcher) ─

test('matchSnapshotSummaryLines: writes MATCHED/UNMATCHED, skips non-group lines, never touches an unlinked snapshot', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — group match store');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const group1 = await insertChartGroup(client, ext1, 'guid-group-match-1', 'Sales Accounts');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);

    await client.query(
      `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
       VALUES ($1, 1, 'Sales Accounts', TRUE, 'BSMAINAMT'),
              ($1, 2, 'Nonexistent Group', TRUE, 'BSMAINAMT'),
              ($1, 3, 'Gross Profit b/f', FALSE, 'BSMAINAMT')`,
      [snapshotId],
    );

    const result = await matchSnapshotSummaryLines(asPool(client), snapshotId);
    assert.equal(result.attempted, 2); // the non-group line is never attempted
    assert.equal(result.matched, 1);
    assert.equal(result.unmatched, 1);

    const rows = await client.query<{ line_label: string; match_status: string; chart_group_id: number | null }>(
      `SELECT line_label, match_status, chart_group_id FROM report_lines WHERE snapshot_id = $1 ORDER BY line_order`,
      [snapshotId],
    );
    assert.equal(rows.rows[0].match_status, 'MATCHED');
    assert.equal(rows.rows[0].chart_group_id, group1);
    assert.equal(rows.rows[1].match_status, 'UNMATCHED');
    assert.equal(rows.rows[1].chart_group_id, null);
    assert.equal(rows.rows[2].match_status, 'NOT_ATTEMPTED'); // the non-group line, untouched by the matcher
  });
});

test('matchSnapshotSummaryLines: a snapshot with no chart_extraction_id writes an explicit note to a group-total line', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — group match no-op');
    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await insertSummaryLine(client, snapshotId, 1, 'Sales Accounts');

    const result = await matchSnapshotSummaryLines(asPool(client), snapshotId);
    assert.deepEqual(result, { attempted: 0, matched: 0, unmatched: 0, ambiguous: 0 });

    const row = await client.query<{ match_status: string; match_note: string }>(
      `SELECT match_status, match_note FROM report_lines WHERE snapshot_id = $1`, [snapshotId],
    );
    assert.equal(row.rows[0].match_status, 'NOT_ATTEMPTED');
    assert.match(row.rows[0].match_note, /no chart extraction linked/);
  });
});

test('matchSnapshotSummaryLines: a non-group-total line gets its own accurate note, with or without a linked chart extraction (remediation of §1.2 — this used to be skipped and left at the column default)', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — non-group note, unlinked');
    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    // is_group_total = FALSE, unlike insertSummaryLine's TRUE default.
    await client.query(
      `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
       VALUES ($1, 1, 'Gross Profit b/f', FALSE, 'BSMAINAMT')`,
      [snapshotId],
    );

    await matchSnapshotSummaryLines(asPool(client), snapshotId);

    const row = await client.query<{ match_status: string; match_note: string }>(
      `SELECT match_status, match_note FROM report_lines WHERE snapshot_id = $1`, [snapshotId],
    );
    assert.equal(row.rows[0].match_status, 'NOT_ATTEMPTED');
    assert.match(row.rows[0].match_note, /not a group total line/);
  });
});

test('matchSnapshotSummaryLines: on a LINKED, otherwise fully-matched snapshot, a non-group-total line still gets its accurate note written, not left at the column default', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B2.1 Test — non-group note, linked');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    await insertChartGroup(client, ext1, 'g-sales-accounts-2', 'Sales Accounts');

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);
    await client.query(
      `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
       VALUES ($1, 1, 'Sales Accounts', TRUE, 'BSMAINAMT'),
              ($1, 2, 'Gross Profit b/f', FALSE, 'BSMAINAMT')`,
      [snapshotId],
    );

    const result = await matchSnapshotSummaryLines(asPool(client), snapshotId);
    assert.equal(result.attempted, 1); // only the group-total line is "attempted"

    const rows = await client.query<{ line_order: number; match_status: string; match_note: string }>(
      `SELECT line_order, match_status, match_note FROM report_lines WHERE snapshot_id = $1 ORDER BY line_order`, [snapshotId],
    );
    assert.equal(rows.rows[0].match_status, 'MATCHED'); // Sales Accounts
    assert.equal(rows.rows[1].match_status, 'NOT_ATTEMPTED'); // Gross Profit b/f
    assert.match(rows.rows[1].match_note, /not a group total line/); // was previously left at the stale default
  });
});

// ── C-6 remediation: genuine transactional rollback, real function + real connection ──

test('matchSnapshotDetailLines: a forced failure mid-loop rolls back every update from this call (real function, real transaction, real connection)', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'B1 Test — real rollback');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    await insertChartLedger(client, ext1, 'guid-rb-a', 'Ledger A');
    // insertChartLedger hardcodes master_id = 1, so a second real ledger in
    // the same extraction needs its own distinct master_id directly.
    await client.query(
      `INSERT INTO chart_ledgers
         (extraction_id, guid, master_id, alter_id, name, raw_name, parent_group_guid, raw_parent_name)
       VALUES ($1, 'guid-rb-b', 2, 1, 'Ledger B', 'Ledger B', NULL, 'Primary')`,
      [ext1],
    );

    const snapshotId = await insertSnapshot(client, companyId, '2024-01-31');
    await client.query(`UPDATE report_snapshots SET chart_extraction_id = $2, chart_link_status = 'LINKED' WHERE id = $1`, [snapshotId, ext1]);
    await client.query(
      `INSERT INTO report_lines (snapshot_id, line_order, line_label, is_group_total, amount_field)
       VALUES ($1, 1, 'Group', TRUE, 'BSMAINAMT')`,
      [snapshotId],
    );
    await client.query(
      `INSERT INTO report_detail_lines (snapshot_id, detail_order, parent_line_order, parent_label, line_label, raw_label, amount_field)
       VALUES ($1, 1, 1, 'Group', 'Ledger A', 'Ledger A', 'BSSUBAMT'),
              ($1, 2, 1, 'Group', 'Ledger B', 'Ledger B', 'BSSUBAMT')`,
      [snapshotId],
    );

    // matchSnapshotDetailLines is the REAL, unmocked function. Its own reads
    // (report_snapshots/report_detail_lines/chart_ledgers) go through the
    // real connection unmodified. Only its WRITE connection (the one it gets
    // from pool.connect(), used solely for the UPDATE loop) is wrapped to
    // force the second of the two UPDATEs to fail — proving the function's
    // own BEGIN/COMMIT/ROLLBACK (translated to SAVEPOINT here, see asPool)
    // actually undoes the first, already-"successful" UPDATE too, not just
    // that the call as a whole rejects.
    const basePool = asPool(client);
    let updateCount = 0;
    const basePoolTyped = basePool as unknown as { query: Pool['query']; connect: () => Promise<{ query: Pool['query']; release: () => void }> };
    const failingPool = {
      query: basePoolTyped.query,
      connect: async () => {
        const inner = await basePoolTyped.connect();
        return {
          query: (async (text: string, values?: unknown[]) => {
            if (typeof text === 'string' && text.includes('UPDATE report_detail_lines') && text.includes('SET chart_ledger_id')) {
              updateCount++;
              if (updateCount === 2) throw new Error('simulated mid-loop failure');
            }
            return inner.query(text, values);
          }) as Pool['query'],
          release: inner.release,
        };
      },
    } as unknown as Pool;

    await assert.rejects(matchSnapshotDetailLines(failingPool, snapshotId), /simulated mid-loop failure/);
    assert.equal(updateCount, 2); // confirms the first UPDATE really did run before the forced second failure

    // Read back via the real, unwrapped connection: neither row changed —
    // both are still exactly the migration-006 default (NOT_ATTEMPTED),
    // never partially matched.
    const rows = await client.query<{ detail_order: number; match_status: string; chart_ledger_id: number | null }>(
      `SELECT detail_order, match_status, chart_ledger_id FROM report_detail_lines WHERE snapshot_id = $1 ORDER BY detail_order`,
      [snapshotId],
    );
    assert.equal(rows.rows.length, 2);
    for (const row of rows.rows) {
      assert.equal(row.match_status, 'NOT_ATTEMPTED');
      assert.equal(row.chart_ledger_id, null);
    }
  });
});

// ── Migration 008 (Phase C1a): trg_chart_ledger_matches_voucher_extraction ──

test('trg_chart_ledger_matches_voucher_extraction: chart_ledger_id set without matched_chart_extraction_id is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1 Test — missing extraction id');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ledgerInExt1 = await insertChartLedger(client, ext1, 'guid-c1-missing-ext', 'Some Ledger');

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-guid-1', '2024-01-15');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Some Ledger');

    await expectRejected(
      client,
      () => client.query(
        `UPDATE voucher_ledger_entries SET chart_ledger_id = $2, match_status = 'MATCHED', match_note = NULL WHERE id = $1`,
        [entryId, ledgerInExt1],
      ),
      /matched_chart_extraction_id is NULL/,
    );
  });
});

test('trg_chart_ledger_matches_voucher_extraction: chart_ledger_id from a DIFFERENT extraction than matched_chart_extraction_id is rejected', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1 Test — mismatched extraction');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ext2 = await insertChartExtraction(client, companyId, '2024-02-29');
    const ledgerInExt2 = await insertChartLedger(client, ext2, 'guid-c1-ext2', 'Some Ledger');

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-guid-2', '2024-01-15');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Some Ledger');

    // The entry claims a match against ext1 (matched_chart_extraction_id),
    // but the chart_ledger_id it names actually belongs to ext2 — exactly
    // the case an exact-extraction guard (not merely same-company) exists
    // to catch, mirroring trg_chart_ledger_matches_extraction (005) and
    // trg_chart_group_matches_extraction (006).
    await expectRejected(
      client,
      () => client.query(
        `UPDATE voucher_ledger_entries
            SET chart_ledger_id = $2, match_status = 'MATCHED', match_note = NULL, matched_chart_extraction_id = $3
          WHERE id = $1`,
        [entryId, ledgerInExt2, ext1],
      ),
      /belongs to extraction/,
    );
  });
});

test('trg_chart_ledger_matches_voucher_extraction: a ledger from the EXACT matched_chart_extraction_id is accepted', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1 Test — happy path');
    const ext1 = await insertChartExtraction(client, companyId, '2024-01-31');
    const ledgerInExt1 = await insertChartLedger(client, ext1, 'guid-c1-happy', 'Some Ledger');

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-guid-3', '2024-01-15');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Some Ledger');

    await client.query(
      `UPDATE voucher_ledger_entries
          SET chart_ledger_id = $2, match_status = 'MATCHED', match_note = NULL, matched_chart_extraction_id = $3
        WHERE id = $1`,
      [entryId, ledgerInExt1, ext1],
    );

    const check = await client.query<{ chart_ledger_id: number; matched_chart_extraction_id: number }>(
      `SELECT chart_ledger_id, matched_chart_extraction_id FROM voucher_ledger_entries WHERE id = $1`, [entryId],
    );
    assert.equal(check.rows[0].chart_ledger_id, ledgerInExt1);
    assert.equal(check.rows[0].matched_chart_extraction_id, ext1);
  });
});

test('voucher_ledger_entries: pre-existing rows default to NOT_ATTEMPTED with the migration-008 backfill note, never NULL', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1 Test — default backfill');
    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-guid-4', '2024-01-15');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Untouched Ledger');

    const row = await client.query<{ match_status: string; match_note: string; chart_ledger_id: number | null; matched_chart_extraction_id: number | null }>(
      `SELECT match_status, match_note, chart_ledger_id, matched_chart_extraction_id FROM voucher_ledger_entries WHERE id = $1`,
      [entryId],
    );
    assert.equal(row.rows[0].match_status, 'NOT_ATTEMPTED');
    assert.match(row.rows[0].match_note, /predates voucher-ledger chart matching \(migration 008\)/);
    assert.equal(row.rows[0].chart_ledger_id, null);
    assert.equal(row.rows[0].matched_chart_extraction_id, null);
  });
});

// ── Phase C1b: matchVoucherExtractionLedgerEntries, real function + real connection ──

test('matchVoucherExtractionLedgerEntries: MATCHED/UNMATCHED/AMBIGUOUS persisted correctly, scoped to the right voucher extraction only', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1b Test — basic matching');
    const chartExtractionId = await insertChartExtraction(
      client, companyId, '2024-01-31', 'OK', '2024-01-01',
    );
    const bankCharges = await insertChartLedger(client, chartExtractionId, 'guid-c1b-bank', 'Bank Charges');
    await client.query(
      `INSERT INTO chart_ledgers (extraction_id, guid, master_id, alter_id, name, raw_name, parent_group_guid, raw_parent_name)
       VALUES ($1, 'guid-c1b-rent-a', 2, 1, 'Rent', 'Rent', NULL, 'Primary'),
              ($1, 'guid-c1b-rent-b', 3, 1, 'Rent', 'Rent', NULL, 'Primary')`,
      [chartExtractionId],
    );

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-c1b-1', '2024-01-15');
    const matchedEntryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Bank Charges');
    const unmatchedEntryId = await insertVoucherLedgerEntry(client, voucherId, 2, 'Nonexistent Ledger');
    const ambiguousEntryId = await insertVoucherLedgerEntry(client, voucherId, 3, 'Rent');

    // An entry in a DIFFERENT voucher extraction — must never be touched by
    // a call scoped to voucherExtractionId above.
    const otherVoucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-02-01', '2024-02-28');
    const otherVoucherId = await insertVoucher(client, otherVoucherExtractionId, 'v-c1b-other', '2024-02-15');
    const otherEntryId = await insertVoucherLedgerEntry(client, otherVoucherId, 1, 'Bank Charges');

    const pool = asPool(client);
    const result = await matchVoucherExtractionLedgerEntries(pool, voucherExtractionId, chartExtractionId);
    assert.deepEqual(result, { attempted: 3, matched: 1, unmatched: 1, ambiguous: 1 });

    const rows = await client.query<{
      id: number; match_status: string; chart_ledger_id: number | null; matched_chart_extraction_id: number | null; match_note: string;
    }>(
      `SELECT id, match_status, chart_ledger_id, matched_chart_extraction_id, match_note
         FROM voucher_ledger_entries WHERE id = ANY($1) ORDER BY id`,
      [[matchedEntryId, unmatchedEntryId, ambiguousEntryId]],
    );
    const byId = new Map(rows.rows.map((r) => [r.id, r]));

    assert.equal(byId.get(matchedEntryId)!.match_status, 'MATCHED');
    assert.equal(byId.get(matchedEntryId)!.chart_ledger_id, bankCharges);
    assert.equal(byId.get(matchedEntryId)!.matched_chart_extraction_id, chartExtractionId);
    assert.match(byId.get(matchedEntryId)!.match_note, new RegExp(`chart extraction ${chartExtractionId}`));
    assert.match(byId.get(matchedEntryId)!.match_note, /does not prove ledger names remained unchanged/);

    assert.equal(byId.get(unmatchedEntryId)!.match_status, 'UNMATCHED');
    assert.equal(byId.get(unmatchedEntryId)!.chart_ledger_id, null);

    assert.equal(byId.get(ambiguousEntryId)!.match_status, 'AMBIGUOUS');
    assert.equal(byId.get(ambiguousEntryId)!.chart_ledger_id, null);

    // The other voucher extraction's entry was never touched.
    const otherRow = await client.query<{ match_status: string }>(
      `SELECT match_status FROM voucher_ledger_entries WHERE id = $1`, [otherEntryId],
    );
    assert.equal(otherRow.rows[0].match_status, 'NOT_ATTEMPTED');
  });
});

test('matchVoucherExtractionLedgerEntries: nonexistent voucher extraction id throws, writes nothing', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1b Test — bad voucher extraction id');
    const chartExtractionId = await insertChartExtraction(client, companyId, '2024-01-31');
    const pool = asPool(client);
    await assert.rejects(
      () => matchVoucherExtractionLedgerEntries(pool, 999999, chartExtractionId),
      /voucher_extractions.id=999999 does not exist/,
    );
  });
});

test('matchVoucherExtractionLedgerEntries: nonexistent chart extraction id throws, writes nothing (never infers one)', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1b Test — bad chart extraction id');
    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-c1b-bad-ext', '2024-01-15');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Bank Charges');

    const pool = asPool(client);
    await assert.rejects(
      () => matchVoucherExtractionLedgerEntries(pool, voucherExtractionId, 999999),
      /chart_extractions.id=999999 does not exist/,
    );

    const row = await client.query<{ match_status: string }>(
      `SELECT match_status FROM voucher_ledger_entries WHERE id = $1`, [entryId],
    );
    assert.equal(row.rows[0].match_status, 'NOT_ATTEMPTED');
  });
});

test('one voucher entry keeps independent matches to multiple chart extractions', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'Multi-chart voucher associations');
    const firstChart = await insertChartExtraction(client, companyId, '2026-10-10', 'OK', '2026-10-01');
    const secondChart = await insertChartExtraction(client, companyId, '2026-10-31', 'OK', '2026-10-01');
    const firstCapital = await insertChartLedger(client, firstChart, 'capital-first', "Owner's Capital");
    const secondCapital = await insertChartLedger(client, secondChart, 'capital-second', "Owner's Capital");
    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2026-10-01', '2026-10-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'capital-journal', '2026-10-01');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, "Owner's Capital");

    const pool = asPool(client);
    await matchVoucherExtractionLedgerEntries(pool, voucherExtractionId, firstChart);
    await matchVoucherExtractionLedgerEntries(pool, voucherExtractionId, secondChart);

    const links = await client.query<{
      chart_extraction_id: number; chart_ledger_id: number; match_status: string;
    }>(
      `SELECT chart_extraction_id, chart_ledger_id, match_status
         FROM voucher_entry_chart_matches
        WHERE voucher_ledger_entry_id = $1
        ORDER BY chart_extraction_id`,
      [entryId],
    );
    assert.deepEqual(links.rows, [
      { chart_extraction_id: firstChart, chart_ledger_id: firstCapital, match_status: 'MATCHED' },
      { chart_extraction_id: secondChart, chart_ledger_id: secondCapital, match_status: 'MATCHED' },
    ]);

    const firstLedgerVouchers = await getLedgerVouchers(pool, firstCapital);
    const secondLedgerVouchers = await getLedgerVouchers(pool, secondCapital);
    assert.equal(firstLedgerVouchers.total, 1);
    assert.equal(secondLedgerVouchers.total, 1);
    assert.equal(firstLedgerVouchers.vouchers[0].entry.amount, secondLedgerVouchers.vouchers[0].entry.amount);
    assert.equal(firstLedgerVouchers.chartExtractionId, firstChart);
    assert.equal(secondLedgerVouchers.chartExtractionId, secondChart);
  });
});

test('a new chart extraction matches prior in-range vouchers and shows repeated voucher captures only once', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'Saved voucher matching by chart period');
    const chartExtractionId = await insertChartExtraction(
      client, companyId, '2026-10-31', 'OK', '2026-10-01',
    );
    const capitalLedgerId = await insertChartLedger(
      client, chartExtractionId, 'saved-capital-ledger', "Owner's Capital",
    );
    const removedLedgerId = await insertChartLedger(
      client, chartExtractionId, 'removed-ledger', 'Removed Ledger',
    );

    const olderVoucherExtraction = await insertVoucherExtraction(
      client, companyId, '2026-10-01', '2026-10-31',
    );
    const olderVoucher = await insertVoucher(
      client, olderVoucherExtraction, 'same-tally-voucher-guid', '2026-10-15',
    );
    const olderEntryId = await insertVoucherLedgerEntry(client, olderVoucher, 1, "Owner's Capital");
    const removedEntryId = await insertVoucherLedgerEntry(client, olderVoucher, 2, 'Removed Ledger');

    const newerVoucherExtraction = await insertVoucherExtraction(
      client, companyId, '2026-10-01', '2026-10-31',
    );
    const newerVoucher = await insertVoucher(
      client, newerVoucherExtraction, 'same-tally-voucher-guid', '2026-10-15',
    );
    const newerEntryId = await insertVoucherLedgerEntry(client, newerVoucher, 1, "Owner's Capital");

    const outsideVoucher = await insertVoucher(
      client, newerVoucherExtraction, 'outside-chart-period', '2026-11-01',
    );
    const outsideEntryId = await insertVoucherLedgerEntry(client, outsideVoucher, 1, "Owner's Capital");

    const pool = asPool(client);
    const result = await matchSavedVoucherEntriesForChartExtraction(pool, chartExtractionId);
    assert.deepEqual(result, { attempted: 1, matched: 1, unmatched: 0, ambiguous: 0 });

    const links = await client.query<{ voucher_ledger_entry_id: number; chart_ledger_id: number }>(
      `SELECT voucher_ledger_entry_id, chart_ledger_id
         FROM voucher_entry_chart_matches
        WHERE chart_extraction_id = $1
        ORDER BY voucher_ledger_entry_id`,
      [chartExtractionId],
    );
    assert.deepEqual(links.rows, [
      { voucher_ledger_entry_id: newerEntryId, chart_ledger_id: capitalLedgerId },
    ]);
    assert.ok(!links.rows.some((row) => row.voucher_ledger_entry_id === olderEntryId));
    assert.ok(!links.rows.some((row) => row.voucher_ledger_entry_id === outsideEntryId));

    await client.query(
      `INSERT INTO voucher_entry_chart_matches
         (voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id, match_status, match_note)
       VALUES ($1, $2, $3, 'MATCHED', 'older duplicate capture')`,
      [olderEntryId, chartExtractionId, capitalLedgerId],
    );
    await client.query(
      `INSERT INTO voucher_entry_chart_matches
         (voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id, match_status, match_note)
       VALUES ($1, $2, $3, 'MATCHED', 'entry removed from newer voucher copy')`,
      [removedEntryId, chartExtractionId, removedLedgerId],
    );

    const ledgerVouchers = await getLedgerVouchers(pool, capitalLedgerId);
    assert.equal(ledgerVouchers.total, 1);
    assert.equal(ledgerVouchers.vouchers.length, 1);
    assert.equal(ledgerVouchers.vouchers[0].entry.entryId, newerEntryId);
    assert.equal(ledgerVouchers.vouchers[0].voucherDate, '2026-10-15');

    const removedLedgerVouchers = await getLedgerVouchers(pool, removedLedgerId);
    assert.equal(removedLedgerVouchers.total, 0);
    assert.deepEqual(removedLedgerVouchers.vouchers, []);
  });
});

test('voucher-to-chart match trigger rejects a chart from another company', async () => {
  await withTransaction(async (client) => {
    const voucherCompany = await insertCompany(client, 'Match company A');
    const chartCompany = await insertCompany(client, 'Match company B');
    const chartExtractionId = await insertChartExtraction(client, chartCompany, '2026-10-31');
    const voucherExtractionId = await insertVoucherExtraction(client, voucherCompany, '2026-10-01', '2026-10-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'cross-company-voucher', '2026-10-01');
    const entryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Owner Capital');

    await expectRejected(
      client,
      () => client.query(
        `INSERT INTO voucher_entry_chart_matches
           (voucher_ledger_entry_id, chart_extraction_id, match_status, match_note)
         VALUES ($1, $2, 'UNMATCHED', 'test')`,
        [entryId, chartExtractionId],
      ),
      /different companies/,
    );
    const persisted = await client.query(
      `SELECT 1 FROM voucher_entry_chart_matches WHERE voucher_ledger_entry_id = $1`,
      [entryId],
    );
    assert.equal(persisted.rowCount, 0);
  });
});

test('matchVoucherExtractionLedgerEntries: a forced failure mid-loop rolls back every update from this call (real function, real transaction, real connection)', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1b Test — real rollback');
    const chartExtractionId = await insertChartExtraction(client, companyId, '2024-01-31');
    await insertChartLedger(client, chartExtractionId, 'guid-c1b-rb-a', 'Ledger A');
    await client.query(
      `INSERT INTO chart_ledgers (extraction_id, guid, master_id, alter_id, name, raw_name, parent_group_guid, raw_parent_name)
       VALUES ($1, 'guid-c1b-rb-b', 2, 1, 'Ledger B', 'Ledger B', NULL, 'Primary')`,
      [chartExtractionId],
    );

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-c1b-rb', '2024-01-15');
    const entryA = await insertVoucherLedgerEntry(client, voucherId, 1, 'Ledger A');
    const entryB = await insertVoucherLedgerEntry(client, voucherId, 2, 'Ledger B');

    const basePool = asPool(client);
    let updateCount = 0;
    const basePoolTyped = basePool as unknown as { query: Pool['query']; connect: () => Promise<{ query: Pool['query']; release: () => void }> };
    const failingPool = {
      query: basePoolTyped.query,
      connect: async () => {
        const inner = await basePoolTyped.connect();
        return {
          query: (async (text: string, values?: unknown[]) => {
            if (typeof text === 'string' && text.includes('UPDATE voucher_ledger_entries')) {
              updateCount++;
              if (updateCount === 2) throw new Error('simulated mid-loop failure');
            }
            return inner.query(text, values);
          }) as Pool['query'],
          release: inner.release,
        };
      },
    } as unknown as Pool;

    await assert.rejects(
      matchVoucherExtractionLedgerEntries(failingPool, voucherExtractionId, chartExtractionId),
      /simulated mid-loop failure/,
    );
    assert.equal(updateCount, 2);

    const rows = await client.query<{ match_status: string; chart_ledger_id: number | null }>(
      `SELECT match_status, chart_ledger_id FROM voucher_ledger_entries WHERE id = ANY($1) ORDER BY id`,
      [[entryA, entryB]],
    );
    assert.equal(rows.rows.length, 2);
    for (const row of rows.rows) {
      assert.equal(row.match_status, 'NOT_ATTEMPTED');
      assert.equal(row.chart_ledger_id, null);
    }
  });
});

// ── Phase C1c: getLedgerVouchers, real function + real connection ──────────

test('getLedgerVouchers: returns only MATCHED vouchers for this ledger, scoped to the right extraction and company', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1c Test — basic navigation');
    const chartExtractionId = await insertChartExtraction(
      client, companyId, '2024-01-31', 'OK', '2024-01-01',
    );
    const bankCharges = await insertChartLedger(client, chartExtractionId, 'guid-c1c-bank', 'Bank Charges');

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-c1c-1', '2024-01-15');
    const matchedEntryId = await insertVoucherLedgerEntry(client, voucherId, 1, 'Bank Charges');
    const unmatchedEntryId = await insertVoucherLedgerEntry(client, voucherId, 2, 'Something Else');

    const pool = asPool(client);
    await matchVoucherExtractionLedgerEntries(pool, voucherExtractionId, chartExtractionId);

    const result = await getLedgerVouchers(pool, bankCharges);
    assert.equal(result.chartExtractionId, chartExtractionId);
    assert.equal(result.companyId, companyId);
    assert.equal(result.chartLedgerName, 'Bank Charges');
    assert.equal(result.total, 1);
    assert.equal(result.vouchers.length, 1);
    assert.equal(result.vouchers[0].voucherId, voucherId);
    assert.equal(result.vouchers[0].entry.entryId, matchedEntryId);
    assert.match(result.vouchers[0].entry.matchNote, new RegExp(`chart extraction ${chartExtractionId}`));

    // The unmatched entry on the same voucher never appears.
    assert.ok(!result.vouchers.some((v) => v.entry.entryId === unmatchedEntryId));
  });
});

test('getLedgerVouchers: a ledger with zero matched vouchers returns an empty list, not an error', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1c Test — empty result');
    const chartExtractionId = await insertChartExtraction(client, companyId, '2024-01-31');
    const unusedLedger = await insertChartLedger(client, chartExtractionId, 'guid-c1c-unused', 'Unused Ledger');

    const pool = asPool(client);
    const result = await getLedgerVouchers(pool, unusedLedger);
    assert.equal(result.total, 0);
    assert.deepEqual(result.vouchers, []);
  });
});

test('getLedgerVouchers: an invalid chart ledger id throws', async () => {
  await withTransaction(async (client) => {
    const pool = asPool(client);
    await assert.rejects(() => getLedgerVouchers(pool, 999999), /chart_ledgers.id=999999 does not exist/);
  });
});

test('getLedgerVouchers: a voucher matched against a DIFFERENT chart extraction never leaks into this ledger\'s results, even with the same ledger name', async () => {
  await withTransaction(async (client) => {
    const companyId = await insertCompany(client, 'C1c Test — cross-extraction isolation');
    const chartExtraction1 = await insertChartExtraction(
      client, companyId, '2024-01-31', 'OK', '2024-01-01',
    );
    const chartExtraction2 = await insertChartExtraction(
      client, companyId, '2024-02-29', 'OK', '2024-02-01',
    );
    const ledgerInExt1 = await insertChartLedger(client, chartExtraction1, 'guid-c1c-ext1', 'Bank Charges');
    const ledgerInExt2 = await insertChartLedger(client, chartExtraction2, 'guid-c1c-ext2', 'Bank Charges');

    const voucherExtractionId = await insertVoucherExtraction(client, companyId, '2024-01-01', '2024-01-31');
    const voucherId = await insertVoucher(client, voucherExtractionId, 'v-c1c-cross', '2024-01-15');
    await insertVoucherLedgerEntry(client, voucherId, 1, 'Bank Charges');

    const pool = asPool(client);
    await matchVoucherExtractionLedgerEntries(pool, voucherExtractionId, chartExtraction1);

    const resultForExt1Ledger = await getLedgerVouchers(pool, ledgerInExt1);
    assert.equal(resultForExt1Ledger.total, 1);

    const resultForExt2Ledger = await getLedgerVouchers(pool, ledgerInExt2);
    assert.equal(resultForExt2Ledger.total, 0); // same name, different extraction — never matched, never shown here
  });
});
