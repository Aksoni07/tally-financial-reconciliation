// Thin client for the backend API (src/api/app.ts); response shapes mirror the backend exactly.

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000'

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

// Returns the JSON body as-is regardless of HTTP status, for endpoints whose body already describes success/failure.
async function getJsonBody<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`)
  const body = await res.json().catch(() => null)
  if (body === null) {
    throw new ApiError(`Request failed: ${res.status}`, res.status)
  }
  return body as T
}

// Throws ApiError on a non-2xx response, reading the message from the backend's `{ error: { message } }` shape.
async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`)
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    const message =
      (body && typeof body === 'object' && 'error' in body && (body as { error: { message?: string } }).error?.message) ||
      `Request failed: ${res.status}`
    throw new ApiError(message, res.status)
  }
  return body as T
}

export interface HealthResponse {
  status: 'ok' | 'error'
  database: 'connected' | 'unreachable'
  message?: string
  /** Optional, additive — absent means "off" for any flag it doesn't list. */
  features?: { voucherDiff: boolean }
}

export interface TallyStatusResponse {
  status: 'ok' | 'error'
  reachable: boolean
  message?: string
  /** Configured Tally host:port, e.g. "localhost:9000". Not a secret. */
  endpoint: string
}

export interface CompaniesResponse {
  companies: string[]
  note: string
}

export function getHealth(): Promise<HealthResponse> {
  return getJsonBody('/api/health')
}

export function getTallyStatus(): Promise<TallyStatusResponse> {
  return getJsonBody('/api/tally/status')
}

export function getCompanies(): Promise<CompaniesResponse> {
  return getJson('/api/companies')
}

// ── Extraction ───────────────────────────────────────────────────────────────

export type ReportType = 'PROFIT_AND_LOSS' | 'BALANCE_SHEET'

export type ExtractPeriodInput =
  | { preset: 'this-month' }
  | { preset: 'last-month' }
  | { preset: 'custom'; fromDate: string; toDate: string }
  | { preset: 'custom'; asOfDate: string }

export interface ExtractRequest {
  companyName: string
  reportType: ReportType
  period: ExtractPeriodInput
  /** Set true to proceed despite an existing OK snapshot for the same company/report/period. */
  confirmDuplicate?: boolean
}

export interface ParentCheck {
  parentLineOrder: number
  parentLabel: string
  parentAmount: string | null
  childCount: number
  childSum: string
  childrenAllBlank: boolean
  difference: string | null
}

export interface ExtractResponse {
  snapshotId: number
  reportType: ReportType
  status: 'OK' | 'NO_DATA'
  period: { fromDate: string; toDate: string; label: string }
  /** Present only for BALANCE_SHEET. */
  asOfDate?: string
  lineCount: number
  numericCount: number
  blankCount: number
  detailCount: number
  detailMismatches: ParentCheck[]
  activityEvidence: boolean
  drilldown: {
    status: 'READY' | 'PARTIAL'
    chartExtractionId: number
    chartStatus: 'OK' | 'PARTIAL'
    groupCount: number
    ledgerCount: number
    chartIssueCount: number
    voucherExtractionId: number
    voucherStatus: 'OK' | 'NO_DATA'
    voucherPeriod: { fromDate: string; toDate: string; label: string }
    voucherCount: number
    inRangeVoucherCount: number
    entryCount: number
    matchedEntryCount: number
    ambiguousEntryCount: number
    unmatchedEntryCount: number
  }
}

export interface DuplicateWarningResponse {
  duplicateWarning: true
  existingSnapshotId: number
  fetchedAt: string
  period: { fromDate: string; toDate: string; label: string }
}

export type ExtractResult = ExtractResponse | DuplicateWarningResponse

export function isDuplicateWarning(result: ExtractResult): result is DuplicateWarningResponse {
  return 'duplicateWarning' in result && result.duplicateWarning === true
}

export function postExtract(request: ExtractRequest): Promise<ExtractResult> {
  return postJson('/api/extract', request)
}

// ── Financial Reports (snapshot history) ──────────────────────────────────────

export type SnapshotStatus = 'PENDING' | 'OK' | 'NO_DATA' | 'ERROR'

export interface SnapshotSummary {
  id: number
  companyName: string
  reportType: ReportType
  fromDate: string
  toDate: string
  periodLabel: string | null
  fetchedAt: string
  status: SnapshotStatus
}

