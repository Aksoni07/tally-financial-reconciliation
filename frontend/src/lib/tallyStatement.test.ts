import { describe, it, expect } from 'vitest'
import { buildTallyStatement } from './tallyStatement'
import type { StoredLine } from './api'

function line(lineOrder: number, lineLabel: string, amount: string | null, isGroupTotal = false): StoredLine {
  const amountField = isGroupTotal ? 'BSMAINAMT' : 'PLSUBAMT'
  return { lineOrder, lineLabel, isGroupTotal, amountField, rawAmount: amount, amount }
}

// Pulled live from http://localhost:9000 during this session (Venkateshwara Traders, buildReportRequest('Profit
// and Loss', '20200401', '20210331')) and cross-checked against the on-screen "Profit & Loss A/c" report.
const FULL_YEAR_LINES: StoredLine[] = [
  line(1, 'Sales Accounts', '15828135.60', true),
  line(2, 'Cost of Sales :', '-20580889.95', true),
  line(3, 'Opening Stock', '-2462483.00'),
  line(4, 'Add: Purchase Accounts', '-16857286.39'),
  line(5, 'Less: Closing Stock', '626347.74'),
  line(6, 'Direct Expenses', '-634772.82'),
  line(7, 'Indirect Incomes', null, true),
  line(8, 'Indirect Expenses', '-681732.00', true),
]

// Same company/request, dates '20201002'/'20210101'.
const QUARTER_LINES: StoredLine[] = [
  line(1, 'Sales Accounts', '1311337.40', true),
  line(2, 'Cost of Sales :', '-1248732.34', true),
  line(3, 'Opening Stock', '-1472698.14'),
  line(4, 'Add: Purchase Accounts', '-282514.26'),
  line(5, 'Less: Closing Stock', '-704071.00'),
  line(6, 'Direct Expenses', '-197590.94'),
  line(7, 'Indirect Incomes', null, true),
  line(8, 'Indirect Expenses', '-18610.00', true),
]

describe('buildTallyStatement — full year (net loss; Closing Stock positive in XML, verified on-screen on the left)', () => {
  const statement = buildTallyStatement(FULL_YEAR_LINES)

  it('never renders the "Cost of Sales :" XML-only subtotal as its own row', () => {
    const allLabels = [...statement.trading.dr, ...statement.trading.cr].map((r) => r.label)
    expect(allLabels).not.toContain('Cost of Sales :')
  })

  it('carries the real StoredLine.lineOrder through on ordinary rows, for group-drilldown matching', () => {
    expect(statement.trading.dr.find((r) => r.label === 'Opening Stock')!.lineOrder).toBe(3)
    expect(statement.trading.cr.find((r) => r.label === 'Sales Accounts')!.lineOrder).toBe(1)
  })

  it('places Opening Stock/Purchases/Direct Expenses/Closing Stock on the left (Dr), Sales on the right (Cr)', () => {
    // No computed row on the Dr side here: the Trading section is a net loss, so the balancing row
    // ("Gross Loss c/o") lands on the weaker Cr side instead — see the next test.
    expect(statement.trading.dr.map((r) => r.label)).toEqual([
      'Opening Stock', 'Add: Purchase Accounts', 'Direct Expenses', 'Less: Closing Stock',
    ])
    expect(statement.trading.cr.map((r) => r.label)).toEqual(['Sales Accounts', 'Gross Loss c/o'])
  })

  it('Closing Stock (positive in XML here) renders on the LEFT as the last Dr row, unsigned', () => {
    const closingStock = statement.trading.dr.find((r) => r.label === 'Less: Closing Stock')
    expect(closingStock).toBeDefined()
    expect(closingStock!.amount).toBe('626347.74')
    // Closing Stock sits after Direct Expenses even though its raw lineOrder (5) is earlier than Direct
    // Expenses' (6) — it's always rendered last within its column, matching the real screen's layout.
    expect(statement.trading.dr.at(-1)?.label).toBe('Less: Closing Stock')
    expect(statement.trading.dr.at(-2)?.label).toBe('Direct Expenses')
  })

  it('computes Gross Loss c/o on the Cr side, matching the verified screen amount', () => {
    const grossLoss = statement.trading.cr.find((r) => r.computed)
    expect(grossLoss).toEqual({ label: 'Gross Loss c/o', amount: '4752754.35', computed: true, lineOrder: null })
  })

  it('Trading section totals balance and match the on-screen subtotal (20,580,889.95)', () => {
    expect(statement.trading.drTotal).toBe('20580889.95')
    expect(statement.trading.crTotal).toBe('20580889.95')
  })

  it('carries Gross Loss forward to the Dr side of the P&L section as "Gross Loss b/f"', () => {
    expect(statement.profitAndLoss.dr[0]).toEqual({ label: 'Gross Loss b/f', amount: '4752754.35', computed: true, lineOrder: null })
    expect(statement.profitAndLoss.dr[1]).toEqual({ label: 'Indirect Expenses', amount: '681732.00', lineOrder: 8 })
  })

  it('computes Nett Loss on the Cr side, matching the verified screen amount (54,34,486.35)', () => {
    const nettLoss = statement.profitAndLoss.cr.find((r) => r.computed)
    expect(nettLoss).toEqual({ label: 'Nett Loss', amount: '5434486.35', computed: true, lineOrder: null })
    expect(statement.profitAndLoss.drTotal).toBe('5434486.35')
    expect(statement.profitAndLoss.crTotal).toBe('5434486.35')
  })

  it('keeps Indirect Incomes as a blank row on the Cr side', () => {
    expect(statement.profitAndLoss.cr.find((r) => r.label === 'Indirect Incomes')).toEqual({
      label: 'Indirect Incomes', amount: null, lineOrder: 7,
    })
  })
})

