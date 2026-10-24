/**
 * Migration runner for tally-financial-reconciliation.
 *
 * Usage:  npm run migrate
 *
 * Strategy
 * ────────
 * 1. Create schema_migrations (IF NOT EXISTS) outside the main transaction.
 *    This table is the authoritative record of what has been applied.
 *    It is idempotent: safe to call on every run.
 *
 * 2. Check whether '001_initial_schema' is already recorded.
 *    If yes → exit cleanly; nothing to do.
 *
 * 3. If no → open a transaction, run every DDL statement from the SQL file,
 *    then INSERT the migration name into schema_migrations as the final step.
 *    Either all of this commits atomically, or the transaction rolls back
 *    completely and schema_migrations stays empty.
 *
 * This means a partially executed migration (e.g. process killed mid-way)
 * leaves no row in schema_migrations, so the next run retries correctly.
 * It never mistakes a partial schema for a successfully applied migration.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const MIGRATION_NAME = '001_initial_schema';

/**
 * Split a SQL file into individual statements, correctly ignoring semicolons
 * that appear inside single-line (--) comments.
 *
 * Rules applied:
 *   - Characters after '--' on a line are comment content — semicolons there
 *     do not delimit statements.
 *   - A ';' outside a comment ends the current statement.
 *   - Fragments that contain only whitespace or comment lines are dropped,
 *     because sending an empty or comment-only query to PostgreSQL is harmless
 *     but produces confusing empty results.
 */
function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;

  while (i < sql.length) {
    if (sql[i] === '-' && sql[i + 1] === '-') {
      // Single-line comment: consume through to the end of the line,
      // appending each character so the comment is included in the
      // statement text (PostgreSQL handles comments fine).
      while (i < sql.length && sql[i] !== '\n') {
        current += sql[i++];
      }
    } else if (sql[i] === ';') {
      // Statement terminator found outside a comment.
      const trimmed = current.trim();
      if (isExecutable(trimmed)) {
        statements.push(trimmed);
      }
      current = '';
      i++;
    } else {
      current += sql[i++];
    }
  }

  // Handle any trailing content after the last semicolon.
  const trimmed = current.trim();
  if (isExecutable(trimmed)) {
    statements.push(trimmed);
  }

  return statements;
}

/**
 * Returns true if the string contains at least one non-comment, non-blank line.
 * Prevents sending comment-only fragments to PostgreSQL.
 */
function isExecutable(s: string): boolean {
  return s.split('\n').some((line) => {
    const t = line.trim();
    return t.length > 0 && !t.startsWith('--');
  });
}

async function main(): Promise<void> {
  const client = new Client({
    host:     process.env.DB_HOST     ?? 'localhost',
    port:     parseInt(process.env.DB_PORT ?? '5432', 10),
    database: process.env.DB_NAME     ?? 'tally_reconciliation',
    user:     process.env.DB_USER     ?? 'postgres',
    password: process.env.DB_PASSWORD,
  });

  await client.connect();

  try {
    // ── Step 1: Ensure schema_migrations exists ───────────────────────────
    // Runs outside the main DDL transaction. Idempotent on every run.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       TEXT        PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // ── Step 2: Check whether this migration is already applied ──────────
    const check = await client.query<{ exists: boolean }>(
      'SELECT 1 AS exists FROM schema_migrations WHERE name = $1',
      [MIGRATION_NAME]
    );

    if ((check.rowCount ?? 0) > 0) {
      console.log(
        `Migration "${MIGRATION_NAME}" already applied. Nothing to do.`
      );
      return;
    }

    // ── Step 3: Load the SQL file ─────────────────────────────────────────
    // __dirname resolves to this file's directory: src/db/migrations/
    const sqlPath = join(__dirname, `${MIGRATION_NAME}.sql`);
    const sql = readFileSync(sqlPath, 'utf-8');

    // Split SQL into individual statements using a comment-aware parser.
    // A naive split on ';' breaks when semicolons appear inside -- comments.
    // Each statement is sent individually so errors are attributed precisely.
    const statements = splitSqlStatements(sql);

    // ── Step 4: Apply all DDL inside a single transaction ────────────────
    // The INSERT into schema_migrations is the last statement in the
    // transaction. If anything before it fails, the whole transaction
    // rolls back and schema_migrations remains empty — correct retry.
    await client.query('BEGIN');
    try {
      for (const statement of statements) {
        await client.query(statement);
      }
      await client.query(
        'INSERT INTO schema_migrations (name) VALUES ($1)',
        [MIGRATION_NAME]
      );
      await client.query('COMMIT');
      console.log(`Migration "${MIGRATION_NAME}" applied successfully.`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  } finally {
    await client.end();
  }
}

main().catch((err: Error) => {
  console.error(`Migration failed: ${err.message}`);
  process.exit(1);
});
