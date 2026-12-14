import type { SnapshotDetailResponse } from '../lib/api'
import { buildTallyStatement } from '../lib/tallyStatement'
import { StatementMetaBanner } from '../components/StatementMetaBanner'
import { TallyStatementView } from '../components/TallyStatementView'
import { formatTallyDate } from '../lib/format'

/**
 * Profit & Loss is a period statement (From/To dates), unlike Balance Sheet's as-of-date framing.
 * Shows only the stored snapshot; validation against a fresh Tally fetch is handled on the Validation page.
 */
export function PnlStatement({ snapshot }: { snapshot: SnapshotDetailResponse }) {
  return (
    <div className="max-w-7xl space-y-4">
      <StatementMetaBanner
        company={snapshot.companyName}
        periodLabel="Reporting Period"
        periodValue={`${formatTallyDate(snapshot.fromDate)} to ${formatTallyDate(snapshot.toDate)}`}
        snapshotId={snapshot.id}
        status={snapshot.status}
      />
      <TallyStatementView
        statement={buildTallyStatement(snapshot.lines)}
        snapshotId={snapshot.id}
      />
    </div>
  )
}
