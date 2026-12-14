import { useLocation } from 'react-router-dom'
import { Menu, CheckCircle2, XCircle, Loader2 } from 'lucide-react'
import { pageTitle, pageIcon } from '../lib/nav'
import { useTallyStatusQuery } from '../lib/queries'

export function Header({ onMenuClick }: { onMenuClick: () => void }) {
  const location = useLocation()
  const tally = useTallyStatusQuery()
  const PageIcon = pageIcon(location.pathname)

  return (
    <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3.5 shadow-sm lg:px-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onMenuClick}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 lg:hidden"
          aria-label="Open navigation"
        >
          <Menu className="size-5" />
        </button>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50">
          <PageIcon className="size-4 text-indigo-600" aria-hidden="true" />
        </span>
        <h1 className="text-base font-semibold text-slate-900">{pageTitle(location.pathname)}</h1>
      </div>

      <div
        className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600"
        title={tally.data?.endpoint ? `Tally endpoint: ${tally.data.endpoint}` : undefined}
      >
        {tally.isLoading ? (
          <>
            <Loader2 className="size-3.5 animate-spin text-slate-400" />
            Checking Tally...
          </>
        ) : tally.data?.reachable ? (
          <>
            <CheckCircle2 className="size-3.5 text-emerald-600" />
            Tally connected
          </>
        ) : (
          <>
            <XCircle className="size-3.5 text-red-600" />
            Tally unreachable
          </>
        )}
      </div>
    </header>
  )
}
