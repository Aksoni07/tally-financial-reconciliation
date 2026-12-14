import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Info, Loader2 } from 'lucide-react'
import { getValidationRunDetail } from '../lib/api'
import { ValidationDetailTable } from './ValidationDetailTable'

// Reads back a past validation run verbatim; never re-validates against Tally. Fetched lazily when a History row expands.
export function ValidationRunDetailRow({ runId }: { runId: number }) {
  const detail = useQuery({
    queryKey: ['validation-run-detail', runId],
    queryFn: () => getValidationRunDetail(runId),
  })

  if (detail.isLoading) {
    return (
      <div className="flex items-center gap-2 py-2 text-sm text-slate-400">
        <Loader2 className="size-4 animate-spin" />
        Loading stored comparison...
      </div>
    )
  }

  if (detail.isError) {
    return (
      <div className="flex items-center gap-2 py-2 text-sm text-red-700">
        <AlertTriangle className="size-4" />
        {detail.error instanceof Error ? detail.error.message : 'Failed to load this run\'s stored detail.'}
      </div>
    )
  }

  if (!detail.data) return null
  const d = detail.data

  return (
    <div className="space-y-3">
      <p className="flex items-start gap-1.5 rounded-md bg-white p-2 text-xs text-slate-600">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        This is the exact comparison stored when run #{d.id} executed at {d.runAt} — it is read back as-is, not
        re-validated against Tally now.
      </p>

      {d.status === 'ERROR' && d.errorMessage && (
        <p className="flex items-start gap-1.5 rounded-md bg-red-50 p-2 text-xs text-red-700">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {d.errorMessage}
        </p>
      )}

      <div className="rounded-md bg-white p-2">
        <ValidationDetailTable lines={d.details} />
      </div>
    </div>
  )
}
