import { Pool } from 'pg';
import { ReportType } from '../extract/store';

export interface StoredLine {
  lineOrder:    number;
  lineLabel:    string;
  isGroupTotal: boolean;
  amountField:  string;
  rawAmount:    string | null;
  amount:       string | null;
  guid?:        string | null;
}

export class SnapshotNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotNotFoundError';
    Object.setPrototypeOf(this, SnapshotNotFoundError.prototype);
  }
}

export async function loadSnapshot(
  pool: Pool,
  companyName: string,
  reportType: ReportType,
  fromDate: string,
  toDate: string,
): Promise<{
  snapshotId:   number;
  periodLabel:  string | null;
  /** The request stored at extraction time, re-sent verbatim by validation. */
  rawRequest:   string | null;
}> {
  const result = await pool.query<{
    id: number;
    period_label: string | null;
    raw_request: string | null;
  }>(
    `SELECT rs.id, rs.period_label, rs.raw_request
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      WHERE c.tally_name = $1
        AND rs.report_type = $2
        AND rs.from_date   = $3
        AND rs.to_date     = $4
        AND rs.status      = 'OK'
      ORDER BY rs.fetched_at DESC
      LIMIT 1`,
    [companyName, reportType, fromDate, toDate],
  );

  if (result.rows.length === 0) {
    const latest = await pool.query<{ id: number; status: string }>(
      `SELECT rs.id, rs.status
         FROM report_snapshots rs
         JOIN companies c ON c.id = rs.company_id
        WHERE c.tally_name = $1
          AND rs.report_type = $2
          AND rs.from_date   = $3
          AND rs.to_date     = $4
        ORDER BY rs.fetched_at DESC
        LIMIT 1`,
      [companyName, reportType, fromDate, toDate],
    );
    const l = latest.rows[0];
    const why = l
      ? ` The latest attempt, snapshot #${l.id}, has status ${l.status}` +
        (l.status === 'NO_DATA'
          ? ' (Tally returned only blank amounts) and cannot be validated.'
          : ' and cannot be validated.')
      : '';
    throw new SnapshotNotFoundError(
      `No OK snapshot found for company "${companyName}", ` +
      `report type ${reportType}, period ${fromDate} to ${toDate}.` + why,
    );
  }

  const row = result.rows[0];
  return {
    snapshotId:   row.id,
    periodLabel:  row.period_label,
    rawRequest:   row.raw_request ?? null,
  };
}

/** Loads the exact snapshot by id, never re-resolved by company/dates. */
export async function loadSnapshotById(
  pool: Pool,
  snapshotId: number,
): Promise<{
  snapshotId:   number;
  companyName:  string;
  reportType:   ReportType;
  fromDate:     string;
  toDate:       string;
  rawRequest:   string | null;
}> {
  const result = await pool.query<{
    id: number;
    company_name: string;
    report_type: ReportType;
    from_date: string;
    to_date: string;
    status: string;
    raw_request: string | null;
  }>(
    `SELECT rs.id, c.name AS company_name, rs.report_type,
            rs.from_date::text AS from_date, rs.to_date::text AS to_date,
            rs.status, rs.raw_request
       FROM report_snapshots rs
       JOIN companies c ON c.id = rs.company_id
      WHERE rs.id = $1`,
    [snapshotId],
  );

  if (result.rows.length === 0) {
    throw new SnapshotNotFoundError(`No snapshot found with id ${snapshotId}.`);
  }

  const row = result.rows[0];
  if (row.status !== 'OK') {
    throw new SnapshotNotFoundError(
      `Snapshot #${snapshotId} has status ${row.status} and cannot be validated. ` +
      'Only a snapshot with status OK (figures actually stored) can be validated.',
    );
  }

  return {
    snapshotId:   row.id,
    companyName:  row.company_name,
    reportType:   row.report_type,
    fromDate:     row.from_date,
    toDate:       row.to_date,
    rawRequest:   row.raw_request ?? null,
  };
}

export async function loadSnapshotLines(
  pool: Pool,
  snapshotId: number,
): Promise<StoredLine[]> {
  const result = await pool.query<{
    line_order:     number;
    line_label:     string;
    is_group_total: boolean;
    amount_field:   string;
    raw_amount:     string | null;
    amount:         string | null;
    chart_guid:     string | null;
  }>(
    `SELECT rl.line_order,
            rl.line_label,
            rl.is_group_total,
            rl.amount_field,
            rl.raw_amount,
            rl.amount::text AS amount,
            cg.guid AS chart_guid
       FROM report_lines rl
       LEFT JOIN chart_groups cg ON cg.id = rl.chart_group_id
      WHERE rl.snapshot_id = $1
      ORDER BY rl.line_order`,
    [snapshotId],
  );

  return result.rows.map((r) => ({
    lineOrder:    r.line_order,
    lineLabel:    r.line_label,
    isGroupTotal: r.is_group_total,
    amountField:  r.amount_field,
    rawAmount:    r.raw_amount,
    amount:       r.amount,
    guid:         r.chart_guid ?? null,
  }));
}

