export interface GroupSummaryRow {
  id: number
  name: string
  /** Sub-groups between the group this summary was built for and this ledger — see FlatLedger in lib/chartTree.ts. */
  groupPath: string[]
  /** Which amount column this ledger's balance belongs in. `amount` itself can still be null (a ledger
   *  with no recorded closing balance) — `side` is which column renders "Blank" for it; the other
   *  column renders nothing at all for this row. */
  side: 'debit' | 'credit'
  amount: string | null
}

export interface GroupSummary {
  /** One row per ledger, in the order given — callers are expected to pre-sort (e.g. vouchers-first,
   *  then alphabetical). Verified against TallyPrime's own Group Summary screen: it is a SINGLE list,
   *  not two separate Debit/Credit blocks like the Trading/P&L/Balance Sheet statements — e.g. for
   *  Sales Accounts, "Sales Return" (Debit, 3,500.00) sits in alphabetical sequence among the Credit
   *  ledgers (GST Sales, Sales, Sales East, ...), not pulled into its own section. */
  rows: GroupSummaryRow[]
  /** Independent column sums — unlike tallyStatement.ts/tallyBalanceSheet.ts, Tally's own Group Summary
   *  screen does NOT pad one side to balance the other (verified live: the real screen shows Debit
   *  3,500.00 against Credit 1,61,25,756.60, wildly unequal, with no computed balancing row). */
  debitTotal: string
  creditTotal: string
}

export function absAmount(amount: string): string {
  return amount.startsWith('-') ? amount.slice(1) : amount
}

/** Exact decimal-to-cents conversion (never Number()/parseFloat), same approach as tallyStatement.ts. */
function toCents(amount: string): bigint {
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  const [intPart, decPart = ''] = unsigned.split('.')
  const cents = BigInt(intPart || '0') * 100n + BigInt((decPart + '00').slice(0, 2))
  return negative ? -cents : cents
}

function fromCents(cents: bigint): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}

function sumCents(rows: GroupSummaryRow[]): bigint {
  return rows.reduce((sum, r) => sum + (r.amount === null ? 0n : toCents(r.amount)), 0n)
}

/**
 * Builds a TallyPrime-style "Group Summary" (one Particulars list, Debit | Credit amount columns) from
 * a chart group's ledgers. Side classification verified live against TallyPrime's own Sales Accounts
 * group: every ledger with a positive ClosingBalance (GST Sales, Sales, Sales East, ...) is Credit; the
 * one with a negative balance (Sales Return, -3500.00) is Debit — same convention used throughout this
 * app. A ledger with no closing balance defaults to the Credit side, same null->right-side convention
 * as tallyStatement.ts, and renders "Blank" rather than being omitted.
 */
export function buildGroupSummary(
  ledgers: { id: number; name: string; closingBalance: string | null; groupPath?: string[] }[],
): GroupSummary {
  const rows: GroupSummaryRow[] = ledgers.map((ledger) => {
    const negative = ledger.closingBalance !== null && ledger.closingBalance.startsWith('-')
    return {
      id: ledger.id,
      name: ledger.name,
      groupPath: ledger.groupPath ?? [],
      side: negative ? 'debit' : 'credit',
      amount: ledger.closingBalance === null ? null : absAmount(ledger.closingBalance),
    }
  })
  return {
    rows,
    debitTotal: fromCents(sumCents(rows.filter((r) => r.side === 'debit'))),
    creditTotal: fromCents(sumCents(rows.filter((r) => r.side === 'credit'))),
  }
}
