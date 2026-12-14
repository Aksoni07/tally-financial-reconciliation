import { describe, it, expect } from 'vitest'
import { formatIndianAmount, formatIndianAmountWithSide, formatTallyDate, formatTallyMonth, formatFetchedDate, stripAddLessPrefix } from './format'

describe('formatIndianAmount', () => {
  it('groups by 2 digits after the first 3, matching TallyPrime\'s own screen', () => {
    // Verified against the real on-screen "Profit & Loss A/c" report for Venkateshwara Traders.
    expect(formatIndianAmount('15828135.60')).toBe('1,58,28,135.60')
    expect(formatIndianAmount('2462483.00')).toBe('24,62,483.00')
    expect(formatIndianAmount('626347.74')).toBe('6,26,347.74')
    expect(formatIndianAmount('704071.00')).toBe('7,04,071.00')
  })

  it('leaves amounts under 1,000 ungrouped', () => {
    expect(formatIndianAmount('347.74')).toBe('347.74')
    expect(formatIndianAmount('47.00')).toBe('47.00')
  })

  it('preserves the negative sign without affecting grouping', () => {
    expect(formatIndianAmount('-2462483.00')).toBe('-24,62,483.00')
  })

  it('renders null as "Blank", same convention as formatAmount', () => {
    expect(formatIndianAmount(null)).toBe('Blank')
  })

  it('handles amounts with no decimal part', () => {
    expect(formatIndianAmount('1500000')).toBe('15,00,000')
  })
})

describe('formatIndianAmountWithSide', () => {
  it('a negative amount renders unsigned with a trailing "Dr" — never a leading minus sign', () => {
    // Real figure: Current Assets reported as -3959004.80 (see GroupDetail.tsx's header box).
    expect(formatIndianAmountWithSide('-3959004.80')).toBe('39,59,004.80 Dr')
  })

  it('a non-negative amount renders unsigned with a trailing "Cr", matching TallyPrime\'s own screen (e.g. "30,00,000.00 Cr")', () => {
    expect(formatIndianAmountWithSide('3000000.00')).toBe('30,00,000.00 Cr')
  })

  it('zero defaults to "Cr", same non-negative-defaults-to-Credit convention used throughout this app', () => {
    expect(formatIndianAmountWithSide('0.00')).toBe('0.00 Cr')
  })

  it('renders null as "Blank", with no side suffix', () => {
    expect(formatIndianAmountWithSide(null)).toBe('Blank')
  })
})

describe('formatTallyDate', () => {
  it('matches TallyPrime\'s own screen format: no leading zero on the day, 3-letter month, 2-digit year', () => {
    // Verified against the real on-screen "Profit & Loss A/c" report for Venkateshwara Traders.
    expect(formatTallyDate('2020-04-01')).toBe('1-Apr-20')
    expect(formatTallyDate('2021-03-31')).toBe('31-Mar-21')
    expect(formatTallyDate('2020-10-02')).toBe('2-Oct-20')
    expect(formatTallyDate('2021-01-01')).toBe('1-Jan-21')
  })

  it('does not shift the date (plain string split, no Date/timezone parsing)', () => {
    expect(formatTallyDate('2020-12-31')).toBe('31-Dec-20')
    expect(formatTallyDate('2021-01-01')).toBe('1-Jan-21')
  })
})

describe('formatTallyMonth', () => {
  it('formats a first-of-month date as TallyPrime\'s Ledger Monthly Summary does, e.g. "Apr-24"', () => {
    expect(formatTallyMonth('2024-04-01')).toBe('Apr-24')
    expect(formatTallyMonth('2020-12-01')).toBe('Dec-20')
    expect(formatTallyMonth('2021-01-01')).toBe('Jan-21')
  })
})

describe('formatFetchedDate', () => {
  it('drops the time, sub-second precision, and UTC offset, keeping just the Tally-style date', () => {
    expect(formatFetchedDate('2026-11-18 12:10:51.600971+05:30')).toBe('18-Nov-26')
  })

  it('handles a "T"-separated ISO timestamp the same way', () => {
    expect(formatFetchedDate('2026-11-18T12:10:51.600Z')).toBe('18-Nov-26')
  })
})

describe('stripAddLessPrefix', () => {
  it('strips a real "Add: "/"Less: " Trading Account prefix, verified against a live P&L response', () => {
    expect(stripAddLessPrefix('Add: Purchase Accounts')).toBe('Purchase Accounts')
    expect(stripAddLessPrefix('Less: Closing Stock')).toBe('Closing Stock')
  })

  it('is case-insensitive on the prefix itself, but never touches the rest of the label', () => {
    expect(stripAddLessPrefix('ADD: Purchase Accounts')).toBe('Purchase Accounts')
    expect(stripAddLessPrefix('less:Closing Stock')).toBe('Closing Stock')
  })

  it('leaves a label with no prefix completely unchanged', () => {
    expect(stripAddLessPrefix('Sales Accounts')).toBe('Sales Accounts')
    expect(stripAddLessPrefix('Opening Stock')).toBe('Opening Stock')
  })

  it('never strips "add"/"less" appearing mid-label, only a true leading prefix', () => {
    expect(stripAddLessPrefix('Additional Charges')).toBe('Additional Charges')
    expect(stripAddLessPrefix('Lessee Deposits')).toBe('Lessee Deposits')
  })
})
