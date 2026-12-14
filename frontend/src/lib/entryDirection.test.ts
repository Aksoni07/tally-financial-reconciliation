import { describe, it, expect } from 'vitest'
import { entryDirection } from './entryDirection'

describe('entryDirection', () => {
  it('classifies a negative amount as debit', () => {
    expect(entryDirection('-1000.00')).toBe('debit')
    expect(entryDirection('-5')).toBe('debit')
  })

  it('classifies a positive amount as credit', () => {
    expect(entryDirection('1000.00')).toBe('credit')
    expect(entryDirection('5')).toBe('credit')
  })

  it('classifies a zero amount separately from credit, in either written form', () => {
    expect(entryDirection('0')).toBe('zero')
    expect(entryDirection('0.00')).toBe('zero')
  })

  it('classifies a null amount as unavailable', () => {
    expect(entryDirection(null)).toBe('unavailable')
  })
})