export interface SnapshotFilters {
  companyName?: string
  reportType?: ReportType
  status?: SnapshotStatus
  limit?: number
  offset?: number
}

export interface SnapshotsListResponse {
  snapshots: SnapshotSummary[]
  total: number
}

export interface SnapshotCompaniesResponse {
  companies: string[]
}

export interface StoredLine {
  lineOrder: number
  lineLabel: string
  isGroupTotal: boolean
  amountField: string
  rawAmount: string | null
  amount: string | null
}

export interface StoredDetailLine {
  detailOrder: number
  parentLineOrder: number
  parentLabel: string
  lineLabel: string
  rawLabel: string
  amountField: string
  rawAmount: string | null
  amount: string | null
}

export interface SnapshotDetailResponse extends SnapshotSummary {
  errorMessage: string | null
  /** Present only for BALANCE_SHEET. */
  asOfDate?: string
  lines: StoredLine[]
  detailLines: StoredDetailLine[]
  detailMismatches: ParentCheck[]
}

export function getSnapshots(filters: SnapshotFilters = {}): Promise<SnapshotsListResponse> {
  const params = new URLSearchParams()
  if (filters.companyName) params.set('companyName', filters.companyName)
  if (filters.reportType) params.set('reportType', filters.reportType)
  if (filters.status) params.set('status', filters.status)
  if (filters.limit !== undefined) params.set('limit', String(filters.limit))
  if (filters.offset !== undefined) params.set('offset', String(filters.offset))
  const qs = params.toString()
  return getJson(`/api/snapshots${qs ? `?${qs}` : ''}`)
}

export function getSnapshotCompanies(): Promise<SnapshotCompaniesResponse> {
  return getJson('/api/snapshots/companies')
}

export function getSnapshotDetail(id: number): Promise<SnapshotDetailResponse> {
  return getJson(`/api/snapshots/${id}`)
}

export interface SnapshotChartDrilldown {
  snapshotId: number
  reportType: ReportType
  fromDate: string
  toDate: string
  companyName: string
  chartLinkStatus: 'LINKED' | 'NO_EXTRACTION_AVAILABLE' | 'NOT_REQUESTED'
  chartExtractionId: number | null
  chartExtractionStatus: 'PENDING' | 'OK' | 'PARTIAL' | 'ERROR' | null
  chartBalanceFromDate: string | null
  chartBalanceToDate: string | null
  groups: {
    lineOrder: number
    lineLabel: string
    reportedAmount: string | null
    chartGroupGuid: string
    chartGroupName: string
  }[]
}

export function getSnapshotChartDrilldown(snapshotId: number): Promise<SnapshotChartDrilldown> {
  return getJson(`/api/snapshots/${snapshotId}/chart-drilldown`)
}

// ── Validation ───────────────────────────────────────────────────────────────

export type LineResult = 'MATCH' | 'NULL_MATCH' | 'MISMATCH' | 'ONLY_IN_DB' | 'ONLY_IN_TALLY' | 'STRUCTURAL_CHANGE'

export interface LineDetail {
  lineOrder: number
  lineLabel: string
  isGroupTotal: boolean
  result: LineResult
  storedAmount: string | null
  liveAmount: string | null
  /** Only present for STRUCTURAL_CHANGE: the live account name found at that position. */
  liveLineLabel?: string
  /** 'DETAIL' for a second-level (ledger) line; absent for a top-level summary line. */
  level?: 'DETAIL'
}

export interface DetailValidation {
  matched: number
  nullMatches: number
  mismatches: number
  onlyInDb: number
  onlyInTally: number
  lines: LineDetail[]
}

export interface ValidateRequest {
  snapshotId: number
}

export interface ValidationResponse {
  /** The snapshot id the caller asked to validate. */
  requestedSnapshotId: number
  validationRunId: number
  /** The exact snapshot validated by id; equal to requestedSnapshotId on success, kept separate for defensive checking. */
  snapshotId: number
  /** When the fresh Tally fetch and comparison finished (validation_runs.run_at). */
  validatedAt: string
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'ERROR'
  matched: number
  nullMatches: number
  activityMatches: number
  inconclusiveReason?: string
  mismatches: number
  onlyInDb: number
  onlyInTally: number
  details: LineDetail[]
  /** Present only when the snapshot has detail (ledger-level) lines. */
  detail?: DetailValidation
}

export function postValidate(request: ValidateRequest): Promise<ValidationResponse> {
  return postJson('/api/validate', request)
}

