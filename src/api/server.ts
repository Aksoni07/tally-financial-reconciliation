import dotenv from 'dotenv';
import { pool } from '../db/connection';
import { createApp } from './app';

dotenv.config();

const port = parseInt(process.env.API_PORT ?? '4000', 10);
const corsOrigin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173';

const app = createApp({ pool, corsOrigin });

const server = app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
  console.log(`Allowing requests from ${corsOrigin}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
