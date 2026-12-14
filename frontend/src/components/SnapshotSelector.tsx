import { Clock, ChevronDown } from 'lucide-react'
import type { SnapshotSummary } from '../lib/api'

/**
 * Compact snapshot picker shared by the P&L and Balance Sheet pages. A native <select> (keeps keyboard/
 * screen-reader behavior for free) dressed up to match the rest of the redesigned UI, with short,
 * pre-formatted option text instead of a raw ISO date range + full timestamp — that combination is what
 * made the old plain dropdown look cluttered.
 */
export function SnapshotSelector({
  snapshots,
  value,
  onChange,
  describe,
}: {
  snapshots: SnapshotSummary[]
  value: number | null
  onChange: (id: number) => void
  describe: (snapshot: SnapshotSummary) => string
}) {
  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">Snapshot</span>
      <Clock className="pointer-events-none absolute left-3.5 size-4 text-slate-400" aria-hidden="true" />
      <select
        value={value ?? ''}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full min-w-[260px] appearance-none truncate rounded-full border border-slate-200 bg-white py-2 pl-10 pr-9 text-sm font-medium text-slate-700 shadow-sm outline-none transition-colors hover:bg-slate-50 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
      >
        {snapshots.map((s) => (
          <option key={s.id} value={s.id}>
            {describe(s)}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3.5 size-4 text-slate-400" aria-hidden="true" />
    </label>
  )
}
