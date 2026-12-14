/**
 * Static checks of the migration files and the runner's discovery logic.
 * These do not connect to any database and do not run a migration.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { listMigrations, splitSqlStatements } from '../../src/db/migrations/run';

const MIG_DIR = join(__dirname, '../../src/db/migrations');
const sql = (name: string): string => readFileSync(join(MIG_DIR, `${name}.sql`), 'utf-8');

test('listMigrations: real directory yields the migrations in order', () => {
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

test('listMigrations: sorts by number, ignores non-migration files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  for (const f of ['010_late.sql', '002_b.sql', '001_a.sql', 'notes.md', 'run.ts', '3_bad.sql']) {
    writeFileSync(join(dir, f), '');
  }
  assert.deepEqual(listMigrations(dir), ['001_a', '002_b', '010_late']);
});

test('splitSqlStatements: ignores semicolons inside comments', () => {
  const out = splitSqlStatements('-- a; b\nALTER TABLE t ADD COLUMN c INT;\n-- trailing; note\n');
  assert.equal(out.length, 1);
  assert.match(out[0], /ALTER TABLE t ADD COLUMN c INT/);
});

test('migration 002 is additive: only ALTER TABLE, no data change, no drop of tables or columns', () => {
  const statements = splitSqlStatements(sql('002_no_data_and_period_status'));
  assert.equal(statements.length, 7);
  for (const s of statements) {
    const code = s.split('\n').filter((l) => !l.trim().startsWith('--')).join(' ').trim();
    assert.match(code, /^ALTER TABLE (report_snapshots|validation_runs)\b/);
    assert.doesNotMatch(code, /\b(DELETE|UPDATE|TRUNCATE|INSERT|DROP TABLE|DROP COLUMN|RENAME)\b/i);
  }
});

test('migration 002 only drops the two status CHECK constraints it replaces', () => {
  const drops = splitSqlStatements(sql('002_no_data_and_period_status')).filter((s) => /DROP CONSTRAINT/.test(s));
  assert.equal(drops.length, 2);
  assert.ok(drops.some((s) => s.includes('report_snapshots_status_check')));
  assert.ok(drops.some((s) => s.includes('validation_runs_status_check')));
  // These are the names PostgreSQL gives the inline column CHECKs in 001
  // (<table>_<column>_check). Confirmed against the live catalog read-only.
  const m001 = sql('001_initial_schema');
  assert.match(m001, /status\s+TEXT\s+NOT NULL DEFAULT 'PENDING'\s+CHECK \(status IN/);
  assert.match(m001, /CREATE TABLE validation_runs[\s\S]*status\s+TEXT\s+NOT NULL\s+CHECK \(status IN/);
});

test('migration 002 widens the status sets, keeping every 001 value', () => {
  const m002 = sql('002_no_data_and_period_status');
  for (const v of ['PENDING', 'OK', 'NO_DATA', 'ERROR', 'PASS', 'FAIL', 'INCONCLUSIVE']) {
    assert.ok(m002.includes(`'${v}'`), v);
  }
  // No VERIFIED period state exists, by design.
  assert.ok(!/VERIFIED'/.test(m002.replace(/UNVERIFIED/g, '')));
});

test('migration 002 new columns have defaults, so existing rows stay valid', () => {
  const m002 = sql('002_no_data_and_period_status');
  assert.match(m002, /ADD COLUMN IF NOT EXISTS period_status TEXT NOT NULL DEFAULT 'UNVERIFIED'/);
  assert.match(m002, /ADD COLUMN IF NOT EXISTS null_match_count INTEGER NOT NULL DEFAULT 0/);
  assert.match(m002, /ADD COLUMN IF NOT EXISTS period_note TEXT;/);
});

// ── Manual rollback script ───────────────────────────────────────────────────

import { existsSync } from 'fs';

test('rollback script exists outside the runner scan, restores the old status sets, drops no data', () => {
  const path = join(MIG_DIR, 'rollback', '002_down.sql');
  assert.ok(existsSync(path));
  assert.ok(!listMigrations(MIG_DIR).some((n) => n.includes('down')));

  const down = readFileSync(path, 'utf-8');
  const code = down.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.match(code, /CHECK \(status IN \('PENDING', 'OK', 'ERROR'\)\)/);
  assert.match(code, /CHECK \(status IN \('PASS', 'FAIL', 'ERROR'\)\)/);
  assert.doesNotMatch(code, /DROP TABLE|DROP COLUMN|TRUNCATE|UPDATE |DELETE FROM (report_|validation_)/i);
  assert.match(code, /^BEGIN;/m);
  assert.match(code, /^COMMIT;/m);
});

// ── Migration 003 ────────────────────────────────────────────────────────────

test('migration 003 only creates objects and adds defaulted columns', () => {
  const statements = splitSqlStatements(sql('003_report_detail_lines'));
  assert.equal(statements.length, 6);
  for (const s of statements) {
    const code = s.split('\n').filter((l) => !l.trim().startsWith('--')).join(' ').trim();
    assert.match(code, /^(CREATE TABLE IF NOT EXISTS report_detail_lines|CREATE INDEX IF NOT EXISTS|ALTER TABLE validation_runs\s+ADD COLUMN IF NOT EXISTS detail_\w+_count INTEGER NOT NULL DEFAULT 0)/);
    // ON DELETE CASCADE is a constraint on the new table, not a data deletion.
    assert.doesNotMatch(code.replace(/ON DELETE CASCADE/g, ''), /\b(DROP|DELETE|UPDATE|TRUNCATE|INSERT|RENAME)\b/i);
  }
});

test('migration 003 ties every detail line to a summary line of the same snapshot', () => {
  const m = sql('003_report_detail_lines');
  assert.match(m, /FOREIGN KEY \(snapshot_id, parent_line_order\)\s+REFERENCES report_lines \(snapshot_id, line_order\) ON DELETE CASCADE/);
  assert.match(m, /UNIQUE \(snapshot_id, detail_order\)/);
  assert.match(m, /CHECK \(\(raw_amount IS NULL\) = \(amount IS NULL\)\)/);
  // The FK target must be unique in 001, or PostgreSQL rejects the constraint.
  assert.match(sql('001_initial_schema'), /CONSTRAINT uq_line\s+UNIQUE \(snapshot_id, line_order\)/);
});

test('rollback 003 refuses while rows exist, drops only the new table, keeps history', () => {
  const down = readFileSync(join(MIG_DIR, 'rollback', '003_down.sql'), 'utf-8');
  const code = down.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.match(code, /IF EXISTS \(SELECT 1 FROM report_detail_lines\) THEN\s+RAISE EXCEPTION/);
  assert.match(code, /DROP TABLE report_detail_lines;/);
  assert.doesNotMatch(code, /DROP COLUMN|TRUNCATE|DROP TABLE (?!report_detail_lines)/i);
  assert.match(code, /DELETE FROM schema_migrations WHERE name = '003_report_detail_lines'/);
  assert.match(code, /^BEGIN;/m);
  assert.match(code, /^COMMIT;/m);
  assert.ok(!listMigrations(MIG_DIR).some((n) => n.includes('down')));
});

// ── Migration 004 ────────────────────────────────────────────────────────────

test('migration 004 only creates new tables and indexes', () => {
  const statements = splitSqlStatements(sql('004_vouchers'));
  assert.equal(statements.length, 5);
  for (const s of statements) {
    const code = s.split('\n').filter((l) => !l.trim().startsWith('--')).join(' ').trim();
    assert.match(code, /^(CREATE TABLE IF NOT EXISTS (voucher_extractions|vouchers|voucher_ledger_entries)|CREATE INDEX IF NOT EXISTS idx_)/);
    assert.doesNotMatch(code.replace(/ON DELETE CASCADE/g, ''), /\b(DROP|DELETE|UPDATE|TRUNCATE|INSERT|RENAME|ALTER)\b/i);
  }
});

test('migration 004 touches none of the existing tables except by foreign key', () => {
  const m = sql('004_vouchers');
  assert.doesNotMatch(m, /ALTER TABLE/i);
  assert.match(m, /company_id\s+INTEGER\s+NOT NULL REFERENCES companies\(id\)/);
});

test('migration 004 prevents duplicate vouchers and entries within one extraction', () => {
  const m = sql('004_vouchers');
  assert.match(m, /CONSTRAINT uq_voucher UNIQUE \(extraction_id, guid\)/);
  assert.match(m, /CONSTRAINT uq_voucher_entry UNIQUE \(voucher_id, entry_order\)/);
  assert.match(m, /CHECK \(\(raw_amount IS NULL\) = \(amount IS NULL\)\)/);
});

test('migration 004 keeps the period vocabulary honest: no VERIFIED value', () => {
  const m = sql('004_vouchers');
  assert.match(m, /\('WIDER_THAN_REQUESTED', 'ALL_WITHIN_REQUESTED', 'EMPTY'\)/);
  assert.doesNotMatch(m.replace(/UNVERIFIED/g, ''), /'VERIFIED'/);
});

test('migration 009 creates per-chart voucher match associations and preserves existing matches', () => {
  const statements = splitSqlStatements(sql('009_voucher_multi_chart_matches'));
  assert.equal(statements.length, 5);
  const migration = sql('009_voucher_multi_chart_matches');
  assert.match(migration, /PRIMARY KEY \(voucher_ledger_entry_id, chart_extraction_id\)/);
  assert.match(migration, /INSERT INTO voucher_entry_chart_matches[\s\S]+FROM voucher_ledger_entries[\s\S]+WHERE matched_chart_extraction_id IS NOT NULL/);
  assert.match(migration, /different companies/);
  assert.match(migration, /belongs to extraction/);
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/i);
});

test('migration 010 backfills only the newest in-period saved vouchers and preserves existing chart decisions', () => {
  const migration = sql('010_backfill_chart_period_voucher_matches');
  assert.match(migration, /vx\.status = 'OK'/);
  assert.match(migration, /ce\.status = 'OK'/);
  assert.match(migration, /v\.voucher_date BETWEEN ce\.balance_from_date AND ce\.balance_to_date/);
  assert.match(migration, /DISTINCT ON \(ce\.id, v\.guid\)/);
  assert.match(migration, /vx\.fetched_at DESC, vx\.id DESC/);
  assert.match(migration, /candidate_count = 1 THEN chart_ledger_id/);
  assert.match(migration, /candidate_count = 0 THEN 'UNMATCHED'/);
  assert.match(migration, /ELSE 'AMBIGUOUS'/);
  assert.match(migration, /ON CONFLICT \(voucher_ledger_entry_id, chart_extraction_id\) DO NOTHING/);
  assert.doesNotMatch(migration, /\b(UPDATE voucher_ledger_entries|DELETE FROM|TRUNCATE|DROP TABLE)\b/i);
});

test('rollback 004 refuses while any voucher table has rows, drops only the three new tables', () => {
  const down = readFileSync(join(MIG_DIR, 'rollback', '004_down.sql'), 'utf-8');
  const code = down.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.match(code, /RAISE EXCEPTION/);
  for (const t of ['voucher_extractions', 'vouchers', 'voucher_ledger_entries']) {
    assert.match(code, new RegExp('EXISTS \\(SELECT 1 FROM ' + t + '\\)'));
    assert.match(code, new RegExp('DROP TABLE ' + t + ';'));
  }
  assert.doesNotMatch(code, /DROP COLUMN|TRUNCATE|DROP TABLE (?!voucher)/i);
  assert.match(code, /DELETE FROM schema_migrations WHERE name = '004_vouchers'/);
  assert.match(code, /^BEGIN;/m);
  assert.match(code, /^COMMIT;/m);
});
