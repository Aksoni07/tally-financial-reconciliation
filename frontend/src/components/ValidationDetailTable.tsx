import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { LineDetail } from '../lib/api'
import { formatIndianAmountWithSide, stripAddLessPrefix } from '../lib/format'
import { useHealthQuery } from '../lib/queries'
import { ResponsiveTable } from './ResponsiveTable'
import { StatusBadge, toneForStatus } from './StatusBadge'
import { VoucherDiffPanel } from './VoucherDiffPanel'

/** A detail line's own lineLabel is "<parent summary line's lineLabel> › <ledger name>" (built in
 *  src/validate/validate.ts's detailLabel()) — the only link back to its parent, since detail and
 *  summary lines are numbered independently. Splits on the first " › " only, so a ledger name that
 *  itself happens to contain "›" doesn't get misparsed. */
function splitDetailLabel(label: string): { parent: string; child: string } | null {
  const i = label.indexOf(' › ')
  if (i === -1) return null
  return { parent: label.slice(0, i), child: label.slice(i + 3) }
}

// Shared by the live validation view and the historical run drill-down — both pass the same LineDetail[]
// shape (summary lines and detail lines flattened together, distinguished by `level`). Summary lines are
// the main list; clicking one (when it has underlying detail lines) expands them inline underneath it,
// rather than listing every ledger-level line flat alongside the summary lines.
//
// snapshotId is only passed by the live Validation page, never by the historical run drill-down —
// a stored run's own liveAmount is from whenever it ran, and the voucher-diff consistency check
// needs a just-fetched figure, not a stale one, so a mismatched ledger row is only clickable
// (red-tinted, expandable) where that freshness is guaranteed.
export function ValidationDetailTable({ lines, snapshotId }: { lines: LineDetail[]; snapshotId?: number }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const health = useHealthQuery()
  const voucherDiffEnabled = snapshotId !== undefined && health.data?.features?.voucherDiff === true

  if (lines.length === 0) {
    return <p className="text-sm text-slate-400">No line-level comparison data was returned.</p>
  }

  const summaryLines = lines.filter((l) => l.level !== 'DETAIL')
  const detailLines = lines.filter((l) => l.level === 'DETAIL')

  const detailsByParent = new Map<string, LineDetail[]>()
  const orphanDetails: LineDetail[] = []
  for (const d of detailLines) {
    const split = splitDetailLabel(d.lineLabel)
    if (split === null) { orphanDetails.push(d); continue }
    const group = detailsByParent.get(split.parent)
    if (group) group.push(d); else detailsByParent.set(split.parent, [d])
  }

  function toggle(lineOrder: number) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(lineOrder)) next.delete(lineOrder); else next.add(lineOrder)
      return next
    })
  }

  // Lines with their own detail lines first (there's something to check them against); plain lines
  // with nothing to drill into (Cost of Sales, Opening/Closing Stock, computed captions, ...) last —
  // each group keeping its own original order, so this is purely a reshuffle, not a re-sort.
  const withDetail: LineDetail[] = []
  const withoutDetail: LineDetail[] = []
  for (const s of summaryLines) {
    (detailsByParent.has(s.lineLabel) ? withDetail : withoutDetail).push(s)
  }
  const orderedSummaryLines = [...withDetail, ...withoutDetail]

  return (
    <div className="space-y-3">
      <ResponsiveTable>
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
          <tr>
            <th className="px-3 py-2">#</th>
            <th className="px-3 py-2">Line</th>
            <th className="px-3 py-2">Result</th>
            <th className="px-3 py-2 text-right">Stored</th>
            <th className="px-3 py-2 text-right">Live</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {orderedSummaryLines.map((s) => {
            const details = detailsByParent.get(s.lineLabel) ?? []
            const expandable = details.length > 0
            const isOpen = expandable && expanded.has(s.lineOrder)
            return (
              <SummaryRowGroup
                key={`summary-${s.lineOrder}`}
                line={s}
                details={details}
                expandable={expandable}
                isOpen={isOpen}
                onToggle={() => toggle(s.lineOrder)}
                snapshotId={voucherDiffEnabled ? snapshotId : undefined}
              />
            )
          })}
        </tbody>
      </ResponsiveTable>

      {orphanDetails.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Other detail lines (no matching summary line found)
          </p>
          <DetailLinesTable lines={orphanDetails} snapshotId={voucherDiffEnabled ? snapshotId : undefined} />
        </div>
      )}
    </div>
  )
}