// ── Voucher diff ─────────────────────────────────────────────────────────────
// On-demand, read-only drill-down from a mismatched Validation ledger: fetches that ledger's
// vouchers live from Tally right now and diffs them against what was stored, by Tally's own
// voucher GUID. Gated by HealthResponse.features.voucherDiff; 404s when the feature is off.

export interface VoucherDiffEntry {
  guid: string
  voucherDate: string
  voucherType: string
  voucherNumber: string | null
  amount: string
}

export interface VoucherDiffChangedEntry {
  guid: string
  voucherDate: string
  voucherType: string
  voucherNumber: string | null
  storedAmount: string
  liveAmount: string
}

export interface VoucherDiffRequest {
  snapshotId: number
  ledgerName: string
  /** The ledger's just-fetched live amount from the same validation run, so the consistency
   *  check below doesn't compare against a stale figure. */
  tallyLiveAmount: string | null
}

export interface VoucherDiffResponse {
  snapshotId: number
  /** Which rule was applied below — P&L's either/or, or Balance Sheet's strict opening+vouchers=closing. */
  reportType: 'PROFIT_AND_LOSS' | 'BALANCE_SHEET'
  voucherExtractionId: number
  /** Present for a Balance Sheet ledger only (the chart extraction its opening/closing came from). */
  chartExtractionId?: number
  /** The actual ledger name vouchers post under — may differ from what was clicked, see resolvedFromGroup. */
  ledgerName: string
  /** Set (Balance Sheet only) when the clicked line was really a single-ledger GROUP (e.g. Tally's
   *  built-in "Cash-in-Hand"), transparently resolved to ledgerName — holds the original group name. */
  resolvedFromGroup?: string
  fromDate: string
  toDate: string
  added: VoucherDiffEntry[]
  removed: VoucherDiffEntry[]
  changed: VoucherDiffChangedEntry[]
  unchangedCount: number
  liveVoucherSum: string
  /** The ledger's opening balance folded into the consistency check below, if any; "0.00" when none. */
  openingBalanceUsed: string
  /** Does opening balance + live voucher sum (or the voucher sum alone, for P&L) back up tallyLiveAmount.
   *  P&L: 'MATCH' | 'MATCH_EMPTY' | 'MISMATCH' (the either/or rule Reconciliation uses).
   *  Balance Sheet: 'MATCH' | 'DISCREPANCY' | 'RESERVED' (the strict rule reconcileBalanceSheetLedgers uses). */
  consistency: 'MATCH' | 'MATCH_EMPTY' | 'MISMATCH' | 'DISCREPANCY' | 'RESERVED'
}

export function postVoucherDiff(request: VoucherDiffRequest): Promise<VoucherDiffResponse> {
  const { snapshotId, ...body } = request
  return postJson(`/api/snapshots/${snapshotId}/voucher-diff`, body)
}

// ── Vouchers ─────────────────────────────────────────────────────────────────
// Vouchers are browsed per extraction, not as one flat list, since extractions can overlap and vouchers aren't deduplicated across them.

export type VoucherExtractionStatus = 'PENDING' | 'OK' | 'NO_DATA' | 'ERROR'
export type VoucherPeriodCheck = 'WIDER_THAN_REQUESTED' | 'ALL_WITHIN_REQUESTED' | 'EMPTY'

export interface VoucherExtractionSummary {
  id: number
  companyName: string
  fromDate: string
  toDate: string
  fetchedAt: string
  status: VoucherExtractionStatus
  voucherCount: number | null
  periodCheck: VoucherPeriodCheck | null
}

export interface VoucherExtractionDetail extends VoucherExtractionSummary {
  periodNote: string | null
  observedFromDate: string | null
  observedToDate: string | null
  errorMessage: string | null
  voucherTypes: string[]
}

export interface VoucherExtractionsListResponse {
  extractions: VoucherExtractionSummary[]
  total: number
}

export interface VoucherExtractionRequest {
  companyName: string
  fromDate: string
  toDate: string
}

export interface VoucherExtractionResult {
  extractionId: number
  status: 'OK' | 'NO_DATA'
  total: number
  inRange: number
  outside: number
  posting: number
  nonPosting: number
  unknownType: number
  unbalanced: number
  entryCount: number
  observedFrom: string | null
  observedTo: string | null
  periodCheck: VoucherPeriodCheck
  periodNote: string
}

export interface VoucherChartMatchResult {
  voucherExtractionId: number
  chartExtractionId: number
  totalEntries: number
  matched: number
  ambiguous: number
  unmatched: number
}

