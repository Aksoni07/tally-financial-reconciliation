/**
 * Tally HTTP client.
 *
 * Sends an XML export request to TallyPrime's built-in HTTP server and
 * returns the raw request and response strings for storage and parsing.
 *
 * Injectable fetch
 * ────────────────
 * The `fetchFn` option accepts any function with the same signature as the
 * global `fetch`.  In production the global fetch is used (Node.js v18+).
 * In tests a mock is passed in — no network traffic, no Tally required.
 *
 * Timeout
 * ───────
 * An AbortController is created for every request.  If Tally does not
 * respond within `timeoutMs` (default 30 s) the controller aborts the
 * request and TallyConnectionError is thrown.
 */

import dotenv from 'dotenv';
import { buildReportRequest } from './requests';
import { TallyConnectionError, TallyResponseError } from './types';

dotenv.config();

export interface FetchReportOptions {
  /** Tally host. Defaults to TALLY_HOST env var, then 'localhost'. */
  host?: string;
  /** Tally port. Defaults to TALLY_PORT env var, then 9000. */
  port?: number;
  /** Request timeout in ms. Defaults to 30 000. */
  timeoutMs?: number;
  /** Injected fetch implementation. Defaults to global fetch. */
  fetchFn?: typeof fetch;
}

export interface RawReportData {
  rawRequest: string;
  rawResponse: string;
}

/**
 * POST an XML export request to Tally and return the raw request/response.
 *
 * @throws TallyConnectionError  Network failure, DNS error, or timeout.
 * @throws TallyResponseError    HTTP status outside 2xx range.
 */
export async function fetchRawReport(
  reportId: string,
  fromDate: string,
  toDate: string,
  options: FetchReportOptions = {},
): Promise<RawReportData> {
  const host      = options.host      ?? process.env.TALLY_HOST ?? 'localhost';
  const port      = options.port      ?? parseInt(process.env.TALLY_PORT ?? '9000', 10);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const fetchFn   = options.fetchFn   ?? fetch;

  const rawRequest = buildReportRequest(reportId, fromDate, toDate);
  const url        = `http://${host}:${port}`;

  const controller = new AbortController();
  const timer      = setTimeout(() => controller.abort(), timeoutMs);

  let rawResponse: string;

  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml' },
      body: rawRequest,
      signal: controller.signal,
    });

    rawResponse = await response.text();

    if (!response.ok) {
      throw new TallyResponseError(
        `Tally returned HTTP ${response.status} ${response.statusText}`,
      );
    }
  } catch (err) {
    if (err instanceof TallyResponseError) {
      throw err;
    }

    if (err instanceof Error && err.name === 'AbortError') {
      throw new TallyConnectionError(
        `Tally request timed out after ${timeoutMs} ms`,
        err,
      );
    }

    throw new TallyConnectionError(
      `Failed to connect to Tally at ${url}: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  } finally {
    clearTimeout(timer);
  }

  return { rawRequest, rawResponse };
}
