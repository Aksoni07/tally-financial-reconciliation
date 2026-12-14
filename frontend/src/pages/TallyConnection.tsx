import { RefreshCw, AlertTriangle } from 'lucide-react'
import type { Indicator } from '../components/StatusCard'
import { StatusCard } from '../components/StatusCard'
import { StatusBadge } from '../components/StatusBadge'
import { useTallyStatusQuery, useCompaniesQuery } from '../lib/queries'
import { useSelectedCompany } from '../state/SelectedCompanyContext'

function RefreshButton({ onClick, isFetching }: { onClick: () => void; isFetching: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={isFetching}
      className="flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
    >
      <RefreshCw className={`size-3.5 ${isFetching ? 'animate-spin' : ''}`} />
      Refresh
    </button>
  )
}

export function TallyConnection() {
  const tally = useTallyStatusQuery()
  const companies = useCompaniesQuery(tally.data?.reachable === true)
  const { selectedCompany, selectCompany } = useSelectedCompany()

  const tallyState: Indicator = tally.isLoading ? 'loading' : tally.data?.reachable ? 'ok' : 'error'
  const companiesState: Indicator = !tally.data?.reachable
    ? 'error'
    : companies.isLoading
      ? 'loading'
      : companies.isError
        ? 'error'
        : 'ok'

  const lastChecked = tally.dataUpdatedAt ? new Date(tally.dataUpdatedAt).toLocaleString() : null

  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-sm text-slate-500">
        Check TallyPrime connectivity and choose which company this app targets.
      </p>

      <StatusCard
        title="TallyPrime connection"
        state={tallyState}
        action={<RefreshButton onClick={() => tally.refetch()} isFetching={tally.isFetching} />}
      >
        {tally.isLoading && 'Checking connection...'}

        {tally.data && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-slate-400">Status</dt>
            <dd className="font-medium text-slate-900">
              {tally.data.reachable ? 'Connected' : 'Unreachable'}
            </dd>
            <dt className="text-slate-400">Endpoint</dt>
            <dd>{tally.data.endpoint}</dd>
            <dt className="text-slate-400">Last checked</dt>
            <dd>{lastChecked}</dd>
          </dl>
        )}

        {tally.data?.reachable === false && (
          <p className="mt-2 flex items-start gap-1.5 rounded-md bg-red-50 p-2 text-red-700">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            {tally.data.message ?? 'TallyPrime is unreachable. Make sure it is running with the HTTP server enabled.'}
          </p>
        )}

        {tally.isError && (
          <p className="mt-2 flex items-start gap-1.5 rounded-md bg-red-50 p-2 text-red-700">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            Could not reach the backend API. Is it running ({"npm run api"})?
          </p>
        )}
      </StatusCard>

      <StatusCard
        title="Companies loaded in Tally"
        state={companiesState}
        action={
          tally.data?.reachable && (
            <RefreshButton onClick={() => companies.refetch()} isFetching={companies.isFetching} />
          )
        }
      >
        {!tally.data?.reachable && tally.data !== undefined && (
          <p>Skipped — TallyPrime is not reachable. Fix the connection above first.</p>
        )}

        {companies.isLoading && tally.data?.reachable && 'Loading companies...'}

        {companies.isError && (
          <p className="flex items-start gap-1.5 rounded-md bg-red-50 p-2 text-red-700">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            {companies.error instanceof Error ? companies.error.message : 'Failed to load companies.'}
          </p>
        )}

        {companies.data && (
          <div>
            {companies.data.companies.length === 0 ? (
              <p>No companies are currently loaded in TallyPrime.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {companies.data.companies.map((name) => {
                  const isSelected = name === selectedCompany
                  return (
                    <li key={name} className="flex items-center justify-between py-2">
                      <span className={isSelected ? 'font-medium text-slate-900' : 'text-slate-700'}>
                        {name}
                      </span>
                      {isSelected ? (
                        <StatusBadge label="Selected" tone="success" />
                      ) : (
                        <button
                          type="button"
                          onClick={() => selectCompany(name)}
                          className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Select
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            {selectedCompany && (
              <button
                type="button"
                onClick={() => selectCompany(null)}
                className="mt-2 text-xs text-slate-400 underline"
              >
                Clear selection
              </button>
            )}
          </div>
        )}
      </StatusCard>
    </div>
  )
}