export function postVoucherChartMatch(
  voucherExtractionId: number,
  chartExtractionId: number,
): Promise<VoucherChartMatchResult> {
  return postJson(`/api/voucher-extractions/${voucherExtractionId}/match`, { chartExtractionId })
}

export interface VoucherSummary {
  id: number
  voucherDate: string
  voucherType: string
  voucherNumber: string | null
  narration: string | null
  isCancelled: boolean
  isOptional: boolean
  affectsAccounts: boolean | null
  entriesBalance: boolean
  entryCount: number
  /** Exact SQL SUM of this voucher's negative (debit) entries. Null if none — never 0. */
  debitTotal: string | null
  /** Exact SQL SUM of this voucher's positive (credit) entries. Null if none — never 0. */
  creditTotal: string | null
}

export interface VouchersListResponse {
  vouchers: VoucherSummary[]
  total: number
}

export interface VoucherFilters {
  voucherType?: string
  search?: string
  limit?: number
  offset?: number
}

export interface VoucherLedgerEntryRow {
  entryOrder: number
  ledgerName: string
  rawLedgerName: string
  rawAmount: string | null
  amount: string | null
  isDeemedPositive: boolean | null
  matchStatus: 'NOT_ATTEMPTED' | 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS'
  matchNote: string | null
  chartLedgerId: number | null
  chartLedgerName: string | null
  matchedChartExtractionId: number | null
  chartMatches?: {
    chartExtractionId: number
    matchStatus: 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS'
    matchNote: string
    chartLedgerId: number | null
    chartLedgerName: string | null
  }[]
}

/** From Tally's AllInventoryEntries — stock item allocations, display-only (never part of any balance/reconciliation check). */
export interface VoucherInventoryEntryRow {
  entryOrder: number
  stockItemName: string
  rawStockItemName: string
  rate: string | null
  rawAmount: string | null
  amount: string | null
  actualQty: string | null
  billedQty: string | null
  discountPercent: string | null
  isDeemedPositive: boolean | null
}

export interface VoucherDetail {
  id: number
  extractionId: number
  companyName: string
  voucherDate: string
  voucherType: string
  parentType: string | null
  voucherNumber: string | null
  narration: string | null
  isCancelled: boolean
  isOptional: boolean
  affectsAccounts: boolean | null
  inRequestedRange: boolean
  entriesBalance: boolean
  entries: VoucherLedgerEntryRow[]
  inventoryEntries: VoucherInventoryEntryRow[]
}

export function getVoucherExtractions(
  filters: { companyName?: string; limit?: number; offset?: number } = {},
): Promise<VoucherExtractionsListResponse> {
  const params = new URLSearchParams()
  if (filters.companyName) params.set('companyName', filters.companyName)
  if (filters.limit !== undefined) params.set('limit', String(filters.limit))
  if (filters.offset !== undefined) params.set('offset', String(filters.offset))
  const qs = params.toString()
  return getJson(`/api/voucher-extractions${qs ? `?${qs}` : ''}`)
}

export function postVoucherExtraction(request: VoucherExtractionRequest): Promise<VoucherExtractionResult> {
  return postJson('/api/voucher-extractions', request)
}

export function getVoucherExtractionDetail(extractionId: number): Promise<VoucherExtractionDetail> {
  return getJson(`/api/voucher-extractions/${extractionId}`)
}

export function getVouchers(extractionId: number, filters: VoucherFilters = {}): Promise<VouchersListResponse> {
  const params = new URLSearchParams()
  if (filters.voucherType) params.set('voucherType', filters.voucherType)
  if (filters.search) params.set('search', filters.search)
  if (filters.limit !== undefined) params.set('limit', String(filters.limit))
  if (filters.offset !== undefined) params.set('offset', String(filters.offset))
  const qs = params.toString()
  return getJson(`/api/voucher-extractions/${extractionId}/vouchers${qs ? `?${qs}` : ''}`)
}

export function getVoucherDetail(extractionId: number, voucherId: number): Promise<VoucherDetail> {
  return getJson(`/api/voucher-extractions/${extractionId}/vouchers/${voucherId}`)
}

// ── Reconciliation ───────────────────────────────────────────────────────────
// Checks a P&L snapshot's ledger lines against posting-voucher entries in the same range; comparison logic lives entirely in the backend (src/validate/reconcile.ts).

