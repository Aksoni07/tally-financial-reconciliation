import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  Building2,
  CheckCircle2,
  Loader2,
  XCircle,
  ArrowRight,
  Layers,
  FileStack,
  Download,
  BarChart3,
  FileText,
  CheckSquare,
  Eye,
} from 'lucide-react'
import { StatusBadge, toneForStatus } from '../components/StatusBadge'
import { useHealthQuery, useTallyStatusQuery } from '../lib/queries'
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import {
  getSnapshots,
  type SnapshotSummary,
} from '../lib/api'
import { formatAmount } from '../lib/format'

// Balance Sheet has no single stored total-assets/total-liabilities line, only independent section
// totals, so the "Latest Balance Sheet" card below links to the full report instead of summing one up.

/** Tinted headline card used for the Net P&L / Total Assets figures. */
function TintedFigureCard({
  label,
  snapshot,
  isLoading,
  dateLabel,
  figureLabel,
  figureAmount,
  figureText,
  icon,
  tone,
  linkTo,
}: {
  label: string
  snapshot: SnapshotSummary | undefined
  isLoading: boolean
  dateLabel: string
  figureLabel: string | null
  figureAmount: string | null
  figureText?: string
  icon: ReactNode
  tone: 'red' | 'blue'
  linkTo: string
}) {
  const toneStyles =
    tone === 'red'
      ? { bg: 'bg-red-50', iconBg: 'bg-red-100', iconText: 'text-red-600', value: 'text-red-700' }
      : { bg: 'bg-blue-50', iconBg: 'bg-blue-100', iconText: 'text-blue-600', value: 'text-slate-900' }

  return (
    <div className={`rounded-xl border border-slate-200 ${toneStyles.bg} p-5 shadow-sm`}>
      <div className="flex items-start gap-4">
        <div className={`flex size-11 shrink-0 items-center justify-center rounded-full ${toneStyles.iconBg} ${toneStyles.iconText}`}>
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-slate-700">{label}</h2>
          {isLoading ? (
            <div className="mt-2">
              <Loader2 className="size-5 animate-spin text-slate-400" />
            </div>
          ) : !snapshot ? (
            <>
              <p className="mt-1 text-sm text-slate-400">No successful extraction yet</p>
              <Link to="/extract" className="mt-1 inline-block text-sm font-medium text-blue-600 hover:underline">
                Extract a report &rarr;
              </Link>
            </>
          ) : (
            <>
              <p className={`mt-1 truncate text-2xl font-bold ${toneStyles.value}`}>
                {figureAmount !== null ? formatAmount(figureAmount) : (figureText ?? 'See full report')}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {figureAmount !== null ? figureLabel : (figureLabel ?? 'No single consolidated line is stored for this report')}
              </p>
              <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-400">
                {dateLabel}
              </p>
            </>
          )}
        </div>
        {snapshot && !isLoading && (
          <Link
            to={linkTo}
            aria-label={`View ${label}`}
            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white text-slate-500 shadow-sm ring-1 ring-slate-200 hover:text-blue-600"
          >
            <ArrowRight className="size-4" />
          </Link>
        )}
      </div>
    </div>
  )
}

function QuickActionTile({
  to,
  icon,
  label,
  tone,
}: {
  to: string
  icon: ReactNode
  label: string
  tone: 'blue' | 'violet' | 'emerald' | 'amber'
}) {
  const toneStyles: Record<string, string> = {
    blue: 'bg-blue-50 text-blue-600',
    violet: 'bg-violet-50 text-violet-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
  }
  return (
    <Link
      to={to}
      className={`flex flex-col items-center gap-2 rounded-lg border border-slate-200 ${toneStyles[tone]} px-3 py-4 text-center shadow-sm transition-shadow hover:shadow-md`}
    >
      {icon}
      <span className="text-sm font-medium text-slate-700">{label}</span>
    </Link>
  )
}

