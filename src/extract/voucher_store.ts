import { Pool, PoolClient } from 'pg';
import { RawVoucher } from '../tally/voucher_parser';
import { upsertCompany } from './store';
import { VoucherPeriodEvidence } from './voucher_classify';

export interface VoucherExtractionParams {
  companyName:         string;
  /** YYYY-MM-DD, the range that was REQUESTED. */
  fromDate:            string;
  toDate:              string;
  rawRequest:          string;
  voucherTypesRequest: string;
}

export interface ClassifiedVoucher extends RawVoucher {
  parentType:       string | null;
  affectsAccounts:  boolean | null;
  inRequestedRange: boolean;
  entriesBalance:   boolean;
}

export interface VoucherOutcome {
  status:                'OK' | 'NO_DATA';
  vouchers:              ClassifiedVoucher[];
  rawResponse:           string;
  voucherTypesResponse:  string;
  evidence:              VoucherPeriodEvidence;
}

// Vouchers dedupe only within an extraction (UNIQUE (extraction_id, guid)); overlapping extractions can share a guid, so there's no company-wide listing here.

export interface VoucherExtractionSummary {
  id: number;
  companyName: string;
  fromDate: string;
  toDate: string;
  fetchedAt: string;
  status: 'PENDING' | 'OK' | 'NO_DATA' | 'ERROR';
  voucherCount: number | null;
  periodCheck: 'WIDER_THAN_REQUESTED' | 'ALL_WITHIN_REQUESTED' | 'EMPTY' | null;
}

export interface VoucherExtractionDetail extends VoucherExtractionSummary {
  periodNote: string | null;
  observedFromDate: string | null;
  observedToDate: string | null;
  errorMessage: string | null;
  /** Distinct voucher_type values present, for a filter dropdown. */
  voucherTypes: string[];
}

export interface VoucherListFilters {
  voucherType?: string;
  /** Matched against voucher number, narration, and ledger entry names (ILIKE). */
  search?: string;
}

export interface VoucherSummary {
  id: number;
  voucherDate: string;
  voucherType: string;
  voucherNumber: string | null;
  narration: string | null;
  isCancelled: boolean;
  isOptional: boolean;
  affectsAccounts: boolean | null;
  entriesBalance: boolean;
  entryCount: number;
  /** Exact NUMERIC sum of this voucher's negative (debit) entries, via SQL SUM — never JS arithmetic. Null if none. */
  debitTotal: string | null;
  /** Exact NUMERIC sum of this voucher's positive (credit) entries. Null if none. */
  creditTotal: string | null;
}

export interface VoucherLedgerEntryRow {
  entryOrder: number;
  ledgerName: string;
  rawLedgerName: string;
  rawAmount: string | null;
  amount: string | null;
  isDeemedPositive: boolean | null;
  matchStatus: 'NOT_ATTEMPTED' | 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';
  matchNote: string | null;
  chartLedgerId: number | null;
  /** Only set when matchStatus === 'MATCHED' — the resolved chart ledger's own name. */
  chartLedgerName: string | null;
  matchedChartExtractionId: number | null;
  chartMatches: {
    chartExtractionId: number;
    matchStatus: 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';
    matchNote: string;
    chartLedgerId: number | null;
    chartLedgerName: string | null;
  }[];
}

/** From voucher_inventory_entries — stock item allocations, display-only (never part of any balance/reconciliation check). */
export interface VoucherInventoryEntryRow {
  entryOrder: number;
  stockItemName: string;
  rawStockItemName: string;
  rate: string | null;
  rawAmount: string | null;
  amount: string | null;
  actualQty: string | null;
  billedQty: string | null;
  discountPercent: string | null;
  isDeemedPositive: boolean | null;
}

export interface VoucherDetail {
  id: number;
  extractionId: number;
  companyName: string;
  voucherDate: string;
  voucherType: string;
  parentType: string | null;
  voucherNumber: string | null;
  narration: string | null;
  isCancelled: boolean;
  isOptional: boolean;
  affectsAccounts: boolean | null;
  inRequestedRange: boolean;
  entriesBalance: boolean;
  entries: VoucherLedgerEntryRow[];
  inventoryEntries: VoucherInventoryEntryRow[];
}

