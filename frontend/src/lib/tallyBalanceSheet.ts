import type { StoredLine } from './api'

export interface BalanceSheetRow {
  label: string
  amount: string | null
  /** True only for the "Difference in Opening Balances" balancing row this page computes — Tally's XML never exports it. */
  computed?: boolean
  /** The underlying StoredLine.lineOrder, for matching against a chart-group drilldown (see
   *  lib/chartTree.ts / pages/GroupDetail.tsx) — null for the computed balancing row, which has no real report line. */
  lineOrder: number | null
}

export interface TallyBalanceSheet {
  liabilities: BalanceSheetRow[]
  assets: BalanceSheetRow[]
  /** Equal to assetsTotal by construction (the balancing row makes both sides match, same as Tally's own screen). */
  liabilitiesTotal: string
  assetsTotal: string
}

/**
 * Side classification verified live against two Balance Sheet snapshots for Venkateshwara Traders
 * (as at 31-Mar-21 and as at 1-Jan-21): every line's raw XML sign matched its on-screen side with no
 * exception — positive (Capital Account, Loans (Liability), Current Liabilities) -> Liabilities/left,
 * negative (Profit & Loss A/c, Fixed Assets, Investments, Current Assets) -> Assets/right. Unlike P&L's
 * Closing Stock, no line was observed inverting, so (unlike tallyStatement.ts) there's no exception set
 * here — but this rests on only two data points from one company, not the stronger two-scenario proof
 * P&L's exception had, so a genuinely new line/scenario should be re-verified against live Tally before
 * being trusted blindly.
 */
type Side = 'liabilities' | 'assets'

function sideFor(amount: string | null): Side {
  if (amount === null) return 'assets' // no observed case; matches the same null->right-side default as tallyStatement.ts
  return amount.startsWith('-') ? 'assets' : 'liabilities'
}

function normalizeLabel(label: string): string {
  return label.trim().replace(/:\s*$/, '').toLowerCase()
}

// Verified on the real Tally screen: "Profit & Loss A/c" renders LAST within its column (after Fixed
// Assets/Investments/Current Assets), even though its raw lineOrder (right after Current Liabilities)
// puts it first when sorted naively — the same "always last" quirk as Closing Stock in tallyStatement.ts.
const RENDER_LAST_LABELS = new Set(['profit & loss a/c'])

/** Moves any render-last row(s) to the end of the column, preserving the relative order of everything else. */
function withRenderLastAtEnd(rows: BalanceSheetRow[]): BalanceSheetRow[] {
  const normal = rows.filter((r) => !RENDER_LAST_LABELS.has(normalizeLabel(r.label)))
  const renderLast = rows.filter((r) => RENDER_LAST_LABELS.has(normalizeLabel(r.label)))
  return [...normal, ...renderLast]
}

function absAmount(amount: string | null): string | null {
  if (amount === null) return null
  return amount.startsWith('-') ? amount.slice(1) : amount
}

/** Exact decimal-to-cents conversion (never Number()/parseFloat), same approach as tallyStatement.ts. */
function toCents(amount: string): bigint {
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  const [intPart, decPart = ''] = unsigned.split('.')
  const cents = BigInt(intPart || '0') * 100n + BigInt((decPart + '00').slice(0, 2))
  return negative ? -cents : cents
}

function fromCents(cents: bigint): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}

function sumCents(rows: BalanceSheetRow[]): bigint {
  return rows.reduce((sum, r) => sum + (r.amount === null ? 0n : toCents(r.amount)), 0n)
}

/**
 * Builds the two-column (Liabilities/Assets) Tally-style Balance Sheet from a snapshot's stored lines.
 * Pure, no React — see frontend/src/lib/tallyBalanceSheet.test.ts for the verified real-data cases.
 */
export function buildTallyBalanceSheet(lines: StoredLine[]): TallyBalanceSheet {
  const sorted = [...lines].sort((a, b) => a.lineOrder - b.lineOrder)

  let liabilities: BalanceSheetRow[] = []
  let assets: BalanceSheetRow[] = []
  for (const line of sorted) {
    const row: BalanceSheetRow = { label: line.lineLabel, amount: absAmount(line.amount), lineOrder: line.lineOrder }
    ;(sideFor(line.amount) === 'liabilities' ? liabilities : assets).push(row)
  }
  liabilities = withRenderLastAtEnd(liabilities)
  assets = withRenderLastAtEnd(assets)

  const liabilitiesCents = sumCents(liabilities)
  const assetsCents = sumCents(assets)
  const diff = assetsCents - liabilitiesCents

  // Same balancing mechanism as Gross Profit/Loss in tallyStatement.ts: the weaker side gets padded up
  // to match, labeled the way Tally's own screen labels an opening-balance bookkeeping mismatch.
  if (diff > 0n) {
    liabilities.push({ label: 'Difference in Opening Balances', amount: fromCents(diff), computed: true, lineOrder: null })
  } else if (diff < 0n) {
    assets.push({ label: 'Difference in Opening Balances', amount: fromCents(-diff), computed: true, lineOrder: null })
  }

  const total = fromCents(diff > 0n ? assetsCents : liabilitiesCents)
  return { liabilities, assets, liabilitiesTotal: total, assetsTotal: total }
}
