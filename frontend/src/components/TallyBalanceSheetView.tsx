import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Info } from 'lucide-react'
import type { BalanceSheetRow, TallyBalanceSheet } from '../lib/tallyBalanceSheet'
import { useGroupMatches, type GroupMatches } from '../lib/groupMatches'
import { stockDrilldownDirection } from '../lib/stockLines'
import { formatIndianAmount, stripAddLessPrefix } from '../lib/format'

const COMPUTED_NOTE =
  "Tally's XML doesn't export this figure — it's calculated here the same way TallyPrime's own screen computes an opening-balance mismatch, from the stored lines above."

type Side = 'liability' | 'asset'

/** Renders a Balance Sheet as Tally's own two-column (Liabilities | Assets) layout. */
export function TallyBalanceSheetView({
  balanceSheet,
  snapshotId,
}: {
  balanceSheet: TallyBalanceSheet
  snapshotId: number
}) {
  const matches = useGroupMatches(snapshotId)
  const rowCount = Math.max(balanceSheet.liabilities.length, balanceSheet.assets.length)
  const rows = Array.from({ length: rowCount }, (_, i) => [balanceSheet.liabilities[i], balanceSheet.assets[i]] as const)

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border border-l-4 border-slate-200 border-l-indigo-500 bg-white shadow-sm">
        <table className="w-full table-fixed text-sm">
          {/* Same fixed, mirrored column widths as TallyStatementView — keeps both halves symmetric
              regardless of label length, matching Tally's own screen layout. */}
          <colgroup>
            <col className="w-[37%]" />
            <col className="w-[13%]" />
            <col className="w-0" />
            <col className="w-[37%]" />
            <col className="w-[13%]" />
          </colgroup>
          <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
            <tr>
              <th className="truncate px-3 py-2 font-medium">Liabilities</th>
              <th className="px-3 py-2 text-right font-medium">Amount</th>
              <th className="border-l border-slate-200" aria-hidden="true" />
              <th className="truncate px-3 py-2 font-medium">Assets</th>
              <th className="px-3 py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(([liabilityRow, assetRow], i) => (
              <DataRow
                key={i}
                liabilityRow={liabilityRow}
                assetRow={assetRow}
                snapshotId={snapshotId}
                matches={matches}
              />
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-300 bg-indigo-50 font-semibold text-slate-900">
              <td className="px-3 py-2">Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(balanceSheet.liabilitiesTotal)}</td>
              <td className="border-l border-slate-200" aria-hidden="true" />
              <td className="px-3 py-2">Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(balanceSheet.assetsTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}

/** One physical table row, holding two unrelated logical lines (Liabilities side, Assets side) side by
 *  side — Tally's own two-column layout. Hovering or clicking one side's Particulars+Amount pair must
 *  never affect the other side, so which side is "live" is tracked here, one row at a time. */
function DataRow({
  liabilityRow,
  assetRow,
  snapshotId,
  matches,
}: {
  liabilityRow: BalanceSheetRow | undefined
  assetRow: BalanceSheetRow | undefined
  snapshotId: number
  matches: GroupMatches
}) {
  const [hovered, setHovered] = useState<Side | null>(null)
  const navigate = useNavigate()

  const liabilityMatch = liabilityRow?.lineOrder != null ? matches.get(liabilityRow.lineOrder) : undefined
  const assetMatch = assetRow?.lineOrder != null ? matches.get(assetRow.lineOrder) : undefined
  // Same reasoning as TallyStatementView.tsx: Opening/Closing Stock never have a chart-group match
  // (no Ledger/Group master behind a stock valuation) — a separate, always-available drill-down
  // into the Stock Item master instead.
  const liabilityStock = liabilityRow ? stockDrilldownDirection(liabilityRow.label) : null
  const assetStock = assetRow ? stockDrilldownDirection(assetRow.label) : null

  const goTo = (
    row: BalanceSheetRow | undefined,
    match: { chartGroupName: string } | undefined,
    stockDirection: 'opening' | 'closing' | null,
  ) => {
    if (!row) return
    if (stockDirection) { navigate(`/reports/${snapshotId}/stock/${stockDirection}`); return }
    if (match) navigate(`/reports/group/${snapshotId}/${row.lineOrder}`)
  }

  return (
    <tr>
      <Cell
        row={liabilityRow} match={liabilityMatch} stockDirection={liabilityStock}
        highlighted={hovered === 'liability'}
        onMouseEnter={() => setHovered('liability')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(liabilityRow, liabilityMatch, liabilityStock)}
      />
      <AmountCell
        row={liabilityRow} clickable={!!liabilityMatch || !!liabilityStock} highlighted={hovered === 'liability'}
        onMouseEnter={() => setHovered('liability')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(liabilityRow, liabilityMatch, liabilityStock)}
      />
      <td className="border-l border-slate-200" aria-hidden="true" />
      <Cell
        row={assetRow} match={assetMatch} stockDirection={assetStock}
        highlighted={hovered === 'asset'}
        onMouseEnter={() => setHovered('asset')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(assetRow, assetMatch, assetStock)}
      />
      <AmountCell
        row={assetRow} clickable={!!assetMatch || !!assetStock} highlighted={hovered === 'asset'}
        onMouseEnter={() => setHovered('asset')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(assetRow, assetMatch, assetStock)}
      />
    </tr>
  )
}

function Cell({
  row,
  match,
  stockDirection,
  highlighted,
  onMouseEnter,
  onMouseLeave,
  onClick,
}: {
  row: BalanceSheetRow | undefined
  match: { chartGroupName: string } | undefined
  stockDirection: 'opening' | 'closing' | null
  highlighted: boolean
  onMouseEnter: () => void
  onMouseLeave: () => void
  onClick: () => void
}) {
  if (!row) return <td className="px-3 py-2" />
  const clickable = !!match || !!stockDirection
  const displayLabel = stripAddLessPrefix(row.label)
  return (
    <td
      className={`px-3 py-2 text-slate-700 transition-colors ${clickable ? 'cursor-pointer' : ''} ${highlighted ? 'bg-amber-300' : ''}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={clickable ? onClick : undefined}
    >
      <span className="flex items-center gap-1.5">
        {row.computed && (
          <span title={COMPUTED_NOTE} className="inline-flex shrink-0">
            <Info className="size-3.5 text-blue-500" aria-hidden="true" />
          </span>
        )}
        {match ? (
          <span className="font-medium text-indigo-600" title={`Open ${match.chartGroupName}`}>
            {displayLabel}
          </span>
        ) : stockDirection ? (
          <span className="font-medium text-indigo-600" title="Open the stock item breakdown">
            {displayLabel}
          </span>
        ) : (
          <span className={row.computed ? 'font-medium italic text-slate-900' : undefined}>{displayLabel}</span>
        )}
      </span>
    </td>
  )
}

function AmountCell({
  row,
  clickable,
  highlighted,
  onMouseEnter,
  onMouseLeave,
  onClick,
}: {
  row: BalanceSheetRow | undefined
  clickable: boolean
  highlighted: boolean
  onMouseEnter: () => void
  onMouseLeave: () => void
  onClick: () => void
}) {
  if (!row) return <td className="px-3 py-2" />
  return (
    <td
      className={`px-3 py-2 text-right tabular-nums transition-colors ${clickable ? 'cursor-pointer' : ''} ${highlighted ? 'bg-amber-300' : ''} ${row.amount === null ? 'text-slate-400' : 'text-slate-900'}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={clickable ? onClick : undefined}
    >
      {row.amount === null ? 'Blank' : formatIndianAmount(row.amount)}
    </td>
  )
}
