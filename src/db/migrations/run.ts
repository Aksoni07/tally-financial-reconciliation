import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

export function listMigrations(dir: string = __dirname): string[] {
  return readdirSync(dir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .map((f) => f.slice(0, -'.sql'.length))
    .sort();
}

/** Ignores semicolons inside `--` comments or dollar-quoted strings ($$...$$ / $tag$...$tag$) so each statement can be sent individually. */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  let dollarTag: string | null = null;

  while (i < sql.length) {
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
      } else {
        current += sql[i++];
      }
    } else if (sql[i] === '-' && sql[i + 1] === '-') {
      // kept in the statement text — Postgres tolerates a trailing comment
      while (i < sql.length && sql[i] !== '\n') {
        current += sql[i++];
      }
    } else if (sql[i] === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) {
        dollarTag = m[0];
        current += dollarTag;
        i += dollarTag.length;
      } else {
        current += sql[i++];
      }
    } else if (sql[i] === ';') {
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

  const trimmed = current.trim();
  if (isExecutable(trimmed)) {
    statements.push(trimmed);
  }

  return statements;
}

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
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       TEXT        PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    for (const name of listMigrations()) {
      const check = await client.query<{ exists: boolean }>(
        'SELECT 1 AS exists FROM schema_migrations WHERE name = $1',
        [name]
      );

      if ((check.rowCount ?? 0) > 0) {
        console.log(`Migration "${name}" already applied. Nothing to do.`);
        continue;
      }

      const sql = readFileSync(join(__dirname, `${name}.sql`), 'utf-8');

      // sent individually so a failing statement's error is attributed precisely
      const statements = splitSqlStatements(sql);

      await client.query('BEGIN');
      try {
        for (const statement of statements) {
          await client.query(statement);
        }
        await client.query(
          'INSERT INTO schema_migrations (name) VALUES ($1)',
          [name]
        );
        await client.query('COMMIT');
        console.log(`Migration "${name}" applied successfully.`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err: Error) => {
    console.error(`Migration failed: ${err.message}`);
    process.exit(1);
  });
}