function extractionSummaryFromRow(r: {
  id: number; company_name: string; from_date: string; to_date: string;
  fetched_at: string; status: VoucherExtractionSummary['status'];
  voucher_count: number | null; period_check: VoucherExtractionSummary['periodCheck'];
}): VoucherExtractionSummary {
  return {
    id: r.id,
    companyName: r.company_name,
    fromDate: r.from_date,
    toDate: r.to_date,
    fetchedAt: r.fetched_at,
    status: r.status,
    voucherCount: r.voucher_count,
    periodCheck: r.period_check,
  };
}

/** "Covers," not "exactly matches" — a wider extraction is valid evidence for a narrower period. */
export async function findCoveringVoucherExtraction(
  pool: Pool,
  companyName: string,
  fromDate: string,
  toDate: string,
): Promise<{ id: number; periodCheck: string | null } | null> {
  const vx = await pool.query<{ id: number; period_check: string | null }>(
    `SELECT vx.id, vx.period_check
       FROM voucher_extractions vx
       JOIN companies c ON c.id = vx.company_id
      WHERE c.tally_name = $1 AND vx.status = 'OK'
        AND vx.from_date <= $2 AND vx.to_date >= $3
      ORDER BY vx.fetched_at DESC, vx.id DESC
      LIMIT 1`,
    [companyName, fromDate, toDate],
  );
  if (vx.rows.length === 0) return null;
  return { id: vx.rows[0].id, periodCheck: vx.rows[0].period_check };
}

export async function listVoucherExtractions(
  pool: Pool,
  filters: { companyName?: string } = {},
  limit = 20,
  offset = 0,
): Promise<{ extractions: VoucherExtractionSummary[]; total: number }> {
  const where = filters.companyName ? 'WHERE c.tally_name = $1' : '';
  const values = filters.companyName ? [filters.companyName] : [];

  const countResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count
       FROM voucher_extractions vx
       JOIN companies c ON c.id = vx.company_id
      ${where}`,
    values,
  );

  const listValues = [...values, limit, offset];
  const result = await pool.query<{
    id: number; company_name: string; from_date: string; to_date: string;
    fetched_at: string; status: VoucherExtractionSummary['status'];
    voucher_count: number | null; period_check: VoucherExtractionSummary['periodCheck'];
  }>(
    `SELECT vx.id, c.name AS company_name,
            vx.from_date::text AS from_date, vx.to_date::text AS to_date,
            vx.fetched_at::text AS fetched_at, vx.status, vx.voucher_count, vx.period_check
       FROM voucher_extractions vx
       JOIN companies c ON c.id = vx.company_id
      ${where}
      ORDER BY vx.fetched_at DESC
      LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return { extractions: result.rows.map(extractionSummaryFromRow), total: parseInt(countResult.rows[0].count, 10) };
}

export async function getVoucherExtractionById(
  pool: Pool,
  extractionId: number,
): Promise<VoucherExtractionDetail | null> {
  const result = await pool.query<{
    id: number; company_name: string; from_date: string; to_date: string;
    fetched_at: string; status: VoucherExtractionSummary['status'];
    voucher_count: number | null; period_check: VoucherExtractionSummary['periodCheck'];
    period_note: string | null; observed_from_date: string | null; observed_to_date: string | null;
    error_message: string | null;
  }>(
    `SELECT vx.id, c.name AS company_name,
            vx.from_date::text AS from_date, vx.to_date::text AS to_date,
            vx.fetched_at::text AS fetched_at, vx.status, vx.voucher_count, vx.period_check,
            vx.period_note, vx.observed_from_date::text AS observed_from_date,
            vx.observed_to_date::text AS observed_to_date, vx.error_message
       FROM voucher_extractions vx
       JOIN companies c ON c.id = vx.company_id
      WHERE vx.id = $1`,
    [extractionId],
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];

  const types = await pool.query<{ voucher_type: string }>(
    `SELECT DISTINCT voucher_type FROM vouchers WHERE extraction_id = $1 ORDER BY voucher_type`,
    [extractionId],
  );

  return {
    ...extractionSummaryFromRow(row),
    periodNote: row.period_note,
    observedFromDate: row.observed_from_date,
    observedToDate: row.observed_to_date,
    errorMessage: row.error_message,
    voucherTypes: types.rows.map((t) => t.voucher_type),
  };
}

