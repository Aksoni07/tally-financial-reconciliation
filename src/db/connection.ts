import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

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

// pg returns NUMERIC columns as strings — never assign one to a JS number, use the string directly
export const pool = new Pool({
  host:     requireEnv('DB_HOST'),
  port:     parseInt(requireEnv('DB_PORT'), 10),
  database: requireEnv('DB_NAME'),
  user:     requireEnv('DB_USER'),
  password: requireEnv('DB_PASSWORD'),
});

export async function disconnect(): Promise<void> {
  await pool.end();
}
