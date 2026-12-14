import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Info, CheckCircle2, Package, TrendingUp, type LucideIcon } from 'lucide-react'
import type { StatementRow, StatementSection, TallyStatement } from '../lib/tallyStatement'
import { useGroupMatches, type GroupMatches } from '../lib/groupMatches'
import { stockDrilldownDirection } from '../lib/stockLines'
import { formatIndianAmount, stripAddLessPrefix } from '../lib/format'

const COMPUTED_NOTE =
  "Tally's XML doesn't export this figure — it's calculated here the same way TallyPrime's own screen computes it, from the stored lines above."

type Accent = 'indigo' | 'emerald'
type Side = 'dr' | 'cr'

const ACCENTS: Record<Accent, { border: string; chipBg: string; chipText: string; totalBg: string }> = {
  indigo: {
    border: 'border-indigo-500',
    chipBg: 'bg-indigo-100',
    chipText: 'text-indigo-600',
    totalBg: 'bg-indigo-50',
  },
  emerald: {
    border: 'border-emerald-500',
    chipBg: 'bg-emerald-100',
    chipText: 'text-emerald-600',
    totalBg: 'bg-emerald-50',
  },
}

/** Renders one Trading/P&L section as Tally's own two-column (Dr | Cr) ledger layout. */
function SectionTable({
  section,
  accent,
  icon: Icon,
  snapshotId,
  matches,
}: {
  section: StatementSection
  accent: Accent
  icon: LucideIcon
  snapshotId: number
  matches: GroupMatches
}) {
  const rowCount = Math.max(section.dr.length, section.cr.length)
  const rows = Array.from({ length: rowCount }, (_, i) => [section.dr[i], section.cr[i]] as const)
  const tones = ACCENTS[accent]

  return (
    <div className={`overflow-hidden rounded-lg border border-l-4 border-slate-200 ${tones.border} bg-white shadow-sm`}>
      <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-full ${tones.chipBg}`}>
          <Icon className={`size-5 ${tones.chipText}`} aria-hidden="true" />
        </span>
        <h3 className="text-sm font-semibold text-slate-900">{section.title}</h3>
      </div>
      <table className="w-full table-fixed text-sm">
        {/* Explicit, equal widths for both halves — table-fixed ignores cell content, so without this
            the left column (longer labels like "Add: Purchase Accounts") would end up wider than the
            right one, unlike Tally's own screen where both Particulars/Amount pairs line up exactly. */}
        <colgroup>
          <col className="w-[37%]" />
          <col className="w-[13%]" />
          <col className="w-0" />
          <col className="w-[37%]" />
          <col className="w-[13%]" />
        </colgroup>
        <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
          <tr>
            <th className="truncate px-3 py-2 font-medium">Particulars</th>
            <th className="px-3 py-2 text-right font-medium">Amount</th>
            <th className="border-l border-slate-200" aria-hidden="true" />
            <th className="truncate px-3 py-2 font-medium">Particulars</th>
            <th className="px-3 py-2 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map(([drRow, crRow], i) => (
            <DataRow
              key={i}
              drRow={drRow}
              crRow={crRow}
              accent={accent}
              snapshotId={snapshotId}
              matches={matches}
            />
          ))}
        </tbody>
        <tfoot>
          <tr className={`border-t-2 border-slate-300 font-semibold text-slate-900 ${tones.totalBg}`}>
            <td className="px-3 py-2">Total</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(section.drTotal)}</td>
            <td className="border-l border-slate-200" aria-hidden="true" />
            <td className="px-3 py-2">Total</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(section.crTotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** One physical table row, holding two unrelated logical lines (Dr side, Cr side) side by side — Tally's
 *  own two-column ledger layout. Hovering or clicking one side's Particulars+Amount pair must never
 *  affect the other side, so which side is "live" is tracked here, one row at a time. */
function DataRow({
  drRow,
  crRow,
  accent,
  snapshotId,
  matches,
}: {
  drRow: StatementRow | undefined
  crRow: StatementRow | undefined
  accent: Accent
  snapshotId: number
  matches: GroupMatches
}) {
  const [hovered, setHovered] = useState<Side | null>(null)
  const navigate = useNavigate()

  const drMatch = drRow?.lineOrder != null ? matches.get(drRow.lineOrder) : undefined
  const crMatch = crRow?.lineOrder != null ? matches.get(crRow.lineOrder) : undefined
  // Opening/Closing Stock never have a chart-group match of their own (no Ledger/Group master
  // behind a stock valuation) — a separate, always-available drill-down into the Stock Item
  // master instead, same entry point GroupDetail.tsx's orphan rows use for the Balance Sheet case.
  const drStock = drRow ? stockDrilldownDirection(drRow.label) : null
  const crStock = crRow ? stockDrilldownDirection(crRow.label) : null

  const goTo = (
    row: StatementRow | undefined,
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
        row={drRow} accent={accent} match={drMatch} stockDirection={drStock}
        highlighted={hovered === 'dr'}
        onMouseEnter={() => setHovered('dr')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(drRow, drMatch, drStock)}
      />
      <AmountCell
        row={drRow} clickable={!!drMatch || !!drStock} highlighted={hovered === 'dr'}
        onMouseEnter={() => setHovered('dr')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(drRow, drMatch, drStock)}
      />
      <td className="border-l border-slate-200" aria-hidden="true" />
      <Cell
        row={crRow} accent={accent} match={crMatch} stockDirection={crStock}
        highlighted={hovered === 'cr'}
        onMouseEnter={() => setHovered('cr')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(crRow, crMatch, crStock)}
      />
      <AmountCell
        row={crRow} clickable={!!crMatch || !!crStock} highlighted={hovered === 'cr'}
        onMouseEnter={() => setHovered('cr')} onMouseLeave={() => setHovered(null)}
        onClick={() => goTo(crRow, crMatch, crStock)}
      />
    </tr>
  )
}

/** The final balancing figure (Nett Profit/Loss) gets a bolder "result" icon; the intermediate
 *  carry-forward figures (Gross Profit/Loss c/o and b/f) keep the plain info icon. */
function ComputedIcon({ row, accent }: { row: StatementRow; accent: Accent }) {
  return (
    <span title={COMPUTED_NOTE} className="inline-flex shrink-0">
      {row.label.startsWith('Nett ') ? (
        <CheckCircle2 className={`size-3.5 ${ACCENTS[accent].chipText}`} aria-hidden="true" />
      ) : (
        <Info className="size-3.5 text-blue-500" aria-hidden="true" />
      )}
    </span>
  )
}

function Cell({
  row,
  accent,
  match,
  stockDirection,
  highlighted,
  onMouseEnter,
  onMouseLeave,
  onClick,
}: {
  row: StatementRow | undefined
  accent: Accent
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
        {row.computed && <ComputedIcon row={row} accent={accent} />}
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
  row: StatementRow | undefined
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

/**
 * Replicates TallyPrime's own "Profit & Loss A/c" screen: a Trading Account section (Opening/Closing
 * Stock, Purchases, Direct Expenses vs Sales) followed by a Profit & Loss Account section (Indirect
 * Incomes/Expenses, carrying the Trading section's Gross Profit/Loss forward), each balanced with a
 * Total row. See frontend/src/lib/tallyStatement.ts for how the two columns are derived.
 */
export function TallyStatementView({
  statement,
  snapshotId,
}: {
  statement: TallyStatement
  snapshotId: number
}) {
  const matches = useGroupMatches(snapshotId)
  return (
    <div className="space-y-4">
      <SectionTable
        section={statement.trading}
        accent="indigo"
        icon={Package}
        snapshotId={snapshotId}
        matches={matches}
      />
      <SectionTable
        section={statement.profitAndLoss}
        accent="emerald"
        icon={TrendingUp}
        snapshotId={snapshotId}
        matches={matches}
      />
    </div>
  )
}
