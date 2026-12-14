import { Fragment, useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { AlertTriangle, ChevronDown, ChevronRight, FileX, Loader2 } from 'lucide-react'
import { getValidationRuns, type ReportType, type ValidationRunStatus } from '../lib/api'
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import { useSessionState } from '../lib/viewState'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { StatusBadge, toneForStatus } from '../components/StatusBadge'
import { ValidationRunDetailRow } from '../components/ValidationRunDetailRow'

const PAGE_SIZE = 20

export function History() {
  const { selectedCompany } = useSelectedCompany()
  // Persisted per tab so returning here keeps the filters, page and expanded run.
  const [reportType, setReportType] = useSessionState<ReportType | ''>('history.reportType', '')
  const [status, setStatus] = useSessionState<ValidationRunStatus | ''>('history.status', '')
  const [page, setPage] = useSessionState('history.page', 0)
  const [expandedRunId, setExpandedRunId] = useSessionState<number | null>('history.expandedRunId', null)

  // Reset to page 0 only when the company actually changes, not on initial mount.
  const prevCompany = useRef(selectedCompany)
  useEffect(() => {
    if (prevCompany.current !== selectedCompany) {
      prevCompany.current = selectedCompany
      setPage(0)
    }
  }, [selectedCompany, setPage])

  const runs = useQuery({
    queryKey: ['validation-runs', selectedCompany, reportType, status, page],
    queryFn: () =>
      getValidationRuns({
        companyName: selectedCompany ?? undefined,
        reportType: reportType || undefined,
        status: status || undefined,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
  })

  function resetToFirstPage<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v)
      setPage(0)
    }
  }

  function toggleExpanded(runId: number) {
    setExpandedRunId((current) => (current === runId ? null : runId))
  }

  const total = runs.data?.total ?? 0
  const hasNextPage = (page + 1) * PAGE_SIZE < total

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">
        Every validation run ever recorded for {selectedCompany ?? 'the selected company'}, win or lose.
      </p>

      {!selectedCompany && (
        <p className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
          Select a company on Tally Connection first.
        </p>
      )}

      {selectedCompany && (
      <>
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="text-sm text-slate-600">
          Report type
          <select
            value={reportType}
            onChange={(e) => resetToFirstPage(setReportType)(e.target.value as ReportType | '')}
            className="mt-1 block rounded-md border border-slate-200 px-2 py-1 text-sm"
          >
            <option value="">All</option>
            <option value="PROFIT_AND_LOSS">Profit & Loss</option>
            <option value="BALANCE_SHEET">Balance Sheet</option>
          </select>
        </label>

        <label className="text-sm text-slate-600">
          Status
          <select
            value={status}
            onChange={(e) => resetToFirstPage(setStatus)(e.target.value as ValidationRunStatus | '')}
            className="mt-1 block rounded-md border border-slate-200 px-2 py-1 text-sm"
          >
            <option value="">All</option>
            <option value="PASS">Pass</option>
            <option value="FAIL">Fail</option>
            <option value="INCONCLUSIVE">Inconclusive</option>
            <option value="ERROR">Error</option>
          </select>
        </label>

        <p className="ml-auto text-xs text-slate-400">
          Every time Validation is run, a row is recorded here, win or lose. This is history only — it does not
          re-run anything.
        </p>
      </div>

      {runs.isLoading && (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400 shadow-sm">
          <Loader2 className="size-4 animate-spin" />
          Loading validation history...
        </div>
      )}

      {runs.isError && (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-6 text-sm text-red-700 shadow-sm">
          <AlertTriangle className="size-4" />
          {runs.error instanceof Error ? runs.error.message : 'Failed to load validation history.'}
        </div>
      )}

      {runs.data && runs.data.runs.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 shadow-sm">
          <FileX className="size-6" />
          No validation runs match these filters. Run a validation first on the Validation page, or clear the
          filters.
        </div>
      )}

      {runs.data && runs.data.runs.length > 0 && (
        <ResponsiveTable>
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
            <tr>
              <th className="px-4 py-2"></th>
              <th className="px-4 py-2">Run</th>
              <th className="px-4 py-2">Snapshot</th>
              <th className="px-4 py-2">Company</th>
              <th className="px-4 py-2">Report</th>
              <th className="px-4 py-2">Period</th>
              <th className="px-4 py-2">Run at</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2 text-right">Matched</th>
              <th className="px-4 py-2 text-right">Mismatched</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {runs.data.runs.map((r) => (
              <Fragment key={r.id}>
                <tr className="hover:bg-slate-50">
                  <td className="px-4 py-2">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(r.id)}
                      className="text-slate-400 hover:text-slate-900"
                      aria-label={expandedRunId === r.id ? 'Collapse details' : 'Expand details'}
                    >
                      {expandedRunId === r.id ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    </button>
                  </td>
                  <td className="px-4 py-2 font-medium text-slate-900">#{r.id}</td>
                  <td className="px-4 py-2">
                    <Link to={`/reports/${r.snapshotId}`} className="underline">#{r.snapshotId}</Link>
                  </td>
                  <td className="px-4 py-2">{r.companyName}</td>
                  <td className="px-4 py-2">{r.reportType === 'PROFIT_AND_LOSS' ? 'P&L' : 'Balance Sheet'}</td>
                  <td className="px-4 py-2">
                    {r.reportType === 'BALANCE_SHEET' ? `as of ${r.toDate}` : `${r.fromDate} to ${r.toDate}`}
                  </td>
                  <td className="px-4 py-2 text-slate-500">{r.runAt}</td>
                  <td className="px-4 py-2">
                    <StatusBadge label={r.status} tone={toneForStatus(r.status)} />
                    {r.status === 'ERROR' && r.errorMessage && (
                      <p className="mt-1 max-w-xs text-xs text-red-700">{r.errorMessage}</p>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{r.matchedCount}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{r.mismatchCount}</td>
                </tr>
                {expandedRunId === r.id && (
                  <tr>
                    <td colSpan={10} className="bg-slate-50 px-4 py-3">
                      <ValidationRunDetailRow runId={r.id} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </ResponsiveTable>
      )}

      {runs.data && total > 0 && (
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
      )}
      </>
      )}
    </div>
  )
}