/** debitTotal/creditTotal are SQL SUM(...) aggregates, never computed in JS; a voucher with none of a given sign gets null, not 0. */
export async function listVouchers(
  pool: Pool,
  extractionId: number,
  filters: VoucherListFilters = {},
  limit = 20,
  offset = 0,
): Promise<{ vouchers: VoucherSummary[]; total: number }> {
  const conditions: string[] = ['v.extraction_id = $1'];
  const values: unknown[] = [extractionId];

  if (filters.voucherType) {
    values.push(filters.voucherType);
    conditions.push(`v.voucher_type = $${values.length}`);
  }
  if (filters.search) {
    values.push(`%${filters.search}%`);
    const p = `$${values.length}`;
    conditions.push(
      `(v.voucher_number ILIKE ${p} OR v.narration ILIKE ${p} OR ` +
      `EXISTS (SELECT 1 FROM voucher_ledger_entries e WHERE e.voucher_id = v.id AND e.ledger_name ILIKE ${p}))`,
    );
  }
  const where = `WHERE ${conditions.join(' AND ')}`;

  const countResult = await pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM vouchers v ${where}`,
    values,
  );

  const listValues = [...values, limit, offset];
  const result = await pool.query<{
    id: number; voucher_date: string; voucher_type: string; voucher_number: string | null;
    narration: string | null; is_cancelled: boolean; is_optional: boolean;
    affects_accounts: boolean | null; entries_balance: boolean;
    entry_count: string | null; debit_total: string | null; credit_total: string | null;
  }>(
    `SELECT v.id, v.voucher_date::text AS voucher_date, v.voucher_type, v.voucher_number,
            v.narration, v.is_cancelled, v.is_optional, v.affects_accounts, v.entries_balance,
            a.entry_count::text AS entry_count, a.debit_total, a.credit_total
       FROM vouchers v
       LEFT JOIN (
         SELECT voucher_id,
                COUNT(*) AS entry_count,
                SUM(amount) FILTER (WHERE amount < 0)::text AS debit_total,
                SUM(amount) FILTER (WHERE amount > 0)::text AS credit_total
           FROM voucher_ledger_entries
          GROUP BY voucher_id
       ) a ON a.voucher_id = v.id
      ${where}
      ORDER BY v.voucher_date DESC, v.id DESC
      LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    vouchers: result.rows.map((r) => ({
      id: r.id,
      voucherDate: r.voucher_date,
      voucherType: r.voucher_type,
      voucherNumber: r.voucher_number,
      narration: r.narration,
      isCancelled: r.is_cancelled,
      isOptional: r.is_optional,
      affectsAccounts: r.affects_accounts,
      entriesBalance: r.entries_balance,
      entryCount: r.entry_count !== null ? parseInt(r.entry_count, 10) : 0,
      debitTotal: r.debit_total,
      creditTotal: r.credit_total,
    })),
    total: parseInt(countResult.rows[0].count, 10),
  };
}