export type LedgerResult = 'MATCH' | 'MATCH_EMPTY' | 'MISMATCH'

export interface LedgerReconciliation {
  ledger: string
  parents: string[]
  tallyAmount: string | null
  /** From the linked Chart of Accounts extraction, when its own balance window starts exactly where
   *  this period does; "0.00" otherwise (indistinguishable from a genuine zero, same as the Balance
   *  Sheet side's "opening" field). */
  openingBalance: string
  voucherSum: string
  entryCount: number
  result: LedgerResult
}

export interface ParentDifference {
  parent: string
  parentAmount: string | null
  childSum: string
  difference: string
}

export interface ReconcileRequest {
  snapshotId: number
}

export type ReconcileStatus = 'CORROBORATED' | 'DISCREPANCY' | 'INSUFFICIENT'

/** Profit & Loss reconciliation result (ledger lines vs voucher sums). */
export interface PnlReconcileResponse {
  /** The snapshot id the caller asked to reconcile. */
  requestedSnapshotId: number
  reportType: 'PROFIT_AND_LOSS'
  status: ReconcileStatus
  matched: number
  matchedEmpty: number
  mismatched: number
  ledgers: LedgerReconciliation[]
  parentDifferences: ParentDifference[]
  note: string
  /** The exact snapshot reconciled; always equals requestedSnapshotId even if another snapshot shares the same company/dates. */
  snapshotId: number
  voucherExtractionId: number
  fromDate: string
  toDate: string
  vouchersUsed: number
  voucherPeriodCheck: string | null
  nonPostingInRange: { voucherType: string; count: number }[]
  unknownTypeInRange: number
  unbalancedInRange: number
  /** The chart extraction whose opening balances were folded into the comparison; null when none
   *  was available for this exact period (ledgers are then compared on voucher sum alone). */
  openingBalanceChartExtractionId: number | null
}

export type BsLedgerResult = 'MATCH' | 'DISCREPANCY' | 'RESERVED' | 'AMBIGUOUS'

export interface BsLedgerReconciliation {
  /** Null when AMBIGUOUS — no single ledger to drill into. */
  chartLedgerId: number | null
  ledger: string
  parentGroup: string | null
  opening: string
  voucherSum: string
  entryCount: number
  expectedClosing: string
  tallyClosing: string
  result: BsLedgerResult
  note: string | null
}

/** Balance Sheet reconciliation result (opening + vouchers = closing). */
export interface BsReconcileResponse {
  requestedSnapshotId: number
  reportType: 'BALANCE_SHEET'
  status: ReconcileStatus
  matched: number
  discrepancies: number
  reserved: number
  ambiguous: number
  ledgers: BsLedgerReconciliation[]
  note: string
  snapshotId: number
  fromDate: string
  toDate: string
  /** The exact chart extraction (same period) that supplied opening/closing balances. */
  chartExtractionId: number | null
  chartBalanceFromDate: string | null
  chartBalanceToDate: string | null
  chartStatus: string | null
  voucherExtractionId: number | null
  voucherPeriodCheck: string | null
  vouchersUsed: number
}

export type ReconcileResponse = PnlReconcileResponse | BsReconcileResponse

export function postReconcile(request: ReconcileRequest): Promise<ReconcileResponse> {
  return postJson('/api/reconcile', request)
}

// ── Validation history ───────────────────────────────────────────────────────

export type ValidationRunStatus = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'ERROR'

export interface ValidationRunSummary {
  id: number
  snapshotId: number
  companyName: string
  reportType: ReportType
  fromDate: string
  toDate: string
  periodLabel: string | null
  runAt: string
  status: ValidationRunStatus
  errorMessage: string | null
  matchedCount: number
  nullMatchCount: number
  mismatchCount: number
  onlyInDbCount: number
  onlyInTallyCount: number
  detailMatchedCount: number
  detailMismatchCount: number
  detailOnlyInDbCount: number
  detailOnlyInTallyCount: number
}

export interface ValidationRunFilters {
  companyName?: string
  reportType?: ReportType
  status?: ValidationRunStatus
  limit?: number
  offset?: number
}

export interface ValidationRunsListResponse {
  runs: ValidationRunSummary[]
  total: number
}

