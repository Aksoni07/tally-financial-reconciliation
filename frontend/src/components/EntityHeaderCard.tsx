import type { ReactNode } from 'react'
import { Building2, Calendar, type LucideIcon } from 'lucide-react'

/**
 * The icon-badge header card shown at the top of every report drilldown page (GroupDetail.tsx,
 * GroupLedgerVouchers.tsx, LedgerDetail.tsx) — a group, ledger or chart-ledger's name, with its company
 * and period on one subtitle row (not three stacked lines), plus an optional business-fact line (e.g.
 * "Reported as ...") and optional small secondary technical details (e.g. a GUID).
 */
export function EntityHeaderCard({
  icon: Icon,
  title,
  factLine,
  companyName,
  periodLabel,
  details,
}: {
  icon: LucideIcon
  title: string
  /** An optional business fact shown right under the title, before the company/period row — e.g. the
   *  reported amount this group/ledger corresponds to on the statement. */
  factLine?: ReactNode
  companyName: string
  /** Rendered after the company name on the same subtitle row, separated by a divider. Omit entirely
   *  when there is nothing to show (never a blank divider with no dates). */
  periodLabel?: ReactNode
  /** Small, de-emphasized technical details (ledger GUID, chart extraction id, …) shown below the main
   *  subtitle row — present without competing with it for attention. */
  details?: { label: string; value: ReactNode }[]
}) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-indigo-100 bg-gradient-to-r from-indigo-50 via-violet-50 to-white p-6 shadow-sm">
      <div className="flex items-start gap-4">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 shadow-md shadow-indigo-200">
          <Icon className="size-7 text-white" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold text-slate-900">{title}</h1>
          {factLine && <p className="mt-1 text-sm text-slate-600">{factLine}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            <span className="flex items-center gap-1.5 text-slate-600">
              <Building2 className="size-4 text-indigo-400" aria-hidden="true" />
              <span className="font-medium">{companyName}</span>
            </span>
            {periodLabel && (
              <>
                <span className="h-4 w-px bg-indigo-200" aria-hidden="true" />
                <span className="flex items-center gap-1.5 text-slate-500">
                  <Calendar className="size-4 text-indigo-400" aria-hidden="true" />
                  {periodLabel}
                </span>
              </>
            )}
          </div>
          {details && details.length > 0 && (
            <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-0.5 border-t border-indigo-100 pt-2 text-xs text-slate-400">
              {details.map((d) => (
                <div key={d.label} className="flex items-center gap-1">
                  <dt>{d.label}:</dt>
                  <dd className="font-mono text-slate-500">{d.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </div>
  )
}