function SummaryRowGroup({
  line,
  details,
  expandable,
  isOpen,
  onToggle,
  snapshotId,
}: {
  line: LineDetail
  details: LineDetail[]
  expandable: boolean
  isOpen: boolean
  onToggle: () => void
  snapshotId?: number
}) {
  return (
    <>
      <tr
        className={expandable ? 'cursor-pointer transition-colors hover:bg-slate-50' : ''}
        onClick={expandable ? onToggle : undefined}
        aria-expanded={expandable ? isOpen : undefined}
      >
        <td className="px-3 py-1.5 text-slate-400">{line.lineOrder}</td>
        <td className="px-3 py-1.5 text-slate-900">
          <span className="flex items-center gap-1.5">
            {expandable ? (
              isOpen ? <ChevronDown className="size-3.5 shrink-0 text-indigo-600" aria-hidden="true" />
                : <ChevronRight className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
            ) : (
              <span className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            {stripAddLessPrefix(line.lineLabel)}
            {expandable && (
              <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                {details.length} detail line{details.length === 1 ? '' : 's'}
              </span>
            )}
          </span>
          {line.result === 'STRUCTURAL_CHANGE' && line.liveLineLabel && (
            <span className="block pl-5 text-xs text-slate-400">now "{line.liveLineLabel}" in Tally</span>
          )}
        </td>
        <td className="px-3 py-1.5">
          <StatusBadge label={line.result.replace(/_/g, ' ').toLowerCase()} tone={toneForStatus(line.result)} />
        </td>
        <td className="px-3 py-1.5 text-right tabular-nums">{formatIndianAmountWithSide(line.storedAmount)}</td>
        <td className="px-3 py-1.5 text-right tabular-nums">{formatIndianAmountWithSide(line.liveAmount)}</td>
      </tr>
      {isOpen && (
        <tr className="bg-slate-50/70">
          <td colSpan={5} className="px-3 py-3">
            <div className="pl-5">
              <DetailLinesTable lines={details} snapshotId={snapshotId} />
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

function DetailLinesTable({ lines, snapshotId }: { lines: LineDetail[]; snapshotId?: number }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  function toggle(lineOrder: number) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(lineOrder)) next.delete(lineOrder); else next.add(lineOrder)
      return next
    })
  }
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">#</th>
            <th className="px-3 py-2">Ledger</th>
            <th className="px-3 py-2">Result</th>
            <th className="px-3 py-2 text-right">Stored</th>
            <th className="px-3 py-2 text-right">Live</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {lines.map((d, i) => (
            <DetailLineRow
              key={`detail-${d.lineOrder}-${i}`}
              line={d}
              isOpen={expanded.has(d.lineOrder)}
              onToggle={() => toggle(d.lineOrder)}
              snapshotId={snapshotId}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

// A mismatched ledger row is tinted red and clickable end-to-end (no separate button) — clicking
// anywhere on the row expands it and triggers the live voucher-diff fetch underneath, the same
// click-the-row-to-drill-down convention SummaryRowGroup above already uses.
function DetailLineRow({
  line: d,
  isOpen,
  onToggle,
  snapshotId,
}: {
  line: LineDetail
  isOpen: boolean
  onToggle: () => void
  snapshotId?: number
}) {
  const split = splitDetailLabel(d.lineLabel)
  const drillable = d.result === 'MISMATCH' && snapshotId !== undefined
  const open = drillable && isOpen
  return (
    <>
      <tr
        className={drillable ? `cursor-pointer transition-colors ${open ? 'bg-red-100/60' : 'bg-red-50/60 hover:bg-red-100/50'}` : ''}
        onClick={drillable ? onToggle : undefined}
        aria-expanded={drillable ? open : undefined}
      >
        <td className="px-3 py-1.5 text-slate-400">{d.lineOrder}</td>
        <td className="px-3 py-1.5 text-slate-900">
          <span className="flex items-center gap-1.5">
            {drillable ? (
              open ? <ChevronDown className="size-3.5 shrink-0 text-red-600" aria-hidden="true" />
                : <ChevronRight className="size-3.5 shrink-0 text-red-500" aria-hidden="true" />
            ) : (
              <span className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            {stripAddLessPrefix(split?.child ?? d.lineLabel)}
          </span>
          {d.result === 'STRUCTURAL_CHANGE' && d.liveLineLabel && (
            <span className="block pl-5 text-xs text-slate-400">now "{d.liveLineLabel}" in Tally</span>
          )}
        </td>
        <td className="px-3 py-1.5">
          <StatusBadge label={d.result.replace(/_/g, ' ').toLowerCase()} tone={toneForStatus(d.result)} />
        </td>
        <td className="px-3 py-1.5 text-right tabular-nums">{formatIndianAmountWithSide(d.storedAmount)}</td>
        <td className="px-3 py-1.5 text-right tabular-nums">{formatIndianAmountWithSide(d.liveAmount)}</td>
      </tr>
      {open && (
        <tr className="bg-red-50/30">
          <td colSpan={5} className="px-3 py-3">
            <div className="pl-5">
              <VoucherDiffPanel
                snapshotId={snapshotId as number}
                ledgerName={split?.child ?? d.lineLabel}
                tallyLiveAmount={d.liveAmount}
              />
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
