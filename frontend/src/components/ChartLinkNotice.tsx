import { AlertTriangle, Info } from 'lucide-react'
import type { SnapshotChartDrilldown } from '../lib/api'
import { formatTallyDate } from '../lib/format'

/**
 * The chart-link caveats shown above a report-to-chart drilldown, shared by the Group
 * Detail/Ledger Vouchers pages reached by clicking a Statement row. When no chart extraction is
 * linked at all, this is the only thing rendered — callers should check
 * `metadata.chartExtractionId !== null` themselves before rendering group/ledger content.
 */
export function ChartLinkNotice({ metadata }: { metadata: SnapshotChartDrilldown }) {
  if (metadata.chartExtractionId === null) {
    return (
      <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        No Chart of Accounts extraction is linked to this snapshot. A newer chart will not be substituted
        automatically.
      </p>
    )
  }

  const coverageKnown = metadata.chartBalanceFromDate !== null && metadata.chartBalanceToDate !== null
  const coverageMismatch = metadata.reportType === 'PROFIT_AND_LOSS' && coverageKnown &&
    (metadata.chartBalanceFromDate! > metadata.fromDate || metadata.chartBalanceToDate! < metadata.toDate)

  return (
    <>
      <p className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        This view uses chart extraction #{metadata.chartExtractionId} and saved, definitive report-to-chart links.
        {metadata.reportType === 'PROFIT_AND_LOSS'
          ? ' Expand a section, then a ledger to see its matched voucher entries for this report period; the P&L figures above remain unchanged.'
            : ` Ledger balances are from the linked chart as of ${metadata.chartBalanceToDate ? formatTallyDate(metadata.chartBalanceToDate) : 'its recorded date'}. Vouchers show activity from ${metadata.chartBalanceFromDate ? formatTallyDate(metadata.chartBalanceFromDate) : 'the linked chart start'} through that date; this does not explain opening or prior-period balances. Chart group rows are not totaled here; a dash is not zero.`}
      </p>
      {metadata.reportType === 'BALANCE_SHEET' && (
        <p className="text-xs italic text-slate-400">
          Totals here sum ledger closing balances — if TallyPrime's own Group Summary differs, trust this one.
        </p>
      )}
      {metadata.chartExtractionStatus === 'PARTIAL' && (
        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          Linked chart extraction #{metadata.chartExtractionId} is partial; some chart records may be unavailable.
        </p>
      )}
      {coverageMismatch && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          The report period ({formatTallyDate(metadata.fromDate)} to {formatTallyDate(metadata.toDate)}) extends
          beyond this chart's voucher coverage ({formatTallyDate(metadata.chartBalanceFromDate!)} to{' '}
          {formatTallyDate(metadata.chartBalanceToDate!)}). Only vouchers both within the report period and
          definitively matched to the linked chart can appear.
        </p>
      )}
      {!coverageKnown && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          The linked chart has no recorded balance-date window, so voucher activity cannot be scoped safely.
          Re-extract this report to create a period-scoped chart.
        </p>
      )}
    </>
  )
}
