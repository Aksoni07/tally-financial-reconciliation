import { useParams, Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Info, Loader2, Package, BookOpen, CheckCircle2, XCircle } from 'lucide-react'
import { getVoucherDetail } from '../lib/api'
import { amountColumn, unsignedAmount } from '../lib/entryDirection'
import { formatAmount, formatTallyDate } from '../lib/format'
import { buildVoucherSlipTotals } from '../lib/voucherSlip'
import type { VoucherLedgerEntryRow } from '../lib/api'

function tri(value: boolean | null, yes: string, no: string, unknown: string): string {
  if (value === null) return unknown
  return value ? yes : no
}

function hasMatchedLedgerIdentity(entry: VoucherLedgerEntryRow): boolean {
  const ledgerId = entry.chartLedgerId
  return typeof ledgerId === 'number' && Number.isInteger(ledgerId) && ledgerId > 0 &&
    typeof entry.chartLedgerName === 'string' && entry.chartLedgerName.trim().length > 0
}

/** The chart extraction(s) this voucher's entries were matched against — almost always a single id,
 *  since one matching run targets one chosen chart extraction for every entry in the extraction at
 *  once; shown as a list rather than silently picking one on the rare chance they ever disagree. */
function matchedChartExtractionIds(entries: VoucherLedgerEntryRow[]): number[] {
  const ids = new Set<number>()
  for (const e of entries) {
    if (e.matchedChartExtractionId !== null) ids.add(e.matchedChartExtractionId)
  }
  return [...ids].sort((a, b) => a - b)
}

