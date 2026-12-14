import { describe, it, expect } from 'vitest'
import { buildVoucherSlipTotals, sumQuantities } from './voucherSlip'

describe('buildVoucherSlipTotals', () => {
  it('sums debit and credit ledger entries separately, unsigned', () => {
    const totals = buildVoucherSlipTotals(
      [{ amount: '-151040.00' }, { amount: '118000.00' }, { amount: '33040.00' }],
      [],
    )
    expect(totals.debitTotal).toBe('151040.00')
    expect(totals.creditTotal).toBe('151040.00')
  })

  it('items total is the sum of |each item|, never a signed cancellation', () => {
    // A sale (positive) mixed with a return (negative) must not net out to a smaller, misleading total.
    const totals = buildVoucherSlipTotals([], [
      { amount: '48000.00', actualQty: '20 Pcs', billedQty: '20 Pcs' },
      { amount: '-70000.00', actualQty: '20 Pcs', billedQty: '20 Pcs' },
    ])
    expect(totals.itemsTotal).toBe('118000.00')
  })

  it('a blank (null) amount contributes nothing, not zero-as-a-row', () => {
    const totals = buildVoucherSlipTotals(
      [{ amount: null }, { amount: '100.00' }],
      [{ amount: null, actualQty: null, billedQty: null }],
    )
    expect(totals.creditTotal).toBe('100.00')
    expect(totals.debitTotal).toBe('0.00')
    expect(totals.itemsTotal).toBe('0.00')
  })

  it('an unbalanced voucher is shown honestly — the two totals simply differ, never padded to match', () => {
    const totals = buildVoucherSlipTotals([{ amount: '-100.00' }, { amount: '90.00' }], [])
    expect(totals.debitTotal).toBe('100.00')
    expect(totals.creditTotal).toBe('90.00')
  })

  it('exact cents — 0.10 + 0.20 sums to 0.30, no floating-point drift', () => {
    const totals = buildVoucherSlipTotals([], [
      { amount: '0.10', actualQty: null, billedQty: null },
      { amount: '0.20', actualQty: null, billedQty: null },
    ])
    expect(totals.itemsTotal).toBe('0.30')
  })

  it('no entries at all → every amount total is 0.00 and every quantity total is null, not NaN or a guess', () => {
    const totals = buildVoucherSlipTotals([], [])
    expect(totals).toEqual({
      itemsTotal: '0.00', debitTotal: '0.00', creditTotal: '0.00',
      actualQtyTotal: null, billedQtyTotal: null,
    })
  })

  it('sums Actual and Billed quantities independently, Tally-style ("400 Pcs")', () => {
    const totals = buildVoucherSlipTotals([], [
      { amount: '6000.00', actualQty: '200 Pcs', billedQty: '200 Pcs' },
      { amount: '40000.00', actualQty: '200 Pcs', billedQty: '150 Pcs' },
    ])
    expect(totals.actualQtyTotal).toBe('400 Pcs')
    expect(totals.billedQtyTotal).toBe('350 Pcs')
  })
})

describe('sumQuantities', () => {
  it('sums whole-number quantities sharing the same unit', () => {
    expect(sumQuantities(['200 Pcs', '200 Pcs'])).toBe('400 Pcs')
  })

  it('sums decimal quantities exactly, scaling to the widest precision seen', () => {
    expect(sumQuantities(['2.5 Kg', '1.25 Kg'])).toBe('3.75 Kg')
  })

  it('returns null when units differ, never guessing a combined figure', () => {
    expect(sumQuantities(['200 Pcs', '5 Kg'])).toBe(null)
  })

  it('returns null when any quantity is blank, rather than silently undercounting', () => {
    expect(sumQuantities(['200 Pcs', null])).toBe(null)
  })

  it('returns null for an empty list', () => {
    expect(sumQuantities([])).toBe(null)
  })

  it('returns null for an unparseable quantity string', () => {
    expect(sumQuantities(['200 Pcs', 'garbage'])).toBe(null)
  })
})