/** Company ownership is enforced structurally by requiring both ids to match in the WHERE clause, not by a separate name comparison. */
export async function getVoucherById(
  pool: Pool,
  extractionId: number,
  voucherId: number,
): Promise<VoucherDetail | null> {
  const result = await pool.query<{
    id: number; extraction_id: number; company_name: string; voucher_date: string;
    voucher_type: string; parent_type: string | null; voucher_number: string | null;
    narration: string | null; is_cancelled: boolean; is_optional: boolean;
    affects_accounts: boolean | null; in_requested_range: boolean; entries_balance: boolean;
  }>(
    `SELECT v.id, v.extraction_id, c.name AS company_name, v.voucher_date::text AS voucher_date,
            v.voucher_type, v.parent_type, v.voucher_number, v.narration,
            v.is_cancelled, v.is_optional, v.affects_accounts, v.in_requested_range, v.entries_balance
       FROM vouchers v
       JOIN voucher_extractions vx ON vx.id = v.extraction_id
       JOIN companies c ON c.id = vx.company_id
      WHERE v.id = $1 AND v.extraction_id = $2`,
    [voucherId, extractionId],
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];

  const entries = await pool.query<{
    entry_order: number; ledger_name: string; raw_ledger_name: string;
    raw_amount: string | null; amount: string | null; is_deemed_positive: boolean | null;
    match_status: VoucherLedgerEntryRow['matchStatus']; match_note: string | null;
    chart_ledger_id: number | null; chart_ledger_name: string | null;
    matched_chart_extraction_id: number | null;
    chart_matches: VoucherLedgerEntryRow['chartMatches'] | null;
  }>(
    `SELECT e.entry_order, e.ledger_name, e.raw_ledger_name, e.raw_amount, e.amount::text AS amount,
            e.is_deemed_positive, e.match_status, e.match_note, e.chart_ledger_id,
            cl.name AS chart_ledger_name, e.matched_chart_extraction_id,
            COALESCE(matches.chart_matches, '[]'::json) AS chart_matches
       FROM voucher_ledger_entries e
       LEFT JOIN chart_ledgers cl ON cl.id = e.chart_ledger_id
       LEFT JOIN LATERAL (
         SELECT json_agg(
                  json_build_object(
                    'chartExtractionId', m.chart_extraction_id,
                    'matchStatus', m.match_status,
                    'matchNote', m.match_note,
                    'chartLedgerId', m.chart_ledger_id,
                    'chartLedgerName', matched_ledger.name
                  )
                  ORDER BY m.chart_extraction_id
                ) AS chart_matches
           FROM voucher_entry_chart_matches m
           LEFT JOIN chart_ledgers matched_ledger ON matched_ledger.id = m.chart_ledger_id
          WHERE m.voucher_ledger_entry_id = e.id
       ) matches ON TRUE
      WHERE e.voucher_id = $1
      ORDER BY e.entry_order`,
    [voucherId],
  );

  const inventoryEntries = await pool.query<{
    entry_order: number; stock_item_name: string; raw_stock_item_name: string;
    rate: string | null; raw_amount: string | null; amount: string | null;
    actual_qty: string | null; billed_qty: string | null; discount_percent: string | null;
    is_deemed_positive: boolean | null;
  }>(
    `SELECT entry_order, stock_item_name, raw_stock_item_name, rate,
            raw_amount, amount::text AS amount, actual_qty, billed_qty, discount_percent,
            is_deemed_positive
       FROM voucher_inventory_entries
      WHERE voucher_id = $1
      ORDER BY entry_order`,
    [voucherId],
  );

  return {
    id: row.id,
    extractionId: row.extraction_id,
    companyName: row.company_name,
    voucherDate: row.voucher_date,
    voucherType: row.voucher_type,
    parentType: row.parent_type,
    voucherNumber: row.voucher_number,
    narration: row.narration,
    isCancelled: row.is_cancelled,
    isOptional: row.is_optional,
    affectsAccounts: row.affects_accounts,
    inRequestedRange: row.in_requested_range,
    entriesBalance: row.entries_balance,
    entries: entries.rows.map((e) => ({
      entryOrder: e.entry_order,
      ledgerName: e.ledger_name,
      rawLedgerName: e.raw_ledger_name,
      rawAmount: e.raw_amount,
      amount: e.amount,
      isDeemedPositive: e.is_deemed_positive,
      matchStatus: e.match_status,
      matchNote: e.match_note,
      chartLedgerId: e.chart_ledger_id,
      chartLedgerName: e.chart_ledger_name,
      matchedChartExtractionId: e.matched_chart_extraction_id,
      chartMatches: e.chart_matches ?? [],
    })),
    inventoryEntries: inventoryEntries.rows.map((e) => ({
      entryOrder: e.entry_order,
      stockItemName: e.stock_item_name,
      rawStockItemName: e.raw_stock_item_name,
      rate: e.rate,
      rawAmount: e.raw_amount,
      amount: e.amount,
      actualQty: e.actual_qty,
      billedQty: e.billed_qty,
      discountPercent: e.discount_percent,
      isDeemedPositive: e.is_deemed_positive,
    })),
  };
}

