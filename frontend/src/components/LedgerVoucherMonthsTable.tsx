import { AlertTriangle } from 'lucide-react'
import type { LedgerVoucherMonth } from '../lib/api'
import { formatIndianAmount, formatIndianAmountWithSide, formatTallyMonth } from '../lib/format'
import { sumDecimalStrings } from '../lib/voucherSlip'

/**
 * Tally's own Ledger Monthly Summary: one row per calendar month with activity, each clickable to
 * open that month's vouchers — same whole-row dark-yellow hover/click convention used throughout the
 * report drilldown pages (GroupDetail.tsx and friends). Shared by LedgerDetail.tsx (a ledger's whole
 * history) and GroupLedgerVouchers.tsx (one report's worth of a ledger's history) — the shape of the
 * data is identical, only its scope differs.
 *
 * The Closing Balance column (a running total, Tally-style Dr/Cr) only appears when the backend could
 * compute one — a ledger with no recorded opening balance, or one whose months don't start exactly
 * where that opening balance is anchored, has every month's closingBalance as null, and the column is
 * omitted entirely rather than shown all-blank.
 */
export function LedgerVoucherMonthsTable({
  months,
  closingBalanceVerified,
  onSelect,
}: {
  months: LedgerVoucherMonth[]
  closingBalanceVerified: boolean | null
  onSelect: (month: string) => void
}) {
  const debitGrandTotal = sumDecimalStrings(months.map((m) => m.debitTotal))
  const creditGrandTotal = sumDecimalStrings(months.map((m) => m.creditTotal))
  const showClosingBalance = months.some((m) => m.closingBalance !== null)

  return (
    <div className="overflow-hidden rounded-lg border border-l-4 border-slate-200 border-l-indigo-500 bg-white shadow-sm">
      <table className="w-full table-fixed text-sm">
        <colgroup>
          <col className={showClosingBalance ? 'w-[32%]' : 'w-[40%]'} />
          <col className={showClosingBalance ? 'w-[14%]' : 'w-[20%]'} />
          <col className={showClosingBalance ? 'w-[18%]' : 'w-[20%]'} />
          <col className={showClosingBalance ? 'w-[18%]' : 'w-[20%]'} />
          {showClosingBalance && <col className="w-[18%]" />}
        </colgroup>
        <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
          <tr>
            <th className="px-3 py-2 font-medium">Month</th>
            <th className="px-3 py-2 text-right font-medium">Vouchers</th>
            <th className="px-3 py-2 text-right font-medium">Debit</th>
            <th className="px-3 py-2 text-right font-medium">Credit</th>
            {showClosingBalance && (
              <th className="px-3 py-2 text-right font-medium">
                <span className="inline-flex items-center justify-end gap-1">
                  Closing Balance
                  {closingBalanceVerified === false && (
                    <span className="group relative inline-flex shrink-0 normal-case tracking-normal">
                      <AlertTriangle className="size-3.5 cursor-help text-amber-500" aria-hidden="true" />
                      <span
                        role="tooltip"
                        className="pointer-events-none absolute right-0 top-full z-20 mt-1.5 w-64 rounded-lg
                          border border-amber-200 bg-white p-2.5 text-xs leading-5 font-normal text-amber-900 opacity-0 shadow-lg
                          transition-opacity group-hover:pointer-events-auto group-hover:opacity-100"
                      >
                        The last month's running total doesn't match this ledger's own recorded closing balance —
                        shown as computed, not corrected.
                      </span>
                    </span>
                  )}
                </span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {months.map((m) => (
            <tr
              key={m.month}
              className="cursor-pointer transition-colors hover:bg-amber-300"
              onClick={() => onSelect(m.month)}
            >
              <td className="px-3 py-2 font-medium text-indigo-600">{formatTallyMonth(m.month)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-slate-700">{m.voucherCount}</td>
              <td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatIndianAmount(m.debitTotal)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatIndianAmount(m.creditTotal)}</td>
              {showClosingBalance && (
                <td className="px-3 py-2 text-right tabular-nums text-slate-900">
                  {m.closingBalance === null ? '' : formatIndianAmountWithSide(m.closingBalance)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-slate-300 bg-indigo-50 font-semibold text-slate-900">
            <td className="px-3 py-2">Total</td>
            <td className="px-3 py-2 text-right tabular-nums">{months.reduce((sum, m) => sum + m.voucherCount, 0)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(debitGrandTotal)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(creditGrandTotal)}</td>
            {/* Summing monthly closing balances would be meaningless — left blank, same "never show a
                number that isn't real" rule as everywhere else in this app. */}
            {showClosingBalance && <td className="px-3 py-2" />}
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
