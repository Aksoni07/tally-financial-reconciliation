export type BadgeTone = 'success' | 'error' | 'warning' | 'info' | 'neutral'

const TONE_STYLES: Record<BadgeTone, string> = {
  success: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200',
  error: 'bg-red-50 text-red-700 ring-1 ring-inset ring-red-200',
  warning: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200',
  info: 'bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200',
  neutral: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200',
}

/**
 * Maps the statuses used across the backend/frontend contract to a tone.
 */
export function toneForStatus(status: string): BadgeTone {
  switch (status) {
    case 'OK':
    case 'PASS':
    case 'MATCH':
    case 'NULL_MATCH':
    case 'CORROBORATED':
    case 'MATCH_EMPTY':
    case 'UNVERIFIED':
    case 'MATCHED':
      return 'success'
    case 'ERROR':
    case 'FAIL':
    case 'MISMATCH':
    case 'DISCREPANCY':
    case 'SUSPECT':
      return 'error'
    case 'PENDING':
    case 'INCONCLUSIVE':
    case 'INSUFFICIENT':
    case 'NO_DATA':
    case 'STRUCTURAL_CHANGE':
    case 'PARTIAL':
    case 'UNMATCHED':
    case 'AMBIGUOUS':
      return 'warning'
    case 'ONLY_IN_DB':
    case 'ONLY_IN_TALLY':
    case 'RESERVED':
      return 'info'
    case 'NOT_ATTEMPTED':
      return 'neutral'
    default:
      return 'neutral'
  }
}

export function StatusBadge({
  label,
  tone,
}: {
  label: string
  tone: BadgeTone
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${TONE_STYLES[tone]}`}
    >
      {label}
    </span>
  )
}
