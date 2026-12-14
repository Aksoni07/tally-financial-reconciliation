/**
 * Static checks of migration 006 (Phase B2.1 group matching) and its
 * rollback. These do not connect to any database and do not run a
 * migration — see tests/db/chart_triggers.test.ts for the live-DB trigger
 * behavior tests (appended there for trg_chart_group_matches_extraction).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { listMigrations, splitSqlStatements } from '../../src/db/migrations/run';

const MIG_DIR = join(__dirname, '../../src/db/migrations');
const sql = (name: string): string => readFileSync(join(MIG_DIR, `${name}.sql`), 'utf-8');
const M = sql('006_report_group_match');

test('listMigrations includes 006 in order after 005', () => {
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

test('006 touches only report_lines, by ALTER (additive columns only) — no existing table dropped or truncated', () => {
  assert.doesNotMatch(M, /DROP TABLE|DELETE FROM|TRUNCATE/i);
  const alters = M.split('\n').filter((l) => /^ALTER TABLE/.test(l.trim()));
  assert.ok(alters.length > 0);
  assert.ok(alters.every((l) => l.includes('report_lines')));
});

test('report_lines: match_status is the only gate for a non-null chart_group_id', () => {
  assert.match(M, /ADD COLUMN chart_group_id INTEGER REFERENCES chart_groups\(id\)/);
  assert.match(M, /match_status IN \('NOT_ATTEMPTED', 'MATCHED', 'UNMATCHED', 'AMBIGUOUS'\)/);
  assert.match(M, /CONSTRAINT chk_report_line_match_consistency\s+CHECK \(\(chart_group_id IS NOT NULL\) = \(match_status = 'MATCHED'\)\)/);
  assert.match(M, /CONSTRAINT chk_report_line_match_note_required\s+CHECK \(match_status = 'MATCHED' OR match_note IS NOT NULL\)/);
});

test('report_lines: the group-extraction trigger checks the EXACT extraction, not just company', () => {
  assert.match(M, /CREATE FUNCTION chart_group_matches_snapshot_extraction\(\)/);
  assert.match(M, /SELECT chart_extraction_id INTO snap_extraction_id\s*\n\s*FROM report_snapshots WHERE id = NEW\.snapshot_id/);
  assert.match(M, /SELECT extraction_id INTO group_extraction_id\s*\n\s*FROM chart_groups WHERE id = NEW\.chart_group_id/);
  assert.match(M, /IF group_extraction_id IS DISTINCT FROM snap_extraction_id THEN\s*\n\s*RAISE EXCEPTION/);
  const fnBody = M.slice(
    M.indexOf('CREATE FUNCTION chart_group_matches_snapshot_extraction()'),
    M.indexOf('$$ LANGUAGE plpgsql;', M.indexOf('CREATE FUNCTION chart_group_matches_snapshot_extraction()')),
  );
  assert.doesNotMatch(fnBody, /company_id/);
  assert.match(M, /CREATE TRIGGER trg_chart_group_matches_extraction\s*\n\s*BEFORE INSERT OR UPDATE OF chart_group_id ON report_lines/);
});

test('dollar-quoted trigger function body is not split by splitSqlStatements', () => {
  const statements = splitSqlStatements(M);
  // 5 ALTER TABLE statements + 1 CREATE FUNCTION + 1 CREATE TRIGGER = 7
  assert.equal(statements.length, 7);
  assert.ok(statements.some((s) => s.includes('CREATE FUNCTION chart_group_matches_snapshot_extraction')));
});

// ── Rollback ─────────────────────────────────────────────────────────────────

test('rollback 006 exists outside the runner scan, refuses while links exist, drops nothing it should not', () => {
  const path = join(MIG_DIR, 'rollback', '006_down.sql');
  assert.ok(existsSync(path));
  assert.ok(!listMigrations(MIG_DIR).some((n) => n.includes('down')));

  const down = readFileSync(path, 'utf-8');
  const code = down.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.match(code, /report_lines WHERE chart_group_id IS NOT NULL/);
  assert.match(code, /DROP TRIGGER trg_chart_group_matches_extraction ON report_lines;/);
  assert.match(code, /DROP FUNCTION chart_group_matches_snapshot_extraction\(\);/);
  assert.doesNotMatch(code, /DROP TABLE|TRUNCATE/i);
  assert.match(code, /DELETE FROM schema_migrations WHERE name = '006_report_group_match'/);
  assert.match(code, /^BEGIN;/m);
  assert.match(code, /^COMMIT;/m);
});