export async function createPendingVoucherExtraction(
  pool: Pool,
  p: VoucherExtractionParams,
): Promise<number> {
  const companyId = await upsertCompany(pool, p.companyName);
  const r = await pool.query<{ id: number }>(
    `INSERT INTO voucher_extractions
       (company_id, from_date, to_date, raw_request, voucher_types_request)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [companyId, p.fromDate, p.toDate, p.rawRequest, p.voucherTypesRequest],
  );
  return r.rows[0].id;
}

/** Keyed by guid from RETURNING, not row order — UNNEST doesn't guarantee the output order matches input. */
async function insertVouchers(
  client: PoolClient, extractionId: number, vouchers: ClassifiedVoucher[],
): Promise<Map<string, number>> {
  const result = await client.query<{ id: number; guid: string }>(
    `INSERT INTO vouchers
       (extraction_id, guid, master_id, voucher_date, voucher_type,
        parent_type, voucher_number, narration, is_cancelled, is_optional,
        affects_accounts, in_requested_range, entries_balance)
     SELECT $1, * FROM UNNEST(
       $2::text[], $3::text[], $4::date[], $5::text[],
       $6::text[], $7::text[], $8::text[], $9::boolean[], $10::boolean[],
       $11::boolean[], $12::boolean[], $13::boolean[]
     )
     RETURNING id, guid`,
    [
      extractionId,
      vouchers.map((v) => v.guid),
      vouchers.map((v) => v.masterId),
      vouchers.map((v) => v.date),
      vouchers.map((v) => v.voucherType),
      vouchers.map((v) => v.parentType),
      vouchers.map((v) => v.voucherNumber),
      vouchers.map((v) => v.narration),
      vouchers.map((v) => v.isCancelled),
      vouchers.map((v) => v.isOptional),
      vouchers.map((v) => v.affectsAccounts),
      vouchers.map((v) => v.inRequestedRange),
      vouchers.map((v) => v.entriesBalance),
    ],
  );
  const voucherIdByGuid = new Map<string, number>();
  for (const row of result.rows) voucherIdByGuid.set(row.guid, row.id);
  return voucherIdByGuid;
}

async function insertLedgerEntries(
  client: PoolClient, vouchers: ClassifiedVoucher[], voucherIdByGuid: Map<string, number>,
): Promise<void> {
  const voucherIds: number[] = [];
  const entryOrders: number[] = [];
  const ledgerNames: string[] = [];
  const rawLedgerNames: string[] = [];
  const rawAmounts: (string | null)[] = [];
  const amounts: (string | null)[] = [];
  const deemedPositives: (boolean | null)[] = [];

  for (const v of vouchers) {
    const voucherId = voucherIdByGuid.get(v.guid)!;
    for (const e of v.entries) {
      voucherIds.push(voucherId);
      entryOrders.push(e.entryOrder);
      ledgerNames.push(e.ledgerName);
      rawLedgerNames.push(e.rawLedgerName);
      rawAmounts.push(e.rawAmount);
      amounts.push(e.baseAmount);
      deemedPositives.push(e.isDeemedPositive);
    }
  }
  if (voucherIds.length === 0) return;

  await client.query(
    `INSERT INTO voucher_ledger_entries
       (voucher_id, entry_order, ledger_name, raw_ledger_name,
        raw_amount, amount, is_deemed_positive)
     SELECT * FROM UNNEST(
       $1::integer[], $2::integer[], $3::text[], $4::text[],
       $5::text[], $6::numeric[], $7::boolean[]
     )`,
    [voucherIds, entryOrders, ledgerNames, rawLedgerNames, rawAmounts, amounts, deemedPositives],
  );
}

async function insertInventoryEntries(
  client: PoolClient, vouchers: ClassifiedVoucher[], voucherIdByGuid: Map<string, number>,
): Promise<void> {
  const voucherIds: number[] = [];
  const entryOrders: number[] = [];
  const stockItemNames: string[] = [];
  const rawStockItemNames: string[] = [];
  const rates: (string | null)[] = [];
  const rawAmounts: (string | null)[] = [];
  const amounts: (string | null)[] = [];
  const actualQtys: (string | null)[] = [];
  const billedQtys: (string | null)[] = [];
  const discountPercents: (string | null)[] = [];
  const deemedPositives: (boolean | null)[] = [];

  for (const v of vouchers) {
    const voucherId = voucherIdByGuid.get(v.guid)!;
    for (const e of v.inventoryEntries) {
      voucherIds.push(voucherId);
      entryOrders.push(e.entryOrder);
      stockItemNames.push(e.stockItemName);
      rawStockItemNames.push(e.rawStockItemName);
      rates.push(e.rate);
      rawAmounts.push(e.rawAmount);
      amounts.push(e.baseAmount);
      actualQtys.push(e.actualQty);
      billedQtys.push(e.billedQty);
      discountPercents.push(e.discountPercent);
      deemedPositives.push(e.isDeemedPositive);
    }
  }
  if (voucherIds.length === 0) return;

  await client.query(
    `INSERT INTO voucher_inventory_entries
       (voucher_id, entry_order, stock_item_name, raw_stock_item_name,
        rate, raw_amount, amount, actual_qty, billed_qty, discount_percent, is_deemed_positive)
     SELECT * FROM UNNEST(
       $1::integer[], $2::integer[], $3::text[], $4::text[],
       $5::text[], $6::text[], $7::numeric[], $8::text[], $9::text[], $10::text[], $11::boolean[]
     )`,
    [
      voucherIds, entryOrders, stockItemNames, rawStockItemNames,
      rates, rawAmounts, amounts, actualQtys, billedQtys, discountPercents, deemedPositives,
    ],
  );
}

export async function finalizeVoucherExtraction(
  pool: Pool,
  extractionId: number,
  o: VoucherOutcome,
): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');

    if (o.vouchers.length > 0) {
      const voucherIdByGuid = await insertVouchers(client, extractionId, o.vouchers);
      await insertLedgerEntries(client, o.vouchers, voucherIdByGuid);
      await insertInventoryEntries(client, o.vouchers, voucherIdByGuid);
    }

    await client.query(
      `UPDATE voucher_extractions
          SET status                 = $2,
              raw_response           = $3,
              voucher_types_response = $4,
              voucher_count          = $5,
              in_range_count         = $6,
              observed_from_date     = $7,
              observed_to_date       = $8,
              period_check           = $9,
              period_note            = $10
        WHERE id = $1`,
      [
        extractionId, o.status, o.rawResponse, o.voucherTypesResponse,
        o.evidence.total, o.evidence.inRange,
        o.evidence.observedFrom, o.evidence.observedTo,
        o.evidence.periodCheck, o.evidence.periodNote,
      ],
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* keep the original error */ }
    throw err;
  } finally {
    client.release();
  }
}

export async function failVoucherExtraction(
  pool: Pool,
  extractionId: number,
  errorMessage: string,
  rawResponse: string | null,
  voucherTypesResponse: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE voucher_extractions
        SET status                 = 'ERROR',
            error_message          = $2,
            raw_response           = $3,
            voucher_types_response = $4
      WHERE id = $1`,
    [extractionId, errorMessage, rawResponse, voucherTypesResponse],
  );
}
