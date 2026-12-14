import { useState } from 'react'
import { useParams, useSearchParams, Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, ChevronRight, Info, Loader2, ReceiptText } from 'lucide-react'
import {
  getSnapshotLedgerVouchers, getSnapshotLedgerVoucherMonths, getSnapshotChartDrilldown, getChartTree, ApiError,
} from '../lib/api'
import { findChartGroupByGuid, findGroupPath } from '../lib/chartTree'
import { amountColumn, unsignedAmount } from '../lib/entryDirection'
import { particularsLabel } from '../lib/particulars'
import { formatAmount, formatIndianAmountWithSide, formatTallyDate, formatTallyMonth } from '../lib/format'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { LedgerVoucherMonthsTable } from '../components/LedgerVoucherMonthsTable'
import { MonthBalanceSummary } from '../components/MonthBalanceSummary'
import { EntityHeaderCard } from '../components/EntityHeaderCard'

const PAGE_SIZE = 20

/**
 * Group Ledger Vouchers — /reports/group/:snapshotId/:lineOrder/ledger/:ledgerId. The last stop in the
 * Statement-row drill-down chain (Statement row -> Group Detail -> here), one level up from the existing
 * Voucher Detail page. Deliberately uses getSnapshotLedgerVouchers (period-scoped to this snapshot's
 * report window), not the extraction-wide getLedgerVouchers LedgerDetail.tsx uses — a different, already
 * existing page with different semantics (a ledger's whole voucher history, not one report's worth).
 *
 * Same Tally-style Ledger Monthly Summary drill-down as LedgerDetail.tsx: a ledger whose report-period
 * activity spans more than one month shows the month list first; one month's worth skips straight to
 * its vouchers. A Balance Sheet's scope is the whole financial-year-to-date, so this matters there even
 * when the report itself was extracted "as of" a single date — a P&L extracted for one month will
 * simply show that one month, since that is all the report itself covers.
 */
