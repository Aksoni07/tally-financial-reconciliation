import type { StoredLine } from './api'
import { xmlOnlySubtotalNote } from './subtotalNotes'

export interface StatementRow {
  label: string
  amount: string | null
  /** True only for the Gross/Nett Profit-or-Loss balancing rows this page computes — Tally's XML never exports them. */
  computed?: boolean
  /** The underlying StoredLine.lineOrder, for matching against a chart-group drilldown (see
   *  lib/chartTree.ts / pages/GroupDetail.tsx) — null for computed rows, which have no real report line. */
  lineOrder: number | null
}

export interface StatementSection {
  title: string
  dr: StatementRow[]
  cr: StatementRow[]
  /** Equal to crTotal by construction (the balancing row makes both sides match, same as Tally's own screen). */
  drTotal: string
  crTotal: string
}

export interface TallyStatement {
  trading: StatementSection
  profitAndLoss: StatementSection
}

/**
 * Labels whose on-screen Dr/Cr side is the OPPOSITE of what their raw XML amount's sign would suggest —
 * verified against live Tally exports for Venkateshwara Traders across two different periods (full year
 * 1-Apr-20–31-Mar-21 and quarter 2-Oct-20–1-Jan-21). Tally's P&L XML stores this line as -(the real stock
 * valuation): when the real valuation is positive (the normal case) the line exports negative but Tally's
 * screen shows it as a credit, on the right, next to Sales Accounts; when the real valuation is itself
 * negative (this demo company has oversold/negative-stock items — confirmed via a live StockItem export,
 * e.g. "Ambika Appalam: -462 Pcs"), the double negative exports positive but the screen shows it on the
 * left, under Purchase Accounts. Only this label has been observed inverting; kept as an explicit set
 * (same pattern as subtotalNotes.ts's KNOWN_XML_ONLY_SUBTOTALS) rather than a speculative general rule.
 */
const INVERTED_SIGN_LABELS = new Set(['closing stock'])

// Tally sends Closing Stock's label as "Less: Closing Stock" within the Trading section (verified live) —
// strip that prefix (and any trailing colon, matching subtotalNotes.ts's own normalization) before matching
// against INVERTED_SIGN_LABELS / the "indirect incomes" section-split label.
function normalizeLabel(label: string): string {
  return label.trim().replace(/^(add|less)\s*:\s*/i, '').replace(/:\s*$/, '').trim().toLowerCase()
}

type Side = 'dr' | 'cr'

function sideFor(line: StoredLine): Side {
  if (line.amount === null) return 'cr' // matches blank "Indirect Incomes" rendering on the right on screen
  const negative = line.amount.startsWith('-')
  if (INVERTED_SIGN_LABELS.has(normalizeLabel(line.lineLabel))) {
    return negative ? 'cr' : 'dr'
  }
  return negative ? 'dr' : 'cr'
}

function absAmount(amount: string | null): string | null {
  if (amount === null) return null
  return amount.startsWith('-') ? amount.slice(1) : amount
}

/** Exact decimal-to-cents conversion (never Number()/parseFloat), same approach as chartTree.ts's private helper. */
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

function sumCents(rows: StatementRow[]): bigint {
  return rows.reduce((sum, r) => sum + (r.amount === null ? 0n : toCents(r.amount)), 0n)
}

/**
 * Tally's P&L is always ordered Trading-account lines first, then Indirect Incomes, then Indirect Expenses.
 * Splits the flat, lineOrder-sorted list at the first line labeled "Indirect Incomes" — everything before it
 * is the Trading section; it and everything after is the Profit & Loss section.
 */
function splitSections(lines: StoredLine[]): { tradingLines: StoredLine[]; plLines: StoredLine[] } {
  const sorted = [...lines].sort((a, b) => a.lineOrder - b.lineOrder)
  const splitIndex = sorted.findIndex((l) => normalizeLabel(l.lineLabel) === 'indirect incomes')
  if (splitIndex === -1) return { tradingLines: sorted, plLines: [] }
  return { tradingLines: sorted.slice(0, splitIndex), plLines: sorted.slice(splitIndex) }
}

interface OrderedRow extends StatementRow {
  lineOrder: number
  /** Closing Stock always renders last within whichever column it lands in — verified in both screenshots. */
  renderLast: boolean
}

