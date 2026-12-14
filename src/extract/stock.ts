import { Pool } from 'pg';
import { postRawRequest, FetchReportOptions } from '../tally/client';
import { buildStockItemCollectionRequest } from '../tally/requests';
import { parseStockItems } from '../tally/stock_parser';
import { BalanceWindow } from './chart';
import {
  createPendingStockExtraction,
  finalizeStockExtraction,
  failStockExtraction,
} from './stock_store';

export interface ExtractStockItemsOptions {
  companyName: string;
  balanceWindow: BalanceWindow;
  pool: Pool;
  fetchOptions?: FetchReportOptions;
}

export interface StockExtractionResult {
  extractionId: number;
  status: 'OK';
  itemCount: number;
}

/** Pending row first, then fetch/parse/finalize; any failure is recorded via failStockExtraction before rethrowing. Standalone — not part of the report-extraction pipeline. */
export async function extractStockItems(
  opts: ExtractStockItemsOptions,
): Promise<StockExtractionResult> {
  const { companyName, balanceWindow, pool, fetchOptions } = opts;

  const stockItemRequest = buildStockItemCollectionRequest(
    balanceWindow.fromDateTally, balanceWindow.toDateTally, companyName,
  );

  const extractionId = await createPendingStockExtraction(pool, {
    companyName,
    balanceFromDate: balanceWindow.fromDate,
    balanceToDate: balanceWindow.toDate,
    stockItemRequest,
  });

  let stockItemResponse: string | null = null;

  try {
    const raw = await postRawRequest(stockItemRequest, fetchOptions ?? {});
    stockItemResponse = raw.rawResponse;
    const items = parseStockItems(stockItemResponse);

    await finalizeStockExtraction(pool, extractionId, items, stockItemResponse);

    return {
      extractionId,
      status: 'OK',
      itemCount: items.length,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failStockExtraction(pool, extractionId, message, stockItemResponse);
    throw err;
  }
}
