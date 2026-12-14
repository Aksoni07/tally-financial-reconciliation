import type { ReactNode } from 'react'
import { CheckCircle2, XCircle, Loader2 } from 'lucide-react'

export type Indicator = 'loading' | 'ok' | 'error'

function StatusIcon({ state }: { state: Indicator }) {
  if (state === 'loading') return <Loader2 className="size-5 animate-spin text-slate-400" />
  if (state === 'ok') return <CheckCircle2 className="size-5 text-emerald-600" />
  return <XCircle className="size-5 text-red-600" />
}

export function StatusCard({
  title,
  state,
  action,
  children,
}: {
  title: string
  state: Indicator
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <StatusIcon state={state} />
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        </div>
        {action}
      </div>
      <div className="mt-3 text-sm text-slate-600">{children}</div>
    </div>
  )
}