/** Empty for a snapshot extracted without detail. */
export async function loadSnapshotDetails(
  pool: Pool,
  snapshotId: number,
): Promise<StoredDetailLine[]> {
  const result = await pool.query<{
    detail_order: number; parent_line_order: number; parent_label: string;
    line_label: string; raw_label: string; amount_field: string;
    raw_amount: string | null; amount: string | null;
    chart_ledger_guid: string | null; chart_group_guid: string | null;
  }>(
    `SELECT rd.detail_order, rd.parent_line_order, rd.parent_label, rd.line_label,
            rd.raw_label, rd.amount_field, rd.raw_amount, rd.amount::text AS amount,
            cl.guid AS chart_ledger_guid,
            cg.guid AS chart_group_guid
       FROM report_detail_lines rd
       LEFT JOIN chart_ledgers cl ON cl.id = rd.chart_ledger_id
       LEFT JOIN chart_groups  cg ON cg.id = rd.chart_group_id
      WHERE rd.snapshot_id = $1
      ORDER BY rd.detail_order`,
    [snapshotId],
  );
  return result.rows.map((r) => ({
    detailOrder:     r.detail_order,
    parentLineOrder: r.parent_line_order,
    parentLabel:     r.parent_label,
    lineLabel:       r.line_label,
    rawLabel:        r.raw_label,
    amountField:     r.amount_field,
    rawAmount:       r.raw_amount,
    amount:          r.amount,
    guid:            r.chart_ledger_guid ?? r.chart_group_guid ?? null,
  }));
}

export interface StoredDetailLine {
  detailOrder:     number;
  parentLineOrder: number;
  parentLabel:     string;
  lineLabel:       string;
  rawLabel:        string;
  amountField:     string;
  rawAmount:       string | null;
  amount:          string | null;
  guid?:           string | null;
}

export interface LinkedChartWindow {
  chartExtractionId: number;
  balanceFromDate:   string | null;
  balanceToDate:     string | null;
}

export async function loadLinkedChartWindow(pool: Pool, snapshotId: number): Promise<LinkedChartWindow | null> {
  const result = await pool.query<{
    id: number; balance_from_date: string | null; balance_to_date: string | null;
  }>(
    `SELECT ce.id, ce.balance_from_date::text AS balance_from_date, ce.balance_to_date::text AS balance_to_date
       FROM report_snapshots rs
       JOIN chart_extractions ce ON ce.id = rs.chart_extraction_id
      WHERE rs.id = $1`,
    [snapshotId],
  );
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return { chartExtractionId: row.id, balanceFromDate: row.balance_from_date, balanceToDate: row.balance_to_date };
}

export interface MatchedGroupLedger {
  id:             number;
  guid:           string;
  name:           string;
  closingBalance: string | null;
}

export async function loadMatchedGroupLedgers(pool: Pool, snapshotId: number): Promise<Map<string, MatchedGroupLedger[]>> {
  const result = await pool.query<{
    group_guid: string; ledger_id: number; ledger_guid: string; ledger_name: string; closing_balance: string | null;
  }>(
    `SELECT cg.guid AS group_guid, cl.id AS ledger_id, cl.guid AS ledger_guid, cl.name AS ledger_name,
            cl.closing_balance::text AS closing_balance
       FROM report_lines rl
       JOIN chart_groups  cg ON cg.id = rl.chart_group_id
       JOIN chart_ledgers cl ON cl.parent_group_guid = cg.guid AND cl.extraction_id = cg.extraction_id
      WHERE rl.snapshot_id = $1 AND rl.chart_group_id IS NOT NULL
      ORDER BY cl.name`,
    [snapshotId],
  );
  const byGroup = new Map<string, MatchedGroupLedger[]>();
  for (const row of result.rows) {
    const entry: MatchedGroupLedger = {
      id: row.ledger_id, guid: row.ledger_guid, name: row.ledger_name, closingBalance: row.closing_balance,
    };
    const list = byGroup.get(row.group_guid);
    if (list) list.push(entry); else byGroup.set(row.group_guid, [entry]);
  }
  return byGroup;
}