function toRows(lines: StoredLine[]): { dr: StatementRow[]; cr: StatementRow[] } {
  // "Cost of Sales :"-style XML-only subtotals never appear as their own row on Tally's screen — their
  // members (Opening Stock, Purchase Accounts, ...) are already listed individually, so including the
  // subtotal too would double-count it.
  const visible = lines.filter((l) => xmlOnlySubtotalNote(l.lineLabel) === null)

  const dr: OrderedRow[] = []
  const cr: OrderedRow[] = []
  for (const line of visible) {
    const row: OrderedRow = {
      label: line.lineLabel,
      amount: absAmount(line.amount),
      lineOrder: line.lineOrder,
      renderLast: INVERTED_SIGN_LABELS.has(normalizeLabel(line.lineLabel)),
    }
    ;(sideFor(line) === 'dr' ? dr : cr).push(row)
  }

  const byRenderOrder = (a: OrderedRow, b: OrderedRow) =>
    a.renderLast === b.renderLast ? a.lineOrder - b.lineOrder : a.renderLast ? 1 : -1

  return {
    dr: dr.sort(byRenderOrder).map(({ label, amount, lineOrder }) => ({ label, amount, lineOrder })),
    cr: cr.sort(byRenderOrder).map(({ label, amount, lineOrder }) => ({ label, amount, lineOrder })),
  }
}

interface Balance {
  label: string
  amount: string
  side: Side
  isProfit: boolean
}

/** Standard double-account-format balancing rule: the weaker side gets padded up to match the stronger one. */
function computeBalance(drCents: bigint, crCents: bigint, profitLabel: string, lossLabel: string): Balance {
  const diff = crCents - drCents
  const isProfit = diff >= 0n
  return {
    label: isProfit ? profitLabel : lossLabel,
    amount: fromCents(isProfit ? diff : -diff),
    side: isProfit ? 'dr' : 'cr',
    isProfit,
  }
}

function withBalanceRow(rows: StatementRow[], side: Side, targetSide: Side, balance: Balance): StatementRow[] {
  if (side !== targetSide) return rows
  return [...rows, { label: balance.label, amount: balance.amount, computed: true, lineOrder: null }]
}

/**
 * Builds the two-column (Dr/Cr) Tally-style statement from a snapshot's stored lines. Pure, no React —
 * see frontend/src/lib/tallyStatement.test.ts for the verified real-data regression cases this encodes.
 */
export function buildTallyStatement(lines: StoredLine[]): TallyStatement {
  const { tradingLines, plLines } = splitSections(lines)

  const tradingRows = toRows(tradingLines)
  const tradingBalance = computeBalance(
    sumCents(tradingRows.dr),
    sumCents(tradingRows.cr),
    'Gross Profit c/o',
    'Gross Loss c/o',
  )
  const tradingDr = withBalanceRow(tradingRows.dr, 'dr', tradingBalance.side, tradingBalance)
  const tradingCr = withBalanceRow(tradingRows.cr, 'cr', tradingBalance.side, tradingBalance)
  const tradingTotal = fromCents(sumCents(tradingDr))

  const carrySide: Side = tradingBalance.isProfit ? 'cr' : 'dr'
  const carryLabel = tradingBalance.isProfit ? 'Gross Profit b/f' : 'Gross Loss b/f'
  const carryRow: StatementRow = { label: carryLabel, amount: tradingBalance.amount, computed: true, lineOrder: null }
  const plRows = toRows(plLines)
  const plDrBase = carrySide === 'dr' ? [carryRow, ...plRows.dr] : plRows.dr
  const plCrBase = carrySide === 'cr' ? [carryRow, ...plRows.cr] : plRows.cr

  const plBalance = computeBalance(sumCents(plDrBase), sumCents(plCrBase), 'Nett Profit', 'Nett Loss')
  const plDr = withBalanceRow(plDrBase, 'dr', plBalance.side, plBalance)
  const plCr = withBalanceRow(plCrBase, 'cr', plBalance.side, plBalance)
  const plTotal = fromCents(sumCents(plDr))

  return {
    trading: { title: 'Trading Account', dr: tradingDr, cr: tradingCr, drTotal: tradingTotal, crTotal: tradingTotal },
    profitAndLoss: { title: 'Profit & Loss Account', dr: plDr, cr: plCr, drTotal: plTotal, crTotal: plTotal },
  }
}
