import { useState } from 'react'
import { useParams, useSearchParams, Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, ChevronRight, Info, Loader2, Landmark } from 'lucide-react'
import { getLedgerVouchers, getLedgerVoucherMonths, ApiError } from '../lib/api'
import { formatAmount, formatIndianAmountWithSide, formatTallyDate, formatTallyMonth } from '../lib/format'
import { amountColumn, unsignedAmount } from '../lib/entryDirection'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { LedgerVoucherMonthsTable } from '../components/LedgerVoucherMonthsTable'
import { MonthBalanceSummary } from '../components/MonthBalanceSummary'
import { EntityHeaderCard } from '../components/EntityHeaderCard'

const PAGE_SIZE = 20

/**
 * Ledger Detail — /chart-of-accounts/ledgers/:ledgerId. Primarily a voucher-navigation page, not a
 * balance-display page — opening/closing balances live on the Chart of Accounts tree. A ledger with
 * zero vouchers isn't an error: it means no voucher entry matched this ledger unambiguously.
 *
 * Mirrors TallyPrime's own "Ledger Monthly Summary" screen: a ledger spanning more than one month
 * shows a month-by-month list first (voucher count + Debit/Credit total), and clicking a month opens
 * its vouchers — rather than one long flat, paginated list. A ledger whose activity falls inside a
 * single month skips straight to that month's vouchers, since there is no real list to show.
 */
