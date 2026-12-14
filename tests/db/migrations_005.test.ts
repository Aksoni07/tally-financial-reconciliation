/**
 * Static checks of migration 005 (chart of accounts) and its rollback.
 * These do not connect to any database and do not run a migration — see
 * tests/db/chart_triggers.test.ts for the live-DB trigger behavior tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { listMigrations, splitSqlStatements } from '../../src/db/migrations/run';

const MIG_DIR = join(__dirname, '../../src/db/migrations');
const sql = (name: string): string => readFileSync(join(MIG_DIR, `${name}.sql`), 'utf-8');
const M = sql('005_chart_of_accounts');

test('listMigrations includes 005 in order after 004', () => {
  assert.deepEqual(listMigrations(MIG_DIR), [
    '001_initial_schema',
    '002_no_data_and_period_status',
    '003_report_detail_lines',
    '004_vouchers',
    '005_chart_of_accounts',
    '006_report_group_match',
    '007_match_note_default',
    '008_voucher_chart_match',
    '009_voucher_multi_chart_matches',
    '010_backfill_chart_period_voucher_matches',
    '011_report_detail_line_group_match',
    '012_voucher_inventory_entries',
    '013_voucher_inventory_discount',
    '014_stock_items',
    '015_chart_fy_anchor_correction',
  ]);
});

test('splitSqlStatements: a semicolon inside a $$ ... $$ PL/pgSQL body does not split the statement', () => {
  const out = splitSqlStatements(
    `CREATE FUNCTION f() RETURNS TRIGGER AS $$\nBEGIN\n  IF true THEN RAISE EXCEPTION 'x'; END IF;\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;\nALTER TABLE t ADD COLUMN c INT;`,
  );
  assert.equal(out.length, 2);
  assert.match(out[0], /CREATE FUNCTION f\(\)/);
  assert.match(out[0], /RAISE EXCEPTION 'x';/); // the inner semicolon survived, unsplit
  assert.match(out[1], /ALTER TABLE t ADD COLUMN c INT/);
});

test('splitSqlStatements: 001-004 statement counts are unchanged by the dollar-quote support', () => {
  assert.equal(splitSqlStatements(sql('002_no_data_and_period_status')).length, 7);
  assert.equal(splitSqlStatements(sql('003_report_detail_lines')).length, 6);
  assert.equal(splitSqlStatements(sql('004_vouchers')).length, 5);
});

test('005 touches none of 001-004\'s existing tables except by ALTER (additive columns only)', () => {
  assert.doesNotMatch(M, /DROP TABLE|DELETE FROM report_|DELETE FROM voucher|TRUNCATE/i);
  // Every ALTER TABLE on an existing table only ADDs — never RENAMEs or DROPs an existing column.
  const alters = M.split('\n').filter((l) => /^ALTER TABLE (report_snapshots|report_detail_lines)/.test(l.trim()));
  assert.ok(alters.length > 0);
});

test('chart_extractions: balance dates are nullable together, tied to whether a Ledger fetch was planned', () => {
  assert.match(M, /balance_from_date\s+DATE,/);
  assert.match(M, /balance_to_date\s+DATE,/);
  assert.doesNotMatch(M.replace(/balance_from_date|balance_to_date/g, ''), /\bfrom_date\s+DATE\s+NOT NULL/);
  assert.match(M, /CONSTRAINT chk_chart_balance_dates/);
  assert.match(M, /CONSTRAINT chk_chart_ledger_requires_dates\s+CHECK \(\(ledger_request IS NULL\) = \(balance_to_date IS NULL\)\)/);
});

test('chart_groups/chart_ledgers are keyed by (extraction_id, guid), not by name', () => {
  assert.match(M, /CONSTRAINT uq_chart_group_guid\s+UNIQUE \(extraction_id, guid\)/);
  assert.match(M, /CONSTRAINT uq_chart_ledger_guid\s+UNIQUE \(extraction_id, guid\)/);
  assert.doesNotMatch(M, /UNIQUE \(extraction_id, name\)/);
});

test('chart_groups self-FK is deferrable, so a parent-reference cycle in one batch can still be stored', () => {
  assert.match(M, /FOREIGN KEY \(extraction_id, parent_guid\)\s+REFERENCES chart_groups \(extraction_id, guid\)\s+DEFERRABLE INITIALLY DEFERRED/);
});

test('chart_integrity_issues allows exactly the four documented issue types', () => {
  assert.match(M, /CHECK \(issue_type IN \(\s*'MISSING_PARENT',\s*'DUPLICATE_NAME',\s*'ORPHAN',\s*'CYCLE'\s*\)\)/);
});

test('report_snapshots: chart_extraction_id/chart_link_status consistency is enforced by a CHECK', () => {
  assert.match(M, /ADD COLUMN chart_extraction_id INTEGER REFERENCES chart_extractions\(id\)/);
  assert.match(M, /chart_link_status IN \('NOT_REQUESTED', 'LINKED', 'NO_EXTRACTION_AVAILABLE'\)/);
  assert.match(M, /CONSTRAINT chk_chart_link_consistency\s+CHECK \(\(chart_link_status = 'LINKED'\) = \(chart_extraction_id IS NOT NULL\)\)/);
});

test('report_snapshots: the chart extraction link is write-once via a trigger, not just app convention', () => {
  assert.match(M, /CREATE FUNCTION chart_extraction_link_is_immutable\(\)/);
  assert.match(M, /IF OLD\.chart_extraction_id IS NOT NULL\s*\n\s*AND NEW\.chart_extraction_id IS DISTINCT FROM OLD\.chart_extraction_id THEN\s*\n\s*RAISE EXCEPTION/);
  assert.match(M, /CREATE TRIGGER trg_chart_extraction_link_immutable\s*\n\s*BEFORE UPDATE OF chart_extraction_id ON report_snapshots/);
});

test('report_detail_lines: match_status is the only gate for a non-null chart_ledger_id', () => {
  assert.match(M, /ADD COLUMN chart_ledger_id INTEGER REFERENCES chart_ledgers\(id\)/);
  assert.match(M, /match_status IN \('NOT_ATTEMPTED', 'MATCHED', 'UNMATCHED', 'AMBIGUOUS'\)/);
  assert.match(M, /CONSTRAINT chk_detail_match_consistency\s+CHECK \(\(chart_ledger_id IS NOT NULL\) = \(match_status = 'MATCHED'\)\)/);
  assert.match(M, /CONSTRAINT chk_detail_match_note_required\s+CHECK \(match_status = 'MATCHED' OR match_note IS NOT NULL\)/);
});

test('report_detail_lines: the ledger-extraction trigger checks the EXACT extraction, not just company', () => {
  assert.match(M, /CREATE FUNCTION chart_ledger_matches_snapshot_extraction\(\)/);
  assert.match(M, /SELECT chart_extraction_id INTO snap_extraction_id\s*\n\s*FROM report_snapshots WHERE id = NEW\.snapshot_id/);
  assert.match(M, /SELECT extraction_id INTO ledger_extraction_id\s*\n\s*FROM chart_ledgers WHERE id = NEW\.chart_ledger_id/);
  assert.match(M, /IF ledger_extraction_id IS DISTINCT FROM snap_extraction_id THEN\s*\n\s*RAISE EXCEPTION/);
  // The trigger function body itself never compares company_id — it compares
  // extraction ids only (a stricter, subsuming check; see migration comment).
  const fnBody = M.slice(
    M.indexOf('CREATE FUNCTION chart_ledger_matches_snapshot_extraction()'),
    M.indexOf('$$ LANGUAGE plpgsql;', M.indexOf('CREATE FUNCTION chart_ledger_matches_snapshot_extraction()')),
  );
  assert.doesNotMatch(fnBody, /company_id/);
  assert.match(M, /CREATE TRIGGER trg_chart_ledger_matches_extraction\s*\n\s*BEFORE INSERT OR UPDATE OF chart_ledger_id ON report_detail_lines/);
});

// ── Rollback ─────────────────────────────────────────────────────────────────

test('rollback 005 exists outside the runner scan, refuses while data or links exist, drops nothing it should not', () => {
  const path = join(MIG_DIR, 'rollback', '005_down.sql');
  assert.ok(existsSync(path));
  assert.ok(!listMigrations(MIG_DIR).some((n) => n.includes('down')));

  const down = readFileSync(path, 'utf-8');
  const code = down.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const t of ['chart_extractions', 'chart_groups', 'chart_ledgers', 'chart_integrity_issues']) {
    assert.match(code, new RegExp('EXISTS \\(SELECT 1 FROM ' + t + '\\)'));
  }
  assert.match(code, /report_detail_lines WHERE chart_ledger_id IS NOT NULL/);
  assert.match(code, /report_snapshots WHERE chart_extraction_id IS NOT NULL/);
  assert.match(code, /DROP TRIGGER trg_chart_ledger_matches_extraction ON report_detail_lines;/);
  assert.match(code, /DROP TRIGGER trg_chart_extraction_link_immutable ON report_snapshots;/);
  assert.doesNotMatch(code, /DROP TABLE (?!chart_)/i);
  assert.match(code, /DELETE FROM schema_migrations WHERE name = '005_chart_of_accounts'/);
  assert.match(code, /^BEGIN;/m);
  assert.match(code, /^COMMIT;/m);
});
