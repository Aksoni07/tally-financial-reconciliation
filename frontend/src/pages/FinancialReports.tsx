import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { AlertTriangle, Loader2, FileX } from 'lucide-react'
import { getSnapshots, getSnapshotCompanies, type ReportType, type SnapshotStatus } from '../lib/api'
import { StatusBadge, toneForStatus } from '../components/StatusBadge'
import { useSessionState } from '../lib/viewState'

const PAGE_SIZE = 20

const TYPE_PARAM_TO_REPORT_TYPE: Record<string, ReportType> = {
  pl: 'PROFIT_AND_LOSS',
  bs: 'BALANCE_SHEET',
}

/**
 * Routed at /reports, optionally locked to one report type via ?type=pl|bs (what the "View all P&L/
 * Balance Sheet snapshots" links on PnlStatementPage/BalanceSheetStatementPage point to) — same list
 * and endpoint either way, just with the Report type filter pre-set and hidden when locked.
 */
export function FinancialReports() {
  const [searchParams] = useSearchParams()
  const lockedReportType = TYPE_PARAM_TO_REPORT_TYPE[searchParams.get('type') ?? '']

  // Filters are scoped by variant (all-reports vs. a locked P&L/BS view) so they don't bleed into each other.
  const scope = lockedReportType ?? 'all'
  const [companyName, setCompanyName] = useSessionState(`reports.${scope}.companyName`, '')
  const [reportType, setReportType] = useSessionState<ReportType | ''>(`reports.${scope}.reportType`, lockedReportType ?? '')
  const [status, setStatus] = useSessionState<SnapshotStatus | ''>(`reports.${scope}.status`, '')
  const [page, setPage] = useSessionState(`reports.${scope}.page`, 0)

  const companies = useQuery({ queryKey: ['snapshot-companies'], queryFn: getSnapshotCompanies })

  const snapshots = useQuery({
    queryKey: ['snapshots', companyName, reportType, status, page],
    queryFn: () =>
      getSnapshots({
        companyName: companyName || undefined,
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

  const total = snapshots.data?.total ?? 0
  const hasNextPage = (page + 1) * PAGE_SIZE < total

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <label className="text-sm text-slate-600">
          Company
          <select
            value={companyName}
            onChange={(e) => resetToFirstPage(setCompanyName)(e.target.value)}
            className="mt-1 block rounded-md border border-slate-200 px-2 py-1 text-sm"
          >
            <option value="">All</option>
            {companies.data?.companies.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>

        {!lockedReportType && (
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
        )}

        <label className="text-sm text-slate-600">
          Status
          <select
            value={status}
            onChange={(e) => resetToFirstPage(setStatus)(e.target.value as SnapshotStatus | '')}
            className="mt-1 block rounded-md border border-slate-200 px-2 py-1 text-sm"
          >
            <option value="">All</option>
            <option value="OK">OK</option>
            <option value="NO_DATA">No data</option>
            <option value="ERROR">Error</option>
            <option value="PENDING">Pending</option>
          </select>
        </label>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        {snapshots.isLoading && (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-slate-400">
            <Loader2 className="size-4 animate-spin" />
            Loading snapshots...
          </div>
        )}

        {snapshots.isError && (
          <div className="flex items-center gap-2 p-6 text-sm text-red-700">
            <AlertTriangle className="size-4" />
            {snapshots.error instanceof Error ? snapshots.error.message : 'Failed to load snapshots.'}
          </div>
        )}

        {snapshots.data && snapshots.data.snapshots.length === 0 && (
          <div className="flex flex-col items-center gap-2 p-10 text-center text-sm text-slate-400">
            <FileX className="size-6" />
            No snapshots match these filters. Extract a report first, or clear the filters.
          </div>
        )}

        {snapshots.data && snapshots.data.snapshots.length > 0 && (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-4 py-2">ID</th>
                <th className="px-4 py-2">Company</th>
                <th className="px-4 py-2">Report</th>
                <th className="px-4 py-2">Period</th>
                <th className="px-4 py-2">Fetched at</th>
                <th className="px-4 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {snapshots.data.snapshots.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2">
                    <Link to={`/reports/${s.id}`} className="font-medium text-slate-900 underline">
                      #{s.id}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{s.companyName}</td>
                  <td className="px-4 py-2">{s.reportType === 'PROFIT_AND_LOSS' ? 'P&L' : 'Balance Sheet'}</td>
                  <td className="px-4 py-2">
                    {s.reportType === 'BALANCE_SHEET' ? `as of ${s.toDate}` : `${s.fromDate} to ${s.toDate}`}
                  </td>
                  <td className="px-4 py-2 text-slate-500">{s.fetchedAt}</td>
                  <td className="px-4 py-2">
                    <StatusBadge label={s.status} tone={toneForStatus(s.status)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {snapshots.data && total > 0 && (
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
    </div>
  )
}
