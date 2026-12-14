import { useParams, Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { getSnapshotDetail } from '../lib/api'
import { PnlStatement } from './PnlStatement'
import { BalanceSheetStatement } from './BalanceSheetStatement'

/** Routed at /reports/:id; dispatches to PnlStatement or BalanceSheetStatement based on the snapshot's reportType. */
export function SnapshotStatement() {
  const { id } = useParams<{ id: string }>()
  const snapshotId = Number(id)

  const query = useQuery({
    queryKey: ['snapshot', snapshotId],
    queryFn: () => getSnapshotDetail(snapshotId),
    enabled: Number.isInteger(snapshotId) && snapshotId > 0,
    retry: false,
  })

  if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
    return <p className="text-sm text-red-700">Invalid snapshot id in the URL.</p>
  }

  if (query.isLoading) {
    return (
      <div className="flex items-center gap-2 p-10 text-sm text-slate-400">
        <Loader2 className="size-4 animate-spin" />
        Loading snapshot...
      </div>
    )
  }

  if (query.isError) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="size-4" />
          Could not load this snapshot
        </p>
        <p className="mt-1">{query.error instanceof Error ? query.error.message : 'Unknown error.'}</p>
        <Link to="/reports" className="mt-2 inline-block text-sm underline">
          Back to Extraction Snapshots
        </Link>
      </div>
    )
  }

  const snapshot = query.data!

  return (
    <div className="space-y-4">
      <Link
        to={snapshot.reportType === 'PROFIT_AND_LOSS' ? '/reports/pl' : '/reports/bs'}
        className="text-sm text-slate-500 underline"
      >
        ← Back to {snapshot.reportType === 'PROFIT_AND_LOSS' ? 'Profit & Loss' : 'Balance Sheet'}
      </Link>

      {snapshot.reportType === 'PROFIT_AND_LOSS' ? (
        <PnlStatement snapshot={snapshot} />
      ) : (
        <BalanceSheetStatement snapshot={snapshot} />
      )}
    </div>
  )
}
