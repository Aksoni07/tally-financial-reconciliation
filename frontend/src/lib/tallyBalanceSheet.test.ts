import { describe, it, expect } from 'vitest'
import { buildTallyBalanceSheet } from './tallyBalanceSheet'
import type { StoredLine } from './api'

function line(lineOrder: number, lineLabel: string, amount: string | null): StoredLine {
  return { lineOrder, lineLabel, isGroupTotal: true, amountField: 'BSMAINAMT', rawAmount: amount, amount }
}

// Pulled live from http://localhost:9000 during this session (Venkateshwara Traders, buildReportRequest('Balance
// Sheet', '20200401', '20210331')) and cross-checked against the on-screen "Balance Sheet" report.
const AS_AT_31_MAR_21: StoredLine[] = [
  line(1, 'Capital Account', '59500000.00'),
  line(2, 'Loans (Liability)', '5869318.00'),
  line(3, 'Current Liabilities', '249173.15'),
  line(4, 'Profit & Loss A/c', '-5434486.35'),
  line(5, 'Fixed Assets', '-57050000.00'),
  line(6, 'Investments', '-50000.00'),
  line(7, 'Current Assets', '-3959004.80'),
]

// Same company/request, dates '20200401'/'20210101'.
const AS_AT_1_JAN_21: StoredLine[] = [
  line(1, 'Capital Account', '59500000.00'),
  line(2, 'Loans (Liability)', '5869318.00'),
  line(3, 'Current Liabilities', '353559.34'),
  line(4, 'Profit & Loss A/c', '-4997779.86'),
  line(5, 'Fixed Assets', '-57050000.00'),
  line(6, 'Investments', '-50000.00'),
  line(7, 'Current Assets', '-4500097.48'),
]

describe('buildTallyBalanceSheet — as at 31-Mar-21', () => {
  const bs = buildTallyBalanceSheet(AS_AT_31_MAR_21)

  it('places positive-signed lines on the Liabilities side, unsigned', () => {
    expect(bs.liabilities.map((r) => r.label)).toEqual([
      'Capital Account', 'Loans (Liability)', 'Current Liabilities', 'Difference in Opening Balances',
    ])
    expect(bs.liabilities.map((r) => r.amount)).toEqual(['59500000.00', '5869318.00', '249173.15', '875000.00'])
  })

  it('carries the real StoredLine.lineOrder through on ordinary rows, for group-drilldown matching', () => {
    expect(bs.liabilities.find((r) => r.label === 'Capital Account')!.lineOrder).toBe(1)
    expect(bs.assets.find((r) => r.label === 'Fixed Assets')!.lineOrder).toBe(5)
  })

  it('places negative-signed lines on the Assets side, unsigned, with Profit & Loss A/c moved to the end', () => {
    // Verified on the real Tally screen: Fixed Assets/Investments/Current Assets come first (matching
    // their raw lineOrder), Profit & Loss A/c last — even though its own lineOrder (4) is earlier than
    // all three (5, 6, 7).
    expect(bs.assets.map((r) => r.label)).toEqual(['Fixed Assets', 'Investments', 'Current Assets', 'Profit & Loss A/c'])
    expect(bs.assets.map((r) => r.amount)).toEqual(['57050000.00', '50000.00', '3959004.80', '5434486.35'])
  })

  it('computes "Difference in Opening Balances" on the weaker (Liabilities) side, matching the verified screen amount', () => {
    const balancing = bs.liabilities.find((r) => r.computed)
    expect(balancing).toEqual({ label: 'Difference in Opening Balances', amount: '875000.00', computed: true, lineOrder: null })
  })

  it('both sides total 6,64,93,491.15, matching the on-screen Total', () => {
    expect(bs.liabilitiesTotal).toBe('66493491.15')
    expect(bs.assetsTotal).toBe('66493491.15')
  })
})

describe('buildTallyBalanceSheet — as at 1-Jan-21 (different date, same recurring opening-balance mismatch)', () => {
  const bs = buildTallyBalanceSheet(AS_AT_1_JAN_21)

  it('still computes the same 875000.00 "Difference in Opening Balances" on the Liabilities side', () => {
    expect(bs.liabilities.find((r) => r.computed)).toEqual({
      label: 'Difference in Opening Balances', amount: '875000.00', computed: true, lineOrder: null,
    })
  })

  it('both sides total 6,65,97,877.34', () => {
    expect(bs.liabilitiesTotal).toBe('66597877.34')
    expect(bs.assetsTotal).toBe('66597877.34')
  })
})

describe('buildTallyBalanceSheet — edge cases', () => {
  it('needs no balancing row when both sides already match exactly', () => {
    const bs = buildTallyBalanceSheet([line(1, 'Capital Account', '100.00'), line(2, 'Fixed Assets', '-100.00')])
    expect(bs.liabilities.some((r) => r.computed)).toBe(false)
    expect(bs.assets.some((r) => r.computed)).toBe(false)
    expect(bs.liabilitiesTotal).toBe('100.00')
    expect(bs.assetsTotal).toBe('100.00')
  })

  it('puts the balancing row on the Assets side when Liabilities is the stronger side', () => {
    const bs = buildTallyBalanceSheet([line(1, 'Capital Account', '500.00'), line(2, 'Fixed Assets', '-200.00')])
    expect(bs.assets.find((r) => r.computed)).toEqual({ label: 'Difference in Opening Balances', amount: '300.00', computed: true, lineOrder: null })
  })

  it('defaults a null amount to the Assets side, same convention as tallyStatement.ts', () => {
    const bs = buildTallyBalanceSheet([line(1, 'Capital Account', '100.00'), line(2, 'Current Assets', null)])
    expect(bs.assets.map((r) => r.label)).toContain('Current Assets')
    expect(bs.assets.find((r) => r.label === 'Current Assets')!.amount).toBeNull()
  })

  it('renders Profit & Loss A/c last regardless of case or a trailing colon in the stored label', () => {
    const bs = buildTallyBalanceSheet([
      line(1, 'profit & loss a/c:', '-50.00'),
      line(2, 'Fixed Assets', '-200.00'),
      line(3, 'Capital Account', '250.00'),
    ])
    expect(bs.assets.map((r) => r.label)).toEqual(['Fixed Assets', 'profit & loss a/c:'])
  })
})
