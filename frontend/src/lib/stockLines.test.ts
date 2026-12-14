import { describe, it, expect } from 'vitest'
import { stockDrilldownDirection } from './stockLines'

describe('stockDrilldownDirection', () => {
  it('matches a plain label with no prefix', () => {
    expect(stockDrilldownDirection('Opening Stock')).toBe('opening')
    expect(stockDrilldownDirection('Closing Stock')).toBe('closing')
  })

  it('matches a label carrying Tally\'s own Add:/Less: Trading Account prefix', () => {
    expect(stockDrilldownDirection('Less: Closing Stock')).toBe('closing')
    expect(stockDrilldownDirection('Add: Opening Stock')).toBe('opening')
  })

  it('an unrelated label matches neither', () => {
    expect(stockDrilldownDirection('Sales Accounts')).toBe(null)
    expect(stockDrilldownDirection('Add: Purchase Accounts')).toBe(null)
    expect(stockDrilldownDirection('Sundry Debtors')).toBe(null)
  })

  it('"Opening Stock" is checked before "Closing Stock", but the two never actually collide', () => {
    // Guards the implementation order: if a label somehow contained both substrings, opening wins.
    expect(stockDrilldownDirection('Opening Stock and Closing Stock')).toBe('opening')
  })
})