export function getValidationRuns(filters: ValidationRunFilters = {}): Promise<ValidationRunsListResponse> {
  const params = new URLSearchParams()
  if (filters.companyName) params.set('companyName', filters.companyName)
  if (filters.reportType) params.set('reportType', filters.reportType)
  if (filters.status) params.set('status', filters.status)
  if (filters.limit !== undefined) params.set('limit', String(filters.limit))
  if (filters.offset !== undefined) params.set('offset', String(filters.offset))
  const qs = params.toString()
  return getJson(`/api/validation-runs${qs ? `?${qs}` : ''}`)
}

// One validation run's stored comparison, read back verbatim; lacks activityMatches/inconclusiveReason since those were never persisted to validation_runs.
export interface ValidationRunDetail {
  id: number
  snapshotId: number
  companyName: string
  reportType: ReportType
  fromDate: string
  toDate: string
  periodLabel: string | null
  runAt: string
  status: ValidationRunStatus
  errorMessage: string | null
  matchedCount: number
  nullMatchCount: number
  mismatchCount: number
  onlyInDbCount: number
  onlyInTallyCount: number
  detailMatchedCount: number
  detailMismatchCount: number
  detailOnlyInDbCount: number
  detailOnlyInTallyCount: number
  details: LineDetail[]
}

export function getValidationRunDetail(id: number): Promise<ValidationRunDetail> {
  return getJson(`/api/validation-runs/${id}`)
}

// ── Chart of Accounts ────────────────────────────────────────────────────────

export type ChartExtractionStatus = 'PENDING' | 'OK' | 'PARTIAL' | 'ERROR'

export interface ChartExtractionSummary {
  id: number
  companyName: string
  balanceFromDate: string | null
  balanceToDate: string | null
  fetchedAt: string
  status: ChartExtractionStatus
  groupCount: number | null
  ledgerCount: number | null
  integrityIssueCount: number
}

export interface ChartExtractionDetail extends ChartExtractionSummary {
  errorMessage: string | null
}

export interface ChartExtractionFilters {
  companyName?: string
  limit?: number
  offset?: number
}

export interface ChartExtractionsListResponse {
  extractions: ChartExtractionSummary[]
  total: number
}

export interface ChartExtractionRequest {
  companyName: string
  fromDate: string
  toDate: string
}

export interface ChartExtractionResult {
  extractionId: number
  status: 'OK' | 'PARTIAL'
  groupCount: number
  ledgerCount: number
  issueCount: number
  issuesByType: Record<string, number>
  voucherMatching?: {
    status: 'COMPLETED' | 'SKIPPED' | 'FAILED'
    voucherExtractionId: number | null
    totalEntries: number
    matched: number
    ambiguous: number
    unmatched: number
    periodCheck?: VoucherPeriodCheck
    periodNote?: string
    message?: string
  }
}

export interface ChartTreeLedgerNode {
  id: number
  guid: string
  masterId: number
  alterId: number
  name: string
  rawName: string
  isRoot: boolean
  rawParentName: string
  rawOpening: string | null
  openingBalance: string | null
  rawClosing: string | null
  closingBalance: string | null
}

export interface ChartTreeGroupNode {
  id: number
  guid: string
  masterId: number
  alterId: number
  name: string
  rawName: string
  isRoot: boolean
  depth: number | null
  rawParentName: string
  children: ChartTreeGroupNode[]
  ledgers: ChartTreeLedgerNode[]
}

export interface ChartTree {
  roots: ChartTreeGroupNode[]
  rootLedgers: ChartTreeLedgerNode[]
  unplaced: {
    groups: ChartTreeGroupNode[]
    ledgers: ChartTreeLedgerNode[]
  }
}

export function getChartExtractions(filters: ChartExtractionFilters = {}): Promise<ChartExtractionsListResponse> {
  const params = new URLSearchParams()
  if (filters.companyName) params.set('companyName', filters.companyName)
  if (filters.limit !== undefined) params.set('limit', String(filters.limit))
  if (filters.offset !== undefined) params.set('offset', String(filters.offset))
  const qs = params.toString()
  return getJson(`/api/chart-extractions${qs ? `?${qs}` : ''}`)
}

export function postChartExtraction(request: ChartExtractionRequest): Promise<ChartExtractionResult> {
  return postJson('/api/chart-extractions', request)
}

export function getChartExtractionDetail(id: number): Promise<ChartExtractionDetail> {
  return getJson(`/api/chart-extractions/${id}`)
}

export function getChartTree(id: number): Promise<ChartTree> {
  return getJson(`/api/chart-extractions/${id}/tree`)
}

// ── Stock items (Opening Stock / Closing Stock drill-down) ───────────────────
// Standalone, like chart extractions — not produced by report extraction itself.

