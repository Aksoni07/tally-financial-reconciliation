import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Reads a required environment variable. Throws a clear error at startup
 * rather than failing silently with an undefined value later.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '' || value === 'FILL_THIS_IN') {
    throw new Error(
      `Missing required environment variable: ${name}\n` +
      `Edit .env and set ${name} to the correct value.`
    );
  }
  return value;
}

/**
 * Shared connection pool for all application queries.
 *
 * pg returns NUMERIC columns as strings, which is correct for financial data.
 * Never assign a NUMERIC column to a JavaScript number — use the string
 * directly for comparisons and display.
 */
export const pool = new Pool({
  host:     requireEnv('DB_HOST'),
  port:     parseInt(requireEnv('DB_PORT'), 10),
  database: requireEnv('DB_NAME'),
  user:     requireEnv('DB_USER'),
  password: requireEnv('DB_PASSWORD'),
});

/**
 * Gracefully close all pool connections. Call this at process exit.
 */
export async function disconnect(): Promise<void> {
  await pool.end();
}
