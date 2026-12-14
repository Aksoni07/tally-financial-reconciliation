import type { LedgerVoucherMonth } from '../lib/api'
import { formatIndianAmountWithSide } from '../lib/format'
import { sumDecimalStrings } from '../lib/voucherSlip'

function negate(amount: string): string {
  return amount.startsWith('-') ? amount.slice(1) : `-${amount}`
}

/**
 * Tally's own "Ledger Vouchers" (single-month) screen footer: Opening Balance, Current Total (this
 * month's own net movement), and Closing Balance. Tally's own screen leaves these unlabelled, but every
 * other balance in this app carries a Dr/Cr suffix (see formatIndianAmountWithSide) to stay unambiguous,
 * so this does too. Current Total — the raw Credit-minus-Debit for the month — is always computable
 * from figures already on this page; Opening/Closing are omitted (shown as "—") only when the backend
 * couldn't establish a running balance at all (see LedgerVoucherMonthsTable's own closingBalance doc).
 */
export function MonthBalanceSummary({
  month,
  openingBalance,
}: {
  month: LedgerVoucherMonth
  /** This month's own opening balance — the previous shown month's closingBalance, or
   *  LedgerVoucherMonthsResult.openingBalance for the very first shown month. Null when unavailable. */
  openingBalance: string | null
}) {
  const currentTotal = sumDecimalStrings([month.creditTotal, negate(month.debitTotal)])
  return (
    <div className="flex justify-end">
      <dl className="w-full max-w-xs space-y-1.5 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-slate-500">Opening Balance</dt>
          <dd className="font-medium tabular-nums text-slate-900">
            {openingBalance === null ? <span className="text-slate-300">—</span> : formatIndianAmountWithSide(openingBalance)}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-slate-500">Current Total</dt>
          <dd className="font-medium tabular-nums text-slate-900">{formatIndianAmountWithSide(currentTotal)}</dd>
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-1.5 font-semibold text-slate-900">
          <dt>Closing Balance</dt>
          <dd className="tabular-nums">
            {month.closingBalance === null ? <span className="font-normal text-slate-300">—</span> : formatIndianAmountWithSide(month.closingBalance)}
          </dd>
        </div>
      </dl>
    </div>
  )
}