export interface StockItemRow {
  id: number
  guid: string
  name: string
  parentStockGroupName: string
  baseUnits: string | null
  /** Display-only — never summed (different items can use incompatible units). */
  rawOpeningQty: string | null
  openingValue: string | null
  rawClosingQty: string | null
  closingValue: string | null
}

export interface StockExtractionRequest {
  companyName: string
  fromDate: string
  toDate: string
}

export interface StockExtractionResult {
  extractionId: number
  status: 'OK'
  itemCount: number
}

export interface StockExtractionDetail {
  id: number
  companyName: string
  balanceFromDate: string
  balanceToDate: string
  status: 'PENDING' | 'OK' | 'ERROR'
  errorMessage: string | null
  itemCount: number | null
  items: StockItemRow[]
}

/** `stockExtractionId`/`items` are both null when no stock extraction exists yet for this
 *  snapshot's exact company/period — never a guessed/nearest substitute. */
export interface SnapshotStockDrilldown {
  companyName: string
  fromDate: string
  toDate: string
  stockExtractionId: number | null
  items: StockItemRow[] | null
}

export function postStockExtraction(request: StockExtractionRequest): Promise<StockExtractionResult> {
  return postJson('/api/stock-extractions', request)
}

export function getStockExtractionDetail(id: number): Promise<StockExtractionDetail> {
  return getJson(`/api/stock-extractions/${id}`)
}

export function getSnapshotStockDrilldown(snapshotId: number): Promise<SnapshotStockDrilldown> {
  return getJson(`/api/snapshots/${snapshotId}/stock`)
}

// ── Ledger vouchers ──────────────────────────────────────────────────────────
// GET /api/chart-ledgers/:id/vouchers returns every voucher with an entry matched to this chart ledger within its own extraction; company and extraction are derived server-side from the ledger row.

export interface LedgerVoucherEntry {
  entryId: number
  entryOrder: number
  ledgerName: string
  rawLedgerName: string
  rawAmount: string | null
  amount: string | null
  isDeemedPositive: boolean | null
  matchNote: string
}

export interface LedgerVoucher {
  voucherId: number
  voucherExtractionId: number
  voucherDate: string
  voucherType: string
  voucherNumber: string | null
  narration: string | null
  isCancelled: boolean
  isOptional: boolean
  affectsAccounts: boolean | null
  entriesBalance: boolean
  /** The other ledger(s) on this same voucher (never the matched ledger itself) — for a "Particulars"
   *  column. Empty when this is the voucher's only entry. Always one row per matched entry, same as
   *  every other field here — a voucher with several contra ledgers lists them all here, never as
   *  separate rows. */
  contraLedgers: string[]
  entry: LedgerVoucherEntry
}

export interface LedgerVouchersResult {
  chartLedgerId: number
  chartLedgerGuid: string
  chartLedgerName: string
  chartExtractionId: number
  companyId: number
  companyName: string
  /** The period these vouchers are scoped to (report window, or the linked chart's own window
   *  outside a report drilldown). Null only when the chart extraction has no recorded window. */
  balanceFromDate: string | null
  balanceToDate: string | null
  total: number
  vouchers: LedgerVoucher[]
}

export function getLedgerVouchers(
  chartLedgerId: number,
  options: { limit?: number; offset?: number; month?: string } = {},
): Promise<LedgerVouchersResult> {
  const params = new URLSearchParams()
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.offset !== undefined) params.set('offset', String(options.offset))
  if (options.month !== undefined) params.set('month', options.month)
  const qs = params.toString()
  return getJson(`/api/chart-ledgers/${chartLedgerId}/vouchers${qs ? `?${qs}` : ''}`)
}

export function getSnapshotLedgerVouchers(
  snapshotId: number,
  chartLedgerId: number,
  options: { limit?: number; offset?: number; month?: string } = {},
): Promise<LedgerVouchersResult> {
  const params = new URLSearchParams()
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.offset !== undefined) params.set('offset', String(options.offset))
  if (options.month !== undefined) params.set('month', options.month)
  const qs = params.toString()
  return getJson(
    `/api/snapshots/${snapshotId}/chart-ledgers/${chartLedgerId}/vouchers${qs ? `?${qs}` : ''}`,
  )
}

export interface SnapshotLedgerVoucherCounts {
  chartExtractionId: number
  /** Matched, posting voucher count per chart_ledgers.id; a ledger with zero is simply absent. */
  counts: Record<number, number>
}

