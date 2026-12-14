import { describe, it, expect } from 'vitest'
import { xmlOnlySubtotalNote } from './subtotalNotes'

describe('xmlOnlySubtotalNote', () => {
  it('returns a note for "Cost of Sales :" (the verified, trailing-colon label Tally sends)', () => {
    expect(xmlOnlySubtotalNote('Cost of Sales :')).toMatch(/does not print it as its own row/)
  })

  it('matches regardless of case, surrounding whitespace, or a trailing colon', () => {
    expect(xmlOnlySubtotalNote('cost of sales')).not.toBeNull()
    expect(xmlOnlySubtotalNote('  Cost Of Sales  ')).not.toBeNull()
    expect(xmlOnlySubtotalNote('COST OF SALES:')).not.toBeNull()
  })

  it('returns null for ordinary section totals that do appear on screen', () => {
    expect(xmlOnlySubtotalNote('Sales Accounts')).toBeNull()
    expect(xmlOnlySubtotalNote('Indirect Expenses')).toBeNull()
    expect(xmlOnlySubtotalNote('Capital Account')).toBeNull()
  })

  it('returns null for detail lines and unrelated labels', () => {
    expect(xmlOnlySubtotalNote('Opening Stock')).toBeNull()
    expect(xmlOnlySubtotalNote('Rent')).toBeNull()
  })
})
