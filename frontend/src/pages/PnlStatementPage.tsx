import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { AlertTriangle, Building2, Loader2 } from 'lucide-react'
import { getSnapshots, getSnapshotDetail } from '../lib/api'
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import { useSessionState } from '../lib/viewState'
import { SnapshotSelector } from '../components/SnapshotSelector'
import { formatTallyDate, formatFetchedDate } from '../lib/format'
import { PnlStatement } from './PnlStatement'

/**
 * Routed at /reports/pl. Shows the statement itself (latest OK P&L snapshot, or the one picked from
 * the selector) as the primary content; extraction history is only reachable via a secondary link.
 */
export function PnlStatementPage() {
  const { selectedCompany } = useSelectedCompany()
  const [selectedId, setSelectedId] = useSessionState<number | null>('pnl.selectedId', null)

  const list = useQuery({
    queryKey: ['pnl-statement-list', selectedCompany],
    queryFn: () => getSnapshots({ companyName: selectedCompany!, reportType: 'PROFIT_AND_LOSS', status: 'OK', limit: 20 }),
    enabled: !!selectedCompany,
  })

  // Reset the selection when the company changes, but not on initial mount — otherwise it would
  // wipe the selection restored from this tab's session.
  const prevCompany = useRef(selectedCompany)
  useEffect(() => {
    if (prevCompany.current !== selectedCompany) {
      prevCompany.current = selectedCompany
      setSelectedId(null)
    }
  }, [selectedCompany, setSelectedId])

  // Snapshots come back ordered fetched_at DESC, so [0] is the latest —
  // derived during render rather than via a second effect/setState.
  const effectiveId = selectedId ?? list.data?.snapshots[0]?.id ?? null

  const detail = useQuery({
    queryKey: ['pnl-statement-detail', effectiveId],
    queryFn: () => getSnapshotDetail(effectiveId!),
    enabled: effectiveId !== null,
  })

  if (!selectedCompany) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">
        <Building2 className="size-10 text-slate-300" />
        <div>
          <h2 className="text-lg font-semibold text-slate-900">No company selected</h2>
          <p className="mt-1 text-sm text-slate-500">Select a company to view its Profit &amp; Loss statement.</p>
        </div>
        <Link to="/tally-connection" className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
          Select a company
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {list.isLoading && (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading snapshots...
        </div>
      )}

      {list.isError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertTriangle className="size-4" />
          {list.error instanceof Error ? list.error.message : 'Failed to load snapshots.'}
        </div>
      )}

      {list.data && list.data.snapshots.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-400">
          No successful Profit &amp; Loss extraction yet for {selectedCompany}.
          <Link to="/extract" className="font-medium text-blue-600 hover:underline">
            Extract a report &rarr;
          </Link>
        </div>
      )}

      {list.data && list.data.snapshots.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SnapshotSelector
              snapshots={list.data.snapshots}
              value={effectiveId}
              onChange={setSelectedId}
              describe={(s) => `#${s.id} · ${formatTallyDate(s.fromDate)}–${formatTallyDate(s.toDate)} · ${formatFetchedDate(s.fetchedAt)}`}
            />
            <Link
              to="/reports?type=pl"
              className="rounded-full border border-indigo-200 bg-white px-4 py-1.5 text-sm font-medium text-indigo-600 shadow-sm hover:bg-indigo-50"
            >
              View all P&amp;L snapshots &rarr;
            </Link>
          </div>

          {detail.isLoading && (
            <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
              <Loader2 className="size-4 animate-spin" />
              Loading statement...
            </div>
          )}

          {detail.isError && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <AlertTriangle className="size-4" />
              {detail.error instanceof Error ? detail.error.message : 'Failed to load this snapshot.'}
            </div>
          )}

          {detail.data && <PnlStatement snapshot={detail.data} />}
        </>
      )}
    </div>
  )
}