export function getSnapshotLedgerVoucherCounts(snapshotId: number): Promise<SnapshotLedgerVoucherCounts> {
  return getJson(`/api/snapshots/${snapshotId}/chart-ledger-voucher-counts`)
}

// ── Ledger vouchers, grouped by month (Tally's own Ledger Monthly Summary) ──
// GET /api/chart-ledgers/:id/voucher-months and the snapshot-scoped equivalent return the same
// ledger-voucher set as above, pre-aggregated by calendar month instead of paginated.

export interface LedgerVoucherMonth {
  /** First day of the calendar month, e.g. "2024-04-01". */
  month: string
  voucherCount: number
  debitTotal: string
  creditTotal: string
  /** Cumulative ledger balance as of this month's end (opening balance + every month's movement up to
   *  and including this one) — Tally's own Ledger Monthly Summary convention. Null when the ledger has
   *  no recorded opening balance, or when the months shown don't start exactly where that opening
   *  balance is anchored — never guessed into a misleading figure in that case. */
  closingBalance: string | null
}

export interface LedgerVoucherMonthsResult {
  chartLedgerId: number
  chartLedgerGuid: string
  chartLedgerName: string
  chartExtractionId: number
  companyId: number
  companyName: string
  balanceFromDate: string | null
  balanceToDate: string | null
  /** The ledger's own opening balance, as of the very first shown month — present under the same
   *  conditions as each month's own closingBalance. Every later month's own opening balance is simply
   *  the previous shown month's closingBalance. */
  openingBalance: string | null
  /** Whether the last month's closingBalance was cross-checked against this ledger's own recorded
   *  closing balance and found to match exactly. Null when no such check could be made — distinct from
   *  `false`, a real, worth-surfacing discrepancy. */
  closingBalanceVerified: boolean | null
  /** Set only when this ledger has zero vouchers in the shown window and its own recorded opening and
   *  closing balances are equal and non-zero — its whole reported figure is simply carried forward from
   *  before this period, not a voucher this report is somehow missing. */
  carriedForwardBalance: string | null
  months: LedgerVoucherMonth[]
}

export function getLedgerVoucherMonths(chartLedgerId: number): Promise<LedgerVoucherMonthsResult> {
  return getJson(`/api/chart-ledgers/${chartLedgerId}/voucher-months`)
}

export function getSnapshotLedgerVoucherMonths(
  snapshotId: number,
  chartLedgerId: number,
): Promise<LedgerVoucherMonthsResult> {
  return getJson(`/api/snapshots/${snapshotId}/chart-ledgers/${chartLedgerId}/voucher-months`)
}

// ── P&L ledger drill-down ──────────────────────────────────────────────────
// GET /api/snapshots/:id/pnl-ledger-vouchers?ledgerName=… returns the posting-voucher entries summing to one reconciliation ledger row's total; the server derives company/period/extraction from the snapshot id.

export interface PnlLedgerVoucherEntry {
  voucherId: number
  voucherExtractionId: number
  voucherDate: string
  voucherType: string
  voucherNumber: string | null
  narration: string | null
  isCancelled: boolean
  isOptional: boolean
  entriesBalance: boolean
  entryOrder: number
  rawLedgerName: string
  amount: string
  isDeemedPositive: boolean | null
}

export interface PnlLedgerVouchersResult {
  snapshotId: number
  voucherExtractionId: number
  ledgerName: string
  fromDate: string
  toDate: string
  total: number
  /** SUM of every matching entry — equals the ledger row's voucher sum. */
  totalAmount: string
  entries: PnlLedgerVoucherEntry[]
}

export function getPnlLedgerVouchers(
  snapshotId: number,
  ledgerName: string,
  options: { limit?: number; offset?: number } = {},
): Promise<PnlLedgerVouchersResult> {
  const params = new URLSearchParams()
  params.set('ledgerName', ledgerName)
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.offset !== undefined) params.set('offset', String(options.offset))
  return getJson(`/api/snapshots/${snapshotId}/pnl-ledger-vouchers?${params.toString()}`)
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const responseBody = await res.json().catch(() => null)
  if (!res.ok) {
    const message =
      (responseBody && typeof responseBody === 'object' && 'error' in responseBody &&
        (responseBody as { error: { message?: string } }).error?.message) ||
      `Request failed: ${res.status}`
    throw new ApiError(message, res.status)
  }
  return responseBody as T
}