export function GroupLedgerVouchers() {
  const { snapshotId: snapshotIdParam, lineOrder: lineOrderParam, ledgerId: ledgerIdParam } =
    useParams<{ snapshotId: string; lineOrder: string; ledgerId: string }>()
  const snapshotId = Number(snapshotIdParam)
  const lineOrder = Number(lineOrderParam)
  const ledgerId = Number(ledgerIdParam)
  const valid = [snapshotId, lineOrder, ledgerId].every((n) => Number.isInteger(n) && n > 0)
  const [page, setPage] = useState(0)
  const navigate = useNavigate()
  // The sub-group level this ledger was opened from, if any below the report line's top-level match
  // — carried as a query param (not a path segment) since it only steers the "Back to group" link.
  // "month" is a second, independent query param — which month's vouchers (if any) are open below.
  const [searchParams, setSearchParams] = useSearchParams()
  const groupGuid = searchParams.get('group')
  const backToGroupUrl = groupGuid
    ? `/reports/group/${snapshotId}/${lineOrder}/subgroup/${groupGuid}`
    : `/reports/group/${snapshotId}/${lineOrder}`

  const monthsQuery = useQuery({
    queryKey: ['snapshot-ledger-voucher-months', snapshotId, ledgerId],
    queryFn: () => getSnapshotLedgerVoucherMonths(snapshotId, ledgerId),
    enabled: valid,
    retry: false,
  })
  const months = monthsQuery.data?.months ?? []
  // A single month's worth of activity has nothing to list, so skip straight to its vouchers.
  const monthParam = searchParams.get('month')
  const selectedMonth = monthParam ?? (months.length === 1 ? months[0].month : null)

  const openMonth = (month: string) => {
    setPage(0)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('month', month)
      return next
    })
  }
  const backToMonths = () => {
    setPage(0)
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('month')
      return next
    })
  }

  const query = useQuery({
    queryKey: ['snapshot-ledger-vouchers', snapshotId, ledgerId, selectedMonth, page],
    queryFn: () => getSnapshotLedgerVouchers(snapshotId, ledgerId, { limit: PAGE_SIZE, offset: page * PAGE_SIZE, month: selectedMonth! }),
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

  // Same two-step lookup GroupDetail.tsx uses to turn (snapshotId, lineOrder) into a group hierarchy,
  // reused here so this page's breadcrumb can show the full chain down to the ledger, not just one
  // "Back to group" link.
  const metadata = useQuery({
    queryKey: ['snapshot-chart-drilldown', snapshotId],
    queryFn: () => getSnapshotChartDrilldown(snapshotId),
    enabled: valid,
    retry: false,
  })
  const match = metadata.data?.groups.find((g) => g.lineOrder === lineOrder) ?? null
  const chartTree = useQuery({
    queryKey: ['snapshot-chart-tree', metadata.data?.chartExtractionId],
    queryFn: () => getChartTree(metadata.data!.chartExtractionId!),
    enabled: valid && metadata.data?.chartExtractionId !== null && metadata.data?.chartExtractionId !== undefined,
    retry: false,
  })
  const groupPath = (() => {
    if (!match || !chartTree.data) return null
    const rootGroup = findChartGroupByGuid(chartTree.data.roots, match.chartGroupGuid)
      ?? findChartGroupByGuid(chartTree.data.unplaced.groups, match.chartGroupGuid)
    if (!rootGroup) return null
    return findGroupPath(rootGroup, groupGuid ?? rootGroup.guid)
  })()

  if (!valid) {
    return <p className="text-sm text-red-700">Invalid ledger link.</p>
  }

  return (
    <div className="max-w-5xl space-y-4">
      <Link
        to={backToGroupUrl}
        className="flex items-center gap-1 text-sm text-indigo-600 hover:underline"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to group
      </Link>

      {groupPath && monthsQuery.data && (
        <nav className="flex flex-wrap items-center gap-1 text-sm text-slate-500" aria-label="Ledger breadcrumb">
          {groupPath.map((group, index) => {
            const to = index === 0
              ? `/reports/group/${snapshotId}/${lineOrder}`
              : `/reports/group/${snapshotId}/${lineOrder}/subgroup/${group.guid}`
            return (
              <span key={group.guid} className="flex items-center gap-1">
                {index > 0 && <ChevronRight className="size-3.5 text-slate-300" aria-hidden="true" />}
                <Link to={to} className="text-indigo-600 hover:underline">{group.name}</Link>
              </span>
            )
          })}
          <ChevronRight className="size-3.5 text-slate-300" aria-hidden="true" />
          <span className="font-semibold text-slate-700">{monthsQuery.data.chartLedgerName}</span>
        </nav>
      )}

      {monthsQuery.isLoading && (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading vouchers...
        </div>
      )}

      {monthsQuery.isError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertTriangle className="size-4 shrink-0" />
          {monthsQuery.error instanceof ApiError ? monthsQuery.error.message : 'Could not load vouchers for this ledger.'}
        </div>
      )}

      {monthsQuery.data && (
        <>
          <EntityHeaderCard
            icon={ReceiptText}
            title={monthsQuery.data.chartLedgerName}
            companyName={monthsQuery.data.companyName}
            periodLabel={
              monthsQuery.data.balanceFromDate && monthsQuery.data.balanceToDate
                ? `${formatTallyDate(monthsQuery.data.balanceFromDate)} to ${formatTallyDate(monthsQuery.data.balanceToDate)}`
                : undefined
            }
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
                <p className="font-medium text-slate-700">No vouchers are definitively matched to this ledger for this report.</p>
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

              {query.isLoading && (
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
                  <Loader2 className="size-4 animate-spin" />
                  Loading vouchers...
                </div>
              )}

              {query.isError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                  <AlertTriangle className="size-4 shrink-0" />
                  {query.error instanceof ApiError ? query.error.message : 'Could not load vouchers for this ledger.'}
                </div>
              )}

              {query.data && (
                <>
                  <ResponsiveTable>
                    <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Particulars</th>
                        <th className="px-3 py-2">Vch Type</th>
                        <th className="px-3 py-2">Vch No.</th>
                        <th className="px-3 py-2 text-right">Debit</th>
                        <th className="px-3 py-2 text-right">Credit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {query.data.vouchers.map((v) => {
                        const column = amountColumn(v.entry.amount)
                        const unsigned = v.entry.amount === null ? null : unsignedAmount(v.entry.amount)
                        const to = `/vouchers/${v.voucherExtractionId}/${v.voucherId}`
                        return (
                          <tr
                            key={`${v.voucherId}:${v.entry.entryId}`}
                            className="cursor-pointer transition-colors hover:bg-amber-300"
                            onClick={() => navigate(to)}
                          >
                            <td className="px-3 py-2">
                              <Link to={to} className="text-indigo-600 hover:underline">
                                {formatTallyDate(v.voucherDate)}
                              </Link>
                            </td>
                            <td className="px-3 py-2" title={v.contraLedgers.length > 1 ? v.contraLedgers.join(', ') : undefined}>
                              {particularsLabel(v.contraLedgers)}
                            </td>
                            <td className="px-3 py-2">{v.voucherType}</td>
                            <td className="px-3 py-2">{v.voucherNumber ?? '—'}</td>
                            <td className="px-3 py-2 text-right tabular-nums">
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
                      {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, query.data.total)} of {query.data.total}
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
                        disabled={(page + 1) * PAGE_SIZE >= query.data.total}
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
