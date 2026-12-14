import type { SnapshotDetailResponse } from '../lib/api'
import { buildTallyBalanceSheet } from '../lib/tallyBalanceSheet'
import { StatementMetaBanner } from '../components/StatementMetaBanner'
import { TallyBalanceSheetView } from '../components/TallyBalanceSheetView'
import { formatTallyDate } from '../lib/format'

/**
 * Balance Sheet is an as-of-date statement, not a period, unlike Profit & Loss's From/To framing.
 * Mirrors Tally's own two-column Liabilities | Assets layout (see tallyBalanceSheet.ts for the
 * verified sign-to-side rule).
 */
export function BalanceSheetStatement({ snapshot }: { snapshot: SnapshotDetailResponse }) {
  const periodValue = formatTallyDate(snapshot.asOfDate ?? snapshot.toDate)

  return (
    <div className="max-w-7xl space-y-4">
      <StatementMetaBanner
        company={snapshot.companyName}
        periodLabel="As of"
        periodValue={periodValue}
        snapshotId={snapshot.id}
        status={snapshot.status}
      />
      <TallyBalanceSheetView
        balanceSheet={buildTallyBalanceSheet(snapshot.lines)}
        snapshotId={snapshot.id}
      />
    </div>
  )
}