describe('buildTallyStatement — quarter (net profit; Closing Stock negative in XML, verified on-screen on the right)', () => {
  const statement = buildTallyStatement(QUARTER_LINES)

  it('Closing Stock (negative in XML here) renders on the RIGHT as the last Cr row, unsigned', () => {
    expect(statement.trading.cr.map((r) => r.label)).toEqual(['Sales Accounts', 'Less: Closing Stock'])
    expect(statement.trading.cr.find((r) => r.label === 'Less: Closing Stock')!.amount).toBe('704071.00')
  })

  it('computes Gross Profit c/o on the Dr side, matching the verified screen amount', () => {
    expect(statement.trading.dr.map((r) => r.label)).toEqual([
      'Opening Stock', 'Add: Purchase Accounts', 'Direct Expenses', 'Gross Profit c/o',
    ])
    expect(statement.trading.dr.find((r) => r.computed)).toEqual({
      label: 'Gross Profit c/o', amount: '62605.06', computed: true, lineOrder: null,
    })
  })

  it('Trading section totals balance and match the on-screen subtotal (20,15,408.40)', () => {
    expect(statement.trading.drTotal).toBe('2015408.40')
    expect(statement.trading.crTotal).toBe('2015408.40')
  })

  it('carries Gross Profit forward to the Cr side of the P&L section as "Gross Profit b/f", before Indirect Incomes', () => {
    expect(statement.profitAndLoss.cr[0]).toEqual({ label: 'Gross Profit b/f', amount: '62605.06', computed: true, lineOrder: null })
    expect(statement.profitAndLoss.cr[1]).toEqual({ label: 'Indirect Incomes', amount: null, lineOrder: 7 })
  })

  it('computes Nett Profit on the Dr side, matching the verified screen amount (43,995.06)', () => {
    expect(statement.profitAndLoss.dr).toEqual([
      { label: 'Indirect Expenses', amount: '18610.00', lineOrder: 8 },
      { label: 'Nett Profit', amount: '43995.06', computed: true, lineOrder: null },
    ])
    expect(statement.profitAndLoss.drTotal).toBe('62605.06')
    expect(statement.profitAndLoss.crTotal).toBe('62605.06')
  })
})
