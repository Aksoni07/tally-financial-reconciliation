import { useQuery } from '@tanstack/react-query'
import { getSnapshotChartDrilldown } from './api'

/** lineOrder -> the chart group it's definitively matched to, if any (see lib/chartTree.ts /
 *  pages/GroupDetail.tsx). A row with no entry here renders as plain text, same as before this existed. */
export type GroupMatches = Map<number, { chartGroupName: string }>

/** Shared by TallyStatementView.tsx and TallyBalanceSheetView.tsx so a Statement row whose lineOrder has
 *  a definitive chart-group match can link to /reports/group/:snapshotId/:lineOrder. Same React Query key
 *  GroupDetail.tsx uses, so this is cache-shared, never a duplicate network call. */
export function useGroupMatches(snapshotId: number): GroupMatches {
  const metadata = useQuery({
    queryKey: ['snapshot-chart-drilldown', snapshotId],
    queryFn: () => getSnapshotChartDrilldown(snapshotId),
    retry: false,
  })
  const matches: GroupMatches = new Map()
  if (metadata.data && metadata.data.snapshotId === snapshotId) {
    for (const g of metadata.data.groups) matches.set(g.lineOrder, { chartGroupName: g.chartGroupName })
  }
  return matches
}