export function LedgerDetail() {
  const { ledgerId: ledgerIdParam } = useParams<{ ledgerId: string }>()
  const ledgerId = Number(ledgerIdParam)
  const valid = Number.isInteger(ledgerId) && ledgerId > 0
  const [page, setPage] = useState(0)
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const monthParam = searchParams.get('month')

  const monthsQuery = useQuery({
    queryKey: ['chart-ledger-voucher-months', ledgerId],
    queryFn: () => getLedgerVoucherMonths(ledgerId),
    enabled: valid,
    retry: false,
  })

  const months = monthsQuery.data?.months ?? []
  // A single month's worth of activity has nothing to list, so skip straight to its vouchers.
  const selectedMonth = monthParam ?? (months.length === 1 ? months[0].month : null)

  const openMonth = (month: string) => {
    setPage(0)
    setSearchParams({ month })
  }
  const backToMonths = () => {
    setPage(0)
    setSearchParams({})
  }

  const vouchersQuery = useQuery({
    queryKey: ['chart-ledger-vouchers', ledgerId, selectedMonth, page],
    queryFn: () => getLedgerVouchers(ledgerId, { limit: PAGE_SIZE, offset: page * PAGE_SIZE, month: selectedMonth! }),
    enabled: valid && selectedMonth !== null,
    retry: false,
  })

  const selectedMonthIndex = selectedMonth === null ? -1 : months.findIndex((m) => m.month === selectedMonth)
  const selectedMonthEntry = selectedMonthIndex >= 0 ? months[selectedMonthIndex] : undefined
  // A month's own opening balance is the previous shown month's closing balance — or, for the very
  // first shown month, the ledger's own recorded opening balance (months in between with zero activity
  // are never in this list at all, so nothing is skipped over).
  const openingForSelectedMonth = selectedMonthIndex === 0
    ? (monthsQuery.data?.openingBalance ?? null)
    : selectedMonthIndex > 0 ? months[selectedMonthIndex - 1].closingBalance : null

  if (!valid) {
    return <p className="text-sm text-red-700">Invalid ledger link.</p>
  }

  return (
    <div className="max-w-5xl space-y-4">
      <nav className="flex flex-wrap items-center gap-1 text-sm text-slate-500" aria-label="Ledger breadcrumb">
        <Link
          to={monthsQuery.data ? `/chart-of-accounts?extraction=${monthsQuery.data.chartExtractionId}` : '/chart-of-accounts'}
          className="text-blue-600 hover:underline"
        >
          Chart of Accounts
        </Link>
        {monthsQuery.data && (
          <>
            <ChevronRight className="size-3.5 text-slate-300" aria-hidden="true" />
            <span className="font-semibold text-slate-700">{monthsQuery.data.chartLedgerName}</span>
          </>
        )}
      </nav>

      {monthsQuery.isLoading && (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading ledger...
        </div>
      )}

      {monthsQuery.isError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertTriangle className="size-4 shrink-0" />
          {monthsQuery.error instanceof ApiError
            ? monthsQuery.error.message
            : 'Could not load vouchers for this ledger.'}
        </div>
      )}

      {monthsQuery.data && (
        <>
          <EntityHeaderCard
            icon={Landmark}
            title={monthsQuery.data.chartLedgerName}
            companyName={monthsQuery.data.companyName}
            periodLabel={
              monthsQuery.data.balanceFromDate && monthsQuery.data.balanceToDate
                ? `${formatTallyDate(monthsQuery.data.balanceFromDate)} to ${formatTallyDate(monthsQuery.data.balanceToDate)}`
                : <span className="italic text-slate-300">Not recorded</span>
            }
            details={[
              { label: 'Ledger GUID', value: monthsQuery.data.chartLedgerGuid },
              { label: 'Chart extraction', value: `#${monthsQuery.data.chartExtractionId}` },
            ]}
          />

          {months.length === 0 ? (
            monthsQuery.data.carriedForwardBalance !== null ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 p-8 text-center text-sm text-blue-900">
                <Info className="size-5 text-blue-400" />
                <p className="font-medium">
                  Carried forward: {formatIndianAmountWithSide(monthsQuery.data.carriedForwardBalance)}
                </p>
                <p className="max-w-md text-xs text-blue-700">
                  This ledger has no voucher activity in this period — its opening and closing balances
                  are identical, so the whole figure is simply brought forward from before this period,
                  not a voucher this report is somehow missing.
                </p>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                <Info className="size-5 text-slate-300" />
                <p className="font-medium text-slate-700">No vouchers are definitively matched to this ledger.</p>
                <p className="max-w-md text-xs text-slate-400">
                  A voucher entry is only ever linked here when its ledger name matched exactly one chart
                  ledger in this extraction. If this ledger's name is ambiguous elsewhere (shared by more
                  than one chart ledger), affected voucher entries are never guessed into a ledger — see
                  those entries' own Voucher Detail page, where they show an AMBIGUOUS match status
                  instead.
                </p>
              </div>
            )
          ) : selectedMonth === null ? (
            <LedgerVoucherMonthsTable
              months={months}
              closingBalanceVerified={monthsQuery.data.closingBalanceVerified}
              onSelect={openMonth}
            />
          ) : (
            <>
              {months.length > 1 && (
                <button
                  type="button"
                  onClick={backToMonths}
                  className="flex items-center gap-1 text-sm text-indigo-600 hover:underline"
                >
                  <ArrowLeft className="size-3.5" aria-hidden="true" />
                  Back to months — currently viewing {formatTallyMonth(selectedMonth)}
                </button>
              )}

              {vouchersQuery.isLoading && (
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
                  <Loader2 className="size-4 animate-spin" />
                  Loading vouchers...
                </div>
              )}

              {vouchersQuery.isError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                  <AlertTriangle className="size-4 shrink-0" />
                  {vouchersQuery.error instanceof ApiError
                    ? vouchersQuery.error.message
                    : 'Could not load vouchers for this ledger.'}
                </div>
              )}

              {vouchersQuery.data && (
                <>
                  <ResponsiveTable>
                    <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Vch Type</th>
                        <th className="px-3 py-2">Vch No.</th>
                        <th className="px-3 py-2 text-right">Debit</th>
                        <th className="px-3 py-2 text-right">Credit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {vouchersQuery.data.vouchers.map((v) => {
                        const column = amountColumn(v.entry.amount)
                        const unsigned = v.entry.amount === null ? null : unsignedAmount(v.entry.amount)
                        const to = `/vouchers/${v.voucherExtractionId}/${v.voucherId}`
                        return (
                        <tr
                          key={v.voucherId}
                          className="cursor-pointer transition-colors hover:bg-amber-300"
                          onClick={() => navigate(to)}
                        >
                          <td className="px-3 py-2">
                            <Link
                              to={to}
                              className="text-blue-600 hover:underline"
                            >
                              {v.voucherDate}
                            </Link>
                          </td>
                          <td className="px-3 py-2">{v.voucherType}</td>
                          <td className="px-3 py-2">{v.voucherNumber ?? '—'}</td>
                          <td className={`px-3 py-2 text-right tabular-nums ${column === 'debit' && unsigned === null ? 'text-slate-400' : ''}`}>
                            {column === 'debit' ? formatAmount(unsigned) : ''}
                          </td>
                          <td className={`px-3 py-2 text-right tabular-nums ${column === 'credit' && unsigned === null ? 'text-slate-400' : ''}`}>
                            {column === 'credit' ? formatAmount(unsigned) : ''}
                          </td>
                        </tr>
                        )
                      })}
                    </tbody>
                  </ResponsiveTable>

                  {selectedMonthEntry && <MonthBalanceSummary month={selectedMonthEntry} openingBalance={openingForSelectedMonth} />}

                  <div className="flex items-center justify-between text-sm text-slate-500">
                    <span>
                      {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, vouchersQuery.data.total)} of{' '}
                      {vouchersQuery.data.total}
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={page === 0}
                        onClick={() => setPage((p) => p - 1)}
                        className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={(page + 1) * PAGE_SIZE >= vouchersQuery.data.total}
                        onClick={() => setPage((p) => p + 1)}
                        className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
