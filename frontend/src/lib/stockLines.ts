export type StockDirection = 'opening' | 'closing'

/**
 * Whether a report line/detail-line label refers to Opening Stock or Closing Stock, and which one
 * — the only two lines with a Stock Item drill-down of their own (see StockDrilldown.tsx). Tally
 * shows these with an optional "Add: "/"Less: " prefix depending on their position in a Trading
 * Account section (e.g. plain "Opening Stock" but "Less: Closing Stock") — matched by substring so
 * both forms work without enumerating every prefix Tally might use. Shared by TallyStatementView.tsx
 * (the P&L statement's own top-level rows) and GroupDetail.tsx (an orphan row reached via some other
 * group's drill-down, e.g. Balance Sheet's Current Assets) — the two places this label can appear.
 */
export function stockDrilldownDirection(label: string): StockDirection | null {
  if (label.includes('Opening Stock')) return 'opening'
  if (label.includes('Closing Stock')) return 'closing'
  return null
}
