export type EntryDirection = 'debit' | 'credit' | 'zero' | 'unavailable'

/**
 * Classifies a signed ledger-entry amount by Debit/Credit direction — the same sign convention used
 * throughout this app (negative = Debit, positive = Credit). Shared by VoucherDetail.tsx (which has
 * shown this since before this function existed, as plain text) and GroupLedgerVouchers.tsx (which
 * splits it into separate Debit/Credit columns), so both pages agree on the exact same rule.
 */
export function entryDirection(amount: string | null): EntryDirection {
  if (amount === null) return 'unavailable'
  if (amount.startsWith('-')) return 'debit'
  if (amount === '0' || amount === '0.00') return 'zero'
  return 'credit'
}

/** Which Debit/Credit column an amount renders in. Zero and null/unavailable both default to the
 *  Credit side (same "non-negative defaults to Credit" convention used throughout this app, e.g.
 *  groupSummary.ts). Shared by GroupLedgerVouchers.tsx and VoucherDetail.tsx. */
export function amountColumn(amount: string | null): 'debit' | 'credit' {
  return entryDirection(amount) === 'debit' ? 'debit' : 'credit'
}

/** The column itself conveys Debit/Credit — showing the sign too would be redundant (and read as a
 *  double negative under "Debit"), so every Debit/Credit table in this app shows the unsigned magnitude. */
export function unsignedAmount(amount: string): string {
  return amount.startsWith('-') ? amount.slice(1) : amount
}
