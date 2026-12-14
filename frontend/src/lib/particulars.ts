/**
 * A ledger-page "Particulars" cell: the name of the single other (contra) ledger on a voucher, or
 * TallyPrime's own convention — "Sundries" — when a voucher splits across more than one other ledger.
 * One label per voucher row; never expands into extra rows for extra contra ledgers.
 */
export function particularsLabel(contraLedgers: string[]): string {
  if (contraLedgers.length === 0) return '—'
  if (contraLedgers.length === 1) return contraLedgers[0]
  return 'Sundries'
}
