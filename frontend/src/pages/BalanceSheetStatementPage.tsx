import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { AlertTriangle, Building2, Loader2 } from 'lucide-react'
import { getSnapshots, getSnapshotDetail } from '../lib/api'
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import { useSessionState } from '../lib/viewState'
import { SnapshotSelector } from '../components/SnapshotSelector'
import { formatTallyDate, formatFetchedDate } from '../lib/format'
import { BalanceSheetStatement } from './BalanceSheetStatement'

/**
 * Routed at /reports/bs. Mirrors PnlStatementPage: the statement itself
 * (latest OK Balance Sheet snapshot, or the one picked from the selector)
 * is the primary content; extraction history is a secondary link only.
 */
export function BalanceSheetStatementPage() {
  const { selectedCompany } = useSelectedCompany()
  const [selectedId, setSelectedId] = useSessionState<number | null>('bs.selectedId', null)

  const list = useQuery({
    queryKey: ['bs-statement-list', selectedCompany],
    queryFn: () => getSnapshots({ companyName: selectedCompany!, reportType: 'BALANCE_SHEET', status: 'OK', limit: 20 }),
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
    queryKey: ['bs-statement-detail', effectiveId],
    queryFn: () => getSnapshotDetail(effectiveId!),
    enabled: effectiveId !== null,
  })

  if (!selectedCompany) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 text-center">
        <Building2 className="size-10 text-slate-300" />
        <div>
          <h2 className="text-lg font-semibold text-slate-900">No company selected</h2>
          <p className="mt-1 text-sm text-slate-500">Select a company to view its Balance Sheet.</p>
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
          No successful Balance Sheet extraction yet for {selectedCompany}.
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
              describe={(s) => `#${s.id} · as of ${formatTallyDate(s.toDate)} · ${formatFetchedDate(s.fetchedAt)}`}
            />
            <Link
              to="/reports?type=bs"
              className="rounded-full border border-indigo-200 bg-white px-4 py-1.5 text-sm font-medium text-indigo-600 shadow-sm hover:bg-indigo-50"
            >
              View all Balance Sheet snapshots &rarr;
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

          {detail.data && <BalanceSheetStatement snapshot={detail.data} />}
        </>
      )}
    </div>
  )
}
