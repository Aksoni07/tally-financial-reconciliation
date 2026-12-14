import { Pool, PoolClient } from 'pg';
import { RawStockItem } from '../tally/stock_parser';
import { upsertCompany } from './store';

export type StockExtractionStatus = 'PENDING' | 'OK' | 'ERROR';

export interface PendingStockExtractionParams {
  companyName: string;
  balanceFromDate: string;
  balanceToDate: string;
  stockItemRequest: string;
}

/** Upserts the company and inserts a PENDING stock_extractions row as two separate auto-committed statements. */
export async function createPendingStockExtraction(
  pool: Pool,
  params: PendingStockExtractionParams,
): Promise<number> {
  const companyId = await upsertCompany(pool, params.companyName);

  const result = await pool.query<{ id: number }>(
    `INSERT INTO stock_extractions
       (company_id, balance_from_date, balance_to_date, stock_item_request)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [companyId, params.balanceFromDate, params.balanceToDate, params.stockItemRequest],
  );

  return result.rows[0].id;
}

/** Bulk-inserts every stock item (UNNEST over parallel arrays), then marks the extraction OK — both inside one transaction. */
export async function finalizeStockExtraction(
  pool: Pool,
  extractionId: number,
  items: RawStockItem[],
  stockItemResponse: string,
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');

    if (items.length > 0) {
      await client.query(
        `INSERT INTO stock_items
           (extraction_id, guid, master_id, alter_id, name, raw_name,
            parent_stock_group_name, base_units,
            raw_opening_qty, raw_opening_value, opening_value,
            raw_closing_qty, raw_closing_value, closing_value)
         SELECT $1, * FROM UNNEST(
           $2::text[], $3::integer[], $4::integer[], $5::text[], $6::text[],
           $7::text[], $8::text[],
           $9::text[], $10::text[], $11::numeric[],
           $12::text[], $13::text[], $14::numeric[]
         )`,
        [
          extractionId,
          items.map((i) => i.guid),
          items.map((i) => i.masterId),
          items.map((i) => i.alterId),
          items.map((i) => i.name),
          items.map((i) => i.rawName),
          items.map((i) => i.rawParentName),
          items.map((i) => i.baseUnits),
          items.map((i) => i.rawOpeningQty),
          items.map((i) => i.rawOpeningValue),
          items.map((i) => i.openingValue),
          items.map((i) => i.rawClosingQty),
          items.map((i) => i.rawClosingValue),
          items.map((i) => i.closingValue),
        ],
      );
    }

    await client.query(
      `UPDATE stock_extractions
          SET status              = 'OK',
              stock_item_response = $2,
              item_count          = $3
        WHERE id = $1`,
      [extractionId, stockItemResponse, items.length],
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* intentionally silent */ }
    throw err;
  } finally {
    client.release();
  }
}

/** Plain auto-committed UPDATE, no transaction — called when extraction fails after the PENDING row exists. */
export async function failStockExtraction(
  pool: Pool,
  extractionId: number,
  errorMessage: string,
  stockItemResponse: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE stock_extractions
        SET status              = 'ERROR',
            error_message       = $2,
            stock_item_response = $3
      WHERE id = $1`,
    [extractionId, errorMessage, stockItemResponse],
  );
}

export interface StockItemRow {
  id: number;
  guid: string;
  name: string;
  parentStockGroupName: string;
  baseUnits: string | null;
  rawOpeningQty: string | null;
  openingValue: string | null;
  rawClosingQty: string | null;
  closingValue: string | null;
}

export interface StockExtractionDetail {
  id: number;
  companyName: string;
  balanceFromDate: string;
  balanceToDate: string;
  status: StockExtractionStatus;
  errorMessage: string | null;
  itemCount: number | null;
  items: StockItemRow[];
}

export async function getStockExtractionDetail(
  pool: Pool, extractionId: number,
): Promise<StockExtractionDetail | null> {
  const ext = await pool.query<{
    id: number; company_name: string; balance_from_date: string; balance_to_date: string;
    status: StockExtractionStatus; error_message: string | null; item_count: number | null;
  }>(
    `SELECT se.id, c.name AS company_name,
            se.balance_from_date::text AS balance_from_date, se.balance_to_date::text AS balance_to_date,
            se.status, se.error_message, se.item_count
       FROM stock_extractions se
       JOIN companies c ON c.id = se.company_id
      WHERE se.id = $1`,
    [extractionId],
  );
  if (ext.rows.length === 0) return null;
  const row = ext.rows[0];

  const items = await pool.query<{
    id: number; guid: string; name: string; parent_stock_group_name: string; base_units: string | null;
    raw_opening_qty: string | null; opening_value: string | null;
    raw_closing_qty: string | null; closing_value: string | null;
  }>(
    `SELECT id, guid, name, parent_stock_group_name, base_units,
            raw_opening_qty, opening_value::text AS opening_value,
            raw_closing_qty, closing_value::text AS closing_value
       FROM stock_items
      WHERE extraction_id = $1
      ORDER BY name`,
    [extractionId],
  );

  return {
    id: row.id,
    companyName: row.company_name,
    balanceFromDate: row.balance_from_date,
    balanceToDate: row.balance_to_date,
    status: row.status,
    errorMessage: row.error_message,
    itemCount: row.item_count,
    items: items.rows.map((r) => ({
      id: r.id, guid: r.guid, name: r.name, parentStockGroupName: r.parent_stock_group_name,
      baseUnits: r.base_units,
      rawOpeningQty: r.raw_opening_qty, openingValue: r.opening_value,
      rawClosingQty: r.raw_closing_qty, closingValue: r.closing_value,
    })),
  };
}

export interface FindStockExtractionParams {
  companyName: string;
  fromDate: string;
  toDate: string;
}

/** Newest OK stock extraction whose date window exactly matches the one requested — never a nearest/latest guess; null means not yet extracted. */
export async function findStockExtraction(
  pool: Pool, params: FindStockExtractionParams,
): Promise<{ id: number; itemCount: number | null } | null> {
  const result = await pool.query<{ id: number; item_count: number | null }>(
    `SELECT se.id, se.item_count
       FROM stock_extractions se
       JOIN companies c ON c.id = se.company_id
      WHERE c.tally_name        = $1
        AND se.balance_from_date = $2::date
        AND se.balance_to_date   = $3::date
        AND se.status            = 'OK'
      ORDER BY se.fetched_at DESC
      LIMIT 1`,
    [params.companyName, params.fromDate, params.toDate],
  );
  if (result.rows.length === 0) return null;
  return { id: result.rows[0].id, itemCount: result.rows[0].item_count };
}
