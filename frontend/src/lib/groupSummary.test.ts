import { describe, it, expect } from 'vitest'
import { buildGroupSummary } from './groupSummary'

// Pulled live from http://localhost:9000 during this session (Ledger collection, Parent = "Sales
// Accounts") and cross-checked against TallyPrime's own "Group Summary" screen for Sales Accounts.
// "Sales Export" is omitted here — its raw ClosingBalance carries a forex annotation
// ("€449.70 @ ₹6751.1141/€ = ₹3035976.00") that the backend's own amount parser resolves before this
// function ever sees it, so it isn't a useful case for this module specifically. Ledger ids are
// arbitrary (not taken from Tally) — buildGroupSummary just carries them through unchanged for linking.
// Given in the exact order the real Group Summary screen lists them (alphabetical).
const SALES_ACCOUNTS_LEDGERS = [
  { id: 1, name: 'GST Sales', closingBalance: '481760.00' },
  { id: 2, name: 'Sales', closingBalance: '9926240.60' },
  { id: 3, name: 'Sales East', closingBalance: '9600.00' },
  { id: 4, name: 'Sales Exempt', closingBalance: '2461000.00' },
  { id: 5, name: 'Sales Nil Rated', closingBalance: '196480.00' },
  { id: 6, name: 'Sales North', closingBalance: '2100.00' },
  { id: 7, name: 'Sales Return', closingBalance: '-3500.00' },
  { id: 8, name: 'Sales South', closingBalance: '7000.00' },
  { id: 9, name: 'Sales West', closingBalance: '5600.00' },
]

describe('buildGroupSummary — Sales Accounts (live-verified)', () => {
  const summary = buildGroupSummary(SALES_ACCOUNTS_LEDGERS)

  it('returns one row per ledger, in the given order — a single list, not split into two blocks', () => {
    // Verified on the real Tally Group Summary screen: Sales Return sits in alphabetical sequence
    // among the other (Credit) ledgers, not pulled out into its own section.
    expect(summary.rows.map((r) => r.name)).toEqual([
      'GST Sales', 'Sales', 'Sales East', 'Sales Exempt', 'Sales Nil Rated', 'Sales North', 'Sales Return', 'Sales South', 'Sales West',
    ])
  })

  it('marks every positive-balance ledger Credit, unsigned', () => {
    const gstSales = summary.rows.find((r) => r.name === 'GST Sales')!
    expect(gstSales).toEqual({ id: 1, name: 'GST Sales', groupPath: [], side: 'credit', amount: '481760.00' })
  })

  it('marks the one negative-balance ledger (Sales Return) Debit, unsigned — matching the real Tally screen', () => {
    const salesReturn = summary.rows.find((r) => r.name === 'Sales Return')!
    expect(salesReturn).toEqual({ id: 7, name: 'Sales Return', groupPath: [], side: 'debit', amount: '3500.00' })
  })

  it('carries the ledger id through unchanged, for linking to its voucher page', () => {
    expect(summary.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('sums each side independently, without padding either to balance (verified: Tally does not tie these out)', () => {
    expect(summary.debitTotal).toBe('3500.00')
    expect(summary.creditTotal).toBe('13089780.60')
  })

  it('preserves row order as given (callers are expected to pre-sort, e.g. vouchers-first then alphabetical)', () => {
    const reordered = buildGroupSummary([...SALES_ACCOUNTS_LEDGERS].reverse())
    expect(reordered.rows[0].name).toBe('Sales West')
  })
})

describe('buildGroupSummary — edge cases', () => {
  it('defaults a null closing balance to the Credit side and renders amount as null (caller shows "Blank")', () => {
    const summary = buildGroupSummary([{ id: 1, name: 'New Ledger', closingBalance: null }])
    expect(summary.rows).toEqual([{ id: 1, name: 'New Ledger', groupPath: [], side: 'credit', amount: null }])
    expect(summary.creditTotal).toBe('0.00')
    expect(summary.debitTotal).toBe('0.00')
  })

  it('carries a non-empty groupPath through unchanged', () => {
    const summary = buildGroupSummary([
      { id: 1, name: 'Cash', closingBalance: '100.00', groupPath: ['Current Assets', 'Cash-in-Hand'] },
    ])
    expect(summary.rows[0].groupPath).toEqual(['Current Assets', 'Cash-in-Hand'])
  })

  it('returns zeroed totals for an empty ledger list', () => {
    const summary = buildGroupSummary([])
    expect(summary).toEqual({ rows: [], debitTotal: '0.00', creditTotal: '0.00' })
  })
})
