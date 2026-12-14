import { describe, it, expect } from 'vitest'
import { particularsLabel } from './particulars'

describe('particularsLabel', () => {
  it('shows the single contra ledger name when there is exactly one', () => {
    expect(particularsLabel(['Cash'])).toBe('Cash')
  })

  it('shows "Sundries" when a voucher splits across more than one contra ledger — matching the real Tally screen convention, not a comma-joined list', () => {
    expect(particularsLabel(['Cash', 'Sundry Debtors'])).toBe('Sundries')
    expect(particularsLabel(['Cash', 'Sundry Debtors', 'Bank'])).toBe('Sundries')
  })

  it('shows a dash when there is no contra ledger at all', () => {
    expect(particularsLabel([])).toBe('—')
  })
})
