/**
 * Tests for getChartTree (src/extract/chart_store.ts) — Phase B2.2's read
 * path. Mocked pool models two separate extractions' chart_groups/
 * chart_ledgers rows to prove extraction isolation; no live Tally or
 * PostgreSQL required (see tests/db/chart_triggers.test.ts for the live-DB
 * proof that the underlying tables themselves enforce extraction_id
 * scoping via their own constraints).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { getChartTree } from '../../src/extract/chart_store';

interface Rec { text: string; values?: unknown[] }
type Row = Record<string, unknown>;

/**
 * A fake two-extraction chart_groups/chart_ledgers table. Extraction 1 has
 * one root group with one child; extraction 2 (a different, later
 * extraction, same or different company — irrelevant to the query, which
 * filters on extraction_id alone) has a different, unrelated root group.
 */
function mockPool() {
  const queries: Rec[] = [];
  const rows = (r: Row[]) => ({ rows: r, rowCount: r.length, command: '', oid: 0, fields: [] });

  const ALL_GROUPS: Row[] = [
    { extraction_id: 1, id: 1, guid: 'g1-ca', master_id: 1, alter_id: 1, name: 'Current Assets', raw_name: 'Current Assets', parent_guid: null, raw_parent_name: 'Primary', is_root: true, depth: 0 },
    { extraction_id: 1, id: 2, guid: 'g1-bank', master_id: 2, alter_id: 1, name: 'Bank Accounts', raw_name: 'Bank Accounts', parent_guid: 'g1-ca', raw_parent_name: 'Current Assets', is_root: false, depth: 1 },
    { extraction_id: 2, id: 3, guid: 'g2-capital', master_id: 1, alter_id: 1, name: 'Capital Account', raw_name: 'Capital Account', parent_guid: null, raw_parent_name: 'Primary', is_root: true, depth: 0 },
  ];
  const ALL_LEDGERS: Row[] = [
    { extraction_id: 1, id: 10, guid: 'l1-x', master_id: 1, alter_id: 1, name: 'X', raw_name: 'X', parent_group_guid: 'g1-bank', raw_parent_name: 'Bank Accounts', is_root: false, raw_opening: null, opening_balance: null, raw_closing: null, closing_balance: null },
    { extraction_id: 2, id: 11, guid: 'l2-y', master_id: 1, alter_id: 1, name: 'Y', raw_name: 'Y', parent_group_guid: 'g2-capital', raw_parent_name: 'Capital Account', is_root: false, raw_opening: null, opening_balance: null, raw_closing: null, closing_balance: null },
  ];

  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    const extractionId = values?.[0];
    if (text.includes('FROM chart_groups')) {
      return rows(ALL_GROUPS.filter((g) => g.extraction_id === extractionId));
    }
    if (text.includes('FROM chart_ledgers')) {
      return rows(ALL_LEDGERS.filter((l) => l.extraction_id === extractionId));
    }
    return rows([]);
  };

  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

test('getChartTree: extraction isolation — only the requested extraction_id\'s rows are ever read', async () => {
  const { pool, queries } = mockPool();

  const tree1 = await getChartTree(pool, 1);
  assert.equal(tree1.roots.length, 1);
  assert.equal(tree1.roots[0].name, 'Current Assets');
  assert.equal(tree1.roots[0].children[0].name, 'Bank Accounts');
  assert.equal(tree1.roots[0].children[0].ledgers[0].name, 'X');

  const tree2 = await getChartTree(pool, 2);
  assert.equal(tree2.roots.length, 1);
  assert.equal(tree2.roots[0].name, 'Capital Account');
  assert.equal(tree2.roots[0].ledgers[0].name, 'Y');

  // Neither tree contains anything from the other extraction.
  assert.ok(!JSON.stringify(tree1).includes('Capital Account'));
  assert.ok(!JSON.stringify(tree2).includes('Current Assets'));

  // Every query sent to the mock explicitly scoped by extraction_id.
  for (const q of queries) {
    assert.match(q.text, /WHERE extraction_id = \$1/);
  }
});

test('getChartTree: a non-existent extraction returns an empty tree, not an error', async () => {
  const { pool } = mockPool();
  const tree = await getChartTree(pool, 999);
  assert.deepEqual(tree, { roots: [], rootLedgers: [], unplaced: { groups: [], ledgers: [] } });
});

test('getChartTree: issues only SELECT queries — a read never writes', async () => {
  const { pool, queries } = mockPool();
  await getChartTree(pool, 1);
  for (const q of queries) {
    assert.match(q.text.trim(), /^SELECT/i);
  }
});