export function VoucherDetail() {
  const { extractionId: extractionIdParam, voucherId: voucherIdParam } = useParams<{
    extractionId: string; voucherId: string
  }>()
  const extractionId = Number(extractionIdParam)
  const voucherId = Number(voucherIdParam)
  const valid = Number.isInteger(extractionId) && extractionId > 0 && Number.isInteger(voucherId) && voucherId > 0

  const query = useQuery({
    queryKey: ['voucher', extractionId, voucherId],
    queryFn: () => getVoucherDetail(extractionId, voucherId),
    enabled: valid,
    retry: false,
  })

  if (!valid) {
    return <p className="text-sm text-red-700">Invalid voucher link.</p>
  }

  if (query.isLoading) {
    return (
      <div className="flex items-center gap-2 p-10 text-sm text-slate-400">
        <Loader2 className="size-4 animate-spin" />
        Loading voucher...
      </div>
    )
  }

  if (query.isError) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="size-4" />
          Could not load this voucher
        </p>
        <p className="mt-1">{query.error instanceof Error ? query.error.message : 'Unknown error.'}</p>
        <Link to="/vouchers" className="mt-2 inline-block text-sm underline">
          Back to Vouchers
        </Link>
      </div>
    )
  }

  const v = query.data!
  const chartExtractionIds = matchedChartExtractionIds(v.entries)
  const totals = buildVoucherSlipTotals(v.entries, v.inventoryEntries)

  return (
    <div className="max-w-7xl space-y-4">
      <div className="rounded-lg border border-slate-200 border-l-4 border-l-indigo-500 bg-white p-5 shadow-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm lg:grid-cols-[auto_1fr_auto_1fr_auto_1fr] lg:gap-x-8">
          <dt className="font-medium text-slate-400">Company</dt>
          <dd className="font-semibold text-slate-900">{v.companyName}</dd>
          <dt className="font-medium text-slate-400">Extraction</dt>
          <dd>
            <Link to="/vouchers" className="text-indigo-600 underline hover:text-indigo-700">#{v.extractionId}</Link>
          </dd>
          <dt className="font-medium text-slate-400">Date</dt>
          <dd className="font-medium text-slate-900">{formatTallyDate(v.voucherDate)}</dd>
          <dt className="font-medium text-slate-400">Type</dt>
          <dd>
            {v.voucherType}
            {v.parentType && v.parentType !== v.voucherType && (
              <span className="text-xs text-slate-400"> (parent: {v.parentType})</span>
            )}
          </dd>
          <dt className="font-medium text-slate-400">Number</dt>
          <dd className="font-medium text-slate-900">{v.voucherNumber ?? <span className="italic text-slate-300">Not stored</span>}</dd>
          {chartExtractionIds.length > 0 && (
            <>
              <dt className="font-medium text-slate-400">Chart extraction</dt>
              <dd>{chartExtractionIds.map((id) => `#${id}`).join(', ')}</dd>
            </>
          )}
        </dl>

        <div className="mt-3.5 flex flex-wrap gap-x-2 gap-y-2 text-xs">
          <span className={`rounded-full border px-2.5 py-1 font-medium shadow-sm ${v.isCancelled ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
            {v.isCancelled ? 'Cancelled' : 'Not cancelled'}
          </span>
          <span className={`rounded-full border px-2.5 py-1 font-medium shadow-sm ${v.isOptional ? 'border-amber-200 bg-amber-50 text-amber-700' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
            {v.isOptional ? 'Optional' : 'Not optional'}
          </span>
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-500 shadow-sm">
            {tri(v.affectsAccounts, 'Posts to accounts', 'Does not post to accounts', 'Unknown voucher type — posting status unverified')}
          </span>
          <span className={`rounded-full border px-2.5 py-1 font-medium shadow-sm ${v.inRequestedRange ? 'border-slate-200 bg-slate-50 text-slate-500' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
            {v.inRequestedRange ? 'Inside requested range' : 'Outside the range that was requested'}
          </span>
          <span className={`flex items-center gap-1 rounded-full border px-2.5 py-1 font-medium shadow-sm ${v.entriesBalance ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
            {v.entriesBalance ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : <XCircle className="size-3.5" aria-hidden="true" />}
            {v.entriesBalance ? 'Entries balance to zero' : "Entries don't sum to zero"}
          </span>
        </div>

        {v.narration && (
          <p className="mt-3.5 rounded-md border border-slate-200 bg-slate-50 p-2.5 text-sm text-slate-700">
            <span className="font-medium text-slate-400">Narration: </span>
            {v.narration}
          </p>
        )}

        {v.affectsAccounts === null && (
          <p className="mt-3.5 flex items-start gap-1.5 rounded-md border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600">
            <Info className="mt-0.5 size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            This voucher type isn't in Tally's voucher-type master response, so whether it posts
            to the ledgers is unknown — not assumed either way.
          </p>
        )}
      </div>

      {/* One unified slip — items flow into their own subtotal, then the ledger entries that actually
          post the transaction flow into the grand total, mirroring TallyPrime's own single-screen
          voucher view instead of two disconnected extraction tables. */}
      <div className="overflow-hidden rounded-lg border border-slate-200 border-l-4 border-l-indigo-500 bg-white shadow-sm">
        <div className="overflow-x-auto">
          {v.inventoryEntries.length > 0 && (
            <table className="w-full table-fixed text-sm">
              <caption className="caption-top bg-white px-4 pb-2 pt-4 text-left">
                <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <Package className="size-3.5 text-indigo-500" aria-hidden="true" />
                  Items
                </span>
              </caption>
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr className="divide-x divide-slate-200">
                  <th rowSpan={2} className="w-8 px-4 py-2 align-bottom">#</th>
                  <th rowSpan={2} className="px-4 py-2 align-bottom">Item</th>
                  <th colSpan={2} className="px-4 py-1 text-center">Quantity</th>
                  <th rowSpan={2} className="w-28 px-4 py-2 text-right align-bottom">Rate</th>
                  <th rowSpan={2} className="w-20 px-4 py-2 text-right align-bottom">Disc %</th>
                  <th rowSpan={2} className="w-32 px-4 py-2 text-right align-bottom">Amount</th>
                </tr>
                <tr className="divide-x divide-slate-200 border-b-2 border-slate-200">
                  <th className="w-20 px-4 py-1 text-right">Actual</th>
                  <th className="w-20 px-4 py-1 text-right">Billed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {v.inventoryEntries.map((e) => (
                  <tr key={e.entryOrder} className="divide-x divide-slate-200 odd:bg-white even:bg-slate-50/60 hover:bg-indigo-50/50 transition-colors">
                    <td className="px-4 py-2 align-top text-slate-400">{e.entryOrder}</td>
                    <td className="px-4 py-2 align-top font-medium text-slate-900">
                      <div className="break-words">{e.stockItemName}</div>
                    </td>
                    <td className="px-4 py-2 text-right align-top tabular-nums text-slate-700">
                      {e.actualQty ?? <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-2 text-right align-top tabular-nums text-slate-700">
                      {e.billedQty ?? <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-2 text-right align-top tabular-nums text-slate-700">
                      {e.rate ?? <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-2 text-right align-top tabular-nums text-slate-700">
                      {e.discountPercent === null ? <span className="text-slate-300">—</span> : `${e.discountPercent}%`}
                    </td>
                    <td className="px-4 py-2 text-right align-top font-medium tabular-nums text-slate-900">
                      {e.amount === null ? <span className="text-slate-300">—</span> : formatAmount(unsignedAmount(e.amount))}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="divide-x divide-slate-200 border-t-2 border-slate-300 bg-indigo-50">
                  <td colSpan={2} className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Items total
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {totals.actualQtyTotal ?? ''}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {totals.billedQtyTotal ?? ''}
                  </td>
                  <td colSpan={2} className="px-4 py-2.5" />
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {formatAmount(totals.itemsTotal)}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}

          {v.entries.length === 0 ? (
            <p className="p-6 text-center text-sm text-slate-400">
              No ledger entries were stored for this voucher.
            </p>
          ) : (
            <table className={`w-full table-fixed text-sm ${v.inventoryEntries.length > 0 ? 'border-t-2 border-slate-200' : ''}`}>
              <caption className="caption-top bg-white px-4 pb-2 pt-4 text-left">
                <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <BookOpen className="size-3.5 text-indigo-500" aria-hidden="true" />
                  Ledger entries
                </span>
              </caption>
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr className="divide-x divide-slate-200 border-b-2 border-slate-200">
                  <th className="w-8 px-4 py-2">#</th>
                  <th className="px-4 py-2">Ledger</th>
                  <th className="w-32 px-4 py-2 text-right">Debit</th>
                  <th className="w-32 px-4 py-2 text-right">Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {v.entries.map((e) => {
                  const column = amountColumn(e.amount)
                  const unsigned = e.amount === null ? null : unsignedAmount(e.amount)
                  const linked = e.matchStatus === 'MATCHED' && hasMatchedLedgerIdentity(e)
                  return (
                  <tr key={e.entryOrder} className="divide-x divide-slate-200 odd:bg-white even:bg-slate-50/60 hover:bg-indigo-50/50 transition-colors">
                    <td className="px-4 py-2 align-top text-slate-400">{e.entryOrder}</td>
                    <td className="px-4 py-2 align-top font-medium text-slate-900">
                      <div className="break-words">
                        {linked ? (
                          <Link
                            to={`/chart-of-accounts/ledgers/${e.chartLedgerId}`}
                            className="font-medium text-indigo-600 hover:text-indigo-700 hover:underline"
                          >
                            {e.ledgerName}
                          </Link>
                        ) : (
                          e.ledgerName
                        )}
                      </div>
                    </td>
                    <td className={`px-4 py-2 text-right align-top tabular-nums ${column === 'debit' && unsigned === null ? 'text-slate-400' : 'font-medium text-slate-900'}`}>
                      {column === 'debit' ? formatAmount(unsigned) : ''}
                    </td>
                    <td className={`px-4 py-2 text-right align-top tabular-nums ${column === 'credit' && unsigned === null ? 'text-slate-400' : 'font-medium text-slate-900'}`}>
                      {column === 'credit' ? formatAmount(unsigned) : ''}
                    </td>
                  </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr className="divide-x divide-slate-200 border-t-2 border-slate-300 bg-indigo-50">
                  <td colSpan={2} className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Total
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {formatAmount(totals.debitTotal)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {formatAmount(totals.creditTotal)}
                  </td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
