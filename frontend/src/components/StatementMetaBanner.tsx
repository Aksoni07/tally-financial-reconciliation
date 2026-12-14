import { Building2, Calendar, FileText, CheckCircle2, XCircle, AlertTriangle, Info, type LucideIcon } from 'lucide-react'
import { StatusBadge, toneForStatus, type BadgeTone } from './StatusBadge'

const STATUS_ICON: Record<BadgeTone, { icon: LucideIcon; chip: string; iconColor: string }> = {
  success: { icon: CheckCircle2, chip: 'bg-emerald-50', iconColor: 'text-emerald-600' },
  error: { icon: XCircle, chip: 'bg-red-50', iconColor: 'text-red-600' },
  warning: { icon: AlertTriangle, chip: 'bg-amber-50', iconColor: 'text-amber-600' },
  info: { icon: Info, chip: 'bg-blue-50', iconColor: 'text-blue-600' },
  neutral: { icon: Info, chip: 'bg-slate-100', iconColor: 'text-slate-500' },
}

// Presentation only — all values are passed-through props from an already-fetched snapshot.
export function StatementMetaBanner({
  company,
  periodLabel,
  periodValue,
  snapshotId,
  status,
}: {
  company: string
  periodLabel: string
  periodValue: string
  snapshotId: number
  status: string
}) {
  const tone = toneForStatus(status)
  const StatusIcon = STATUS_ICON[tone].icon

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <MetaCard icon={Building2} chip="bg-indigo-50" iconColor="text-indigo-600" label="Company" value={company} />
      <MetaCard icon={Calendar} chip="bg-indigo-50" iconColor="text-indigo-600" label={periodLabel} value={periodValue} />
      <MetaCard icon={FileText} chip="bg-indigo-50" iconColor="text-indigo-600" label="Snapshot ID" value={`#${snapshotId}`} />
      <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <span className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${STATUS_ICON[tone].chip}`}>
          <StatusIcon className={`size-5 ${STATUS_ICON[tone].iconColor}`} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-xs text-slate-500">Status</p>
          <div className="mt-0.5">
            <StatusBadge label={status} tone={tone} />
          </div>
        </div>
      </div>
    </div>
  )
}

function MetaCard({
  icon: Icon,
  chip,
  iconColor,
  label,
  value,
}: {
  icon: LucideIcon
  chip: string
  iconColor: string
  label: string
  value: string
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <span className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${chip}`}>
        <Icon className={`size-5 ${iconColor}`} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="truncate text-xs text-slate-500">{label}</p>
        <p className="truncate text-base font-semibold text-slate-900">{value}</p>
      </div>
    </div>
  )
}