export function Dashboard() {
  const { selectedCompany } = useSelectedCompany()
  const health = useHealthQuery()
  const tally = useTallyStatusQuery()

  const latestPnl = useQuery({
    queryKey: ['dashboard-latest', selectedCompany, 'PROFIT_AND_LOSS'],
    queryFn: () =>
      getSnapshots({ companyName: selectedCompany!, reportType: 'PROFIT_AND_LOSS', status: 'OK', limit: 1 }),
    enabled: !!selectedCompany,
  })

  const latestBs = useQuery({
    queryKey: ['dashboard-latest', selectedCompany, 'BALANCE_SHEET'],
    queryFn: () =>
      getSnapshots({ companyName: selectedCompany!, reportType: 'BALANCE_SHEET', status: 'OK', limit: 1 }),
    enabled: !!selectedCompany,
  })

  const totalSnapshots = useQuery({
    queryKey: ['dashboard-total', selectedCompany],
    queryFn: () => getSnapshots({ companyName: selectedCompany!, limit: 1 }),
    enabled: !!selectedCompany,
  })

  const totalPnl = useQuery({
    queryKey: ['dashboard-total', selectedCompany, 'PROFIT_AND_LOSS'],
    queryFn: () => getSnapshots({ companyName: selectedCompany!, reportType: 'PROFIT_AND_LOSS', limit: 1 }),
    enabled: !!selectedCompany,
  })

  const totalBs = useQuery({
    queryKey: ['dashboard-total', selectedCompany, 'BALANCE_SHEET'],
    queryFn: () => getSnapshots({ companyName: selectedCompany!, reportType: 'BALANCE_SHEET', limit: 1 }),
    enabled: !!selectedCompany,
  })

  const recent = useQuery({
    queryKey: ['dashboard-recent', selectedCompany],
    queryFn: () => getSnapshots({ companyName: selectedCompany!, limit: 5 }),
    enabled: !!selectedCompany,
  })

  if (!selectedCompany) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
        <Building2 className="size-10 text-slate-300" />
        <div>
          <h2 className="text-lg font-semibold text-slate-900">No company selected</h2>
          <p className="mt-1 text-sm text-slate-500">
            Select a company to see its financial overview, latest reports and extraction history.
          </p>
        </div>
        <Link
          to="/tally-connection"
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          Select a company
        </Link>
      </div>
    )
  }

  const pnlSnapshot = latestPnl.data?.snapshots[0]
  const bsSnapshot = latestBs.data?.snapshots[0]
  const tallyConnected = tally.data?.reachable
  const dbConnected = health.data?.status === 'ok'

  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-500">
        Overview of Tally connection, financial reports and recent activity for{' '}
        <span className="font-medium text-slate-700">{selectedCompany}</span>.
      </p>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
          <div>
            <p className="text-sm font-semibold text-slate-800">TallyPrime Connection</p>
            <p className="text-xs text-slate-500">{tally.data?.endpoint ?? '—'}</p>
          </div>
          {tally.isLoading ? (
            <Loader2 className="size-5 animate-spin text-slate-400" />
          ) : tallyConnected ? (
            <CheckCircle2 className="size-6 text-emerald-600" />
          ) : (
            <XCircle className="size-6 text-red-600" />
          )}
        </div>
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
          <div>
            <p className="text-sm font-semibold text-slate-800">Database</p>
            <p className="text-xs text-slate-500">{dbConnected ? 'Connected' : 'Unreachable'}</p>
          </div>
          {health.isLoading ? (
            <Loader2 className="size-5 animate-spin text-slate-400" />
          ) : dbConnected ? (
            <CheckCircle2 className="size-6 text-emerald-600" />
          ) : (
            <XCircle className="size-6 text-red-600" />
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <TintedFigureCard
          label="Latest Profit & Loss"
          snapshot={pnlSnapshot}
          isLoading={latestPnl.isLoading}
          dateLabel={pnlSnapshot ? `${pnlSnapshot.fromDate} to ${pnlSnapshot.toDate} · P&L #${pnlSnapshot.id}` : ''}
          figureLabel="Open the stored statement; its report lines are not summed into a fabricated headline total"
          figureAmount={null}
          figureText="View P&L report"
          icon={<BarChart3 className="size-5" />}
          tone="red"
          linkTo={pnlSnapshot ? `/reports/${pnlSnapshot.id}` : '/reports/pl'}
        />
        <TintedFigureCard
          label="Latest Balance Sheet"
          snapshot={bsSnapshot}
          isLoading={latestBs.isLoading}
          dateLabel={bsSnapshot ? `as of ${bsSnapshot.toDate} · Balance Sheet #${bsSnapshot.id}` : ''}
          figureLabel="See full report for Assets & Liabilities detail"
          figureAmount={null}
          icon={<Layers className="size-5" />}
          tone="blue"
          linkTo={bsSnapshot ? `/reports/${bsSnapshot.id}` : '/reports/bs'}
        />
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="flex size-11 items-center justify-center rounded-full bg-slate-100 text-slate-600">
              <FileStack className="size-5" />
            </div>
            <h2 className="text-sm font-semibold text-slate-700">Total Snapshots</h2>
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {totalSnapshots.isLoading ? (
              <Loader2 className="size-5 animate-spin text-slate-400" />
            ) : (
              totalSnapshots.data?.total ?? 0
            )}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            P&amp;L: {totalPnl.isLoading ? '…' : totalPnl.data?.total ?? 0} &nbsp;|&nbsp; BS:{' '}
            {totalBs.isLoading ? '…' : totalBs.data?.total ?? 0}
          </p>
        </div>
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">Quick Actions</h2>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <QuickActionTile to="/extract" icon={<Download className="size-5" />} label="Extract Reports" tone="blue" />
          <QuickActionTile to="/reports/pl" icon={<BarChart3 className="size-5" />} label="View Profit & Loss" tone="violet" />
          <QuickActionTile to="/reports/bs" icon={<FileText className="size-5" />} label="View Balance Sheet" tone="emerald" />
          <QuickActionTile to="/validation" icon={<CheckSquare className="size-5" />} label="Run Validation" tone="amber" />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Recent Extractions</h2>
            <Link to="/reports" className="inline-flex items-center gap-1 text-sm font-medium text-blue-600 hover:underline">
              View All <ArrowRight className="size-3.5" />
            </Link>
          </div>
          {recent.isLoading && (
            <div className="flex items-center justify-center gap-2 p-8 text-sm text-slate-400">
              <Loader2 className="size-4 animate-spin" /> Loading...
            </div>
          )}
          {recent.data && recent.data.snapshots.length === 0 && (
            <p className="p-6 text-sm text-slate-400">No extractions yet for this company.</p>
          )}
          {recent.data && recent.data.snapshots.length > 0 && (
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-4 py-2">Snapshot ID</th>
                  <th className="px-4 py-2">Report Type</th>
                  <th className="px-4 py-2">Period / As of Date</th>
                  <th className="px-4 py-2">Extracted On</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recent.data.snapshots.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-medium text-slate-700">#{s.id}</td>
                    <td className="px-4 py-2">{s.reportType === 'PROFIT_AND_LOSS' ? 'Profit & Loss' : 'Balance Sheet'}</td>
                    <td className="px-4 py-2">
                      {s.reportType === 'BALANCE_SHEET' ? `as of ${s.toDate}` : `${s.fromDate} to ${s.toDate}`}
                    </td>
                    <td className="px-4 py-2 text-slate-500">{s.fetchedAt}</td>
                    <td className="px-4 py-2">
                      <StatusBadge label={s.status} tone={toneForStatus(s.status)} />
                    </td>
                    <td className="px-4 py-2">
                      <Link
                        to={`/reports/${s.id}`}
                        aria-label={`View snapshot ${s.id}`}
                        className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 ring-1 ring-inset ring-blue-200 transition-colors hover:bg-blue-600 hover:text-white hover:ring-blue-600"
                      >
                        <Eye className="size-3.5" />
                        View
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-5 shadow-sm">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Building2 className="size-4 text-blue-600" /> Company &amp; Period Info
          </h2>
          <dl className="mt-4 space-y-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Company</dt>
              <dd className="font-medium text-slate-800">{selectedCompany}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Last P&amp;L Period</dt>
              <dd className="font-medium text-slate-800">
                {pnlSnapshot ? `${pnlSnapshot.fromDate} to ${pnlSnapshot.toDate}` : 'Not yet extracted'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Last BS As of</dt>
              <dd className="font-medium text-slate-800">{bsSnapshot ? bsSnapshot.toDate : 'Not yet extracted'}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  )
}
