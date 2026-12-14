import { useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, Info, Loader2, Package } from 'lucide-react'
import {
  getSnapshotStockDrilldown, postStockExtraction, type StockItemRow,
} from '../lib/api'
import { EntityHeaderCard } from '../components/EntityHeaderCard'
import { formatIndianAmount, formatTallyDate } from '../lib/format'

type Direction = 'opening' | 'closing'
const PAGE_SIZE = 25

/** Same exact-cents-in-BigInt approach as groupSummary.ts/chartTree.ts — never float addition
 *  on money. A locally-scoped copy rather than a shared import, consistent with how this same
 *  small pattern already exists more than once in this codebase. */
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

/**
 * /reports/:snapshotId/stock/:direction — drill-down into the individual stock items behind a
 * statement's "Opening Stock"/"Closing Stock" line (clicked directly on the P&L/Balance Sheet
 * statement, or via an orphan row on the Group Detail page). A stock extraction is a standalone
 * dataset (same as Chart of Accounts), not produced automatically by report extraction — if none
 * exists yet for this exact company/period, this page offers to create one on the spot.
 */
export function StockDrilldown() {
  const { snapshotId: snapshotIdParam, direction: directionParam } = useParams<{
    snapshotId: string; direction: string
  }>()
  const snapshotId = Number(snapshotIdParam)
  const direction: Direction = directionParam === 'opening' ? 'opening' : 'closing'
  const valid = Number.isInteger(snapshotId) && snapshotId > 0 &&
    (directionParam === 'opening' || directionParam === 'closing')
  const queryClient = useQueryClient()

  const drilldown = useQuery({
    queryKey: ['snapshot-stock-drilldown', snapshotId],
    queryFn: () => getSnapshotStockDrilldown(snapshotId),
    enabled: valid,
    retry: false,
  })

  const extract = useMutation({
    mutationFn: postStockExtraction,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['snapshot-stock-drilldown', snapshotId] })
    },
  })

  if (!valid) {
    return <p className="text-sm text-red-700">Invalid stock drill-down link.</p>
  }

  const backTo = `/reports/${snapshotId}`
  const title = direction === 'opening' ? 'Opening Stock' : 'Closing Stock'

  return (
    <div className="max-w-5xl space-y-4">
      <Link to={backTo} className="flex items-center gap-1 text-sm text-indigo-600 hover:underline">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to statement
      </Link>

      {drilldown.isLoading && (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading stock items...
        </div>
      )}

      {drilldown.isError && (
        <p role="alert" className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle className="size-4 shrink-0" />
          {drilldown.error instanceof Error ? drilldown.error.message : 'Could not load this stock drill-down.'}
        </p>
      )}

      {drilldown.data && (
        <>
          <EntityHeaderCard
            icon={Package}
            title={title}
            companyName={drilldown.data.companyName}
            periodLabel={`${formatTallyDate(drilldown.data.fromDate)} to ${formatTallyDate(drilldown.data.toDate)}`}
          />

          {drilldown.data.stockExtractionId === null ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
              <p className="flex items-center justify-center gap-1.5 text-sm text-slate-500">
                <Info className="size-4 shrink-0" aria-hidden="true" />
                No stock item extraction is linked to this exact period yet.
              </p>
              <button
                type="button"
                disabled={extract.isPending}
                onClick={() => extract.mutate({
                  companyName: drilldown.data.companyName,
                  fromDate: drilldown.data.fromDate,
                  toDate: drilldown.data.toDate,
                })}
                className="mt-3 inline-flex items-center gap-2 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {extract.isPending && <Loader2 className="size-4 animate-spin" />}
                Extract stock items now
              </button>
              {extract.isError && (
                <p className="mt-2 text-xs text-red-700">
                  {extract.error instanceof Error ? extract.error.message : 'Extraction failed.'}
                </p>
              )}
            </div>
          ) : (
            <StockItemTable key={direction} items={drilldown.data.items ?? []} direction={direction} />
          )}
        </>
      )}
    </div>
  )
}

function StockItemTable({ items, direction }: { items: StockItemRow[]; direction: Direction }) {
  const [page, setPage] = useState(0)

  if (items.length === 0) {
    return <p className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No stock items were returned for this period.</p>
  }

  const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name))
  const qty = (i: StockItemRow) => (direction === 'opening' ? i.rawOpeningQty : i.rawClosingQty)
  const value = (i: StockItemRow) => (direction === 'opening' ? i.openingValue : i.closingValue)

  // Grand Total always covers every item, regardless of which page is shown — only the rendered
  // rows are paginated, never the figure they're supposed to add up to.
  let debitCents = 0n
  let creditCents = 0n
  for (const i of sorted) {
    const v = value(i)
    if (v === null) continue
    if (v.startsWith('-')) debitCents += toCents(v.slice(1))
    else creditCents += toCents(v)
  }

  const total = sorted.length
  const hasNextPage = (page + 1) * PAGE_SIZE < total
  const pageItems = sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border border-l-4 border-slate-200 border-l-indigo-500 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
            <tr>
              <th className="px-3 py-2 font-medium">Stock Item</th>
              <th className="px-3 py-2 font-medium">Stock Group</th>
              <th className="px-3 py-2 text-right font-medium">Qty</th>
              <th className="px-3 py-2 text-right font-medium">Debit</th>
              <th className="px-3 py-2 text-right font-medium">Credit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pageItems.map((i) => {
              const v = value(i)
              const negative = v?.startsWith('-') ?? false
              const amount = v === null ? null : formatIndianAmount(negative ? v.slice(1) : v)
              return (
                <tr key={i.id}>
                  <td className="px-3 py-2 text-slate-700">{i.name}</td>
                  <td className="px-3 py-2 text-slate-500">{i.parentStockGroupName.trim()}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-500">{qty(i) ?? ''}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-900">{negative ? amount : ''}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-900">{!negative && v !== null ? amount : ''}</td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-300 bg-indigo-50 font-semibold text-slate-900">
              <td className="px-3 py-2" colSpan={3}>Grand Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(fromCents(debitCents))}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(fromCents(creditCents))}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex items-center justify-between text-sm text-slate-500">
        <span>
          {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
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
            disabled={!hasNextPage}
            onClick={() => setPage((p) => p + 1)}
            className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  )
}
