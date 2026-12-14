import dotenv from 'dotenv';
import { buildReportRequest, buildCompanyListRequest } from './requests';
import { TallyConnectionError, TallyResponseError } from './types';

dotenv.config();

export interface FetchReportOptions {
  
  host?: string;
 
  port?: number;

  timeoutMs?: number;
  
  fetchFn?: typeof fetch;
}

export interface RawReportData {
  rawRequest: string;
  rawResponse: string;
}


export async function fetchRawReport(
  reportId: string,
  fromDate: string,
  toDate: string,
  options: FetchReportOptions = {},
): Promise<RawReportData> {
  return postRawRequest(buildReportRequest(reportId, fromDate, toDate), options);
}


export async function fetchCompanyList(
  options: FetchReportOptions = {},
): Promise<RawReportData> {
  return postRawRequest(buildCompanyListRequest(), options);
}


export async function postRawRequest(
  rawRequest: string,
  options: FetchReportOptions = {},
): Promise<RawReportData> {
  const host      = options.host      ?? process.env.TALLY_HOST ?? 'localhost';
  const port      = options.port      ?? parseInt(process.env.TALLY_PORT ?? '9000', 10);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const fetchFn   = options.fetchFn   ?? fetch;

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
