import { useParams, Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, ChevronRight, Info, Layers, Loader2 } from 'lucide-react'
import { getSnapshotChartDrilldown, getChartTree, getSnapshotLedgerVoucherCounts, getSnapshotDetail } from '../lib/api'
import type { ChartTreeGroupNode } from '../lib/api'
import { findChartGroupByGuid, findGroupPath, buildGroupLevelSummary, type SubgroupRow, type OrphanDetailRow } from '../lib/chartTree'
import type { GroupSummaryRow } from '../lib/groupSummary'
import { stockDrilldownDirection } from '../lib/stockLines'
import { ChartLinkNotice } from '../components/ChartLinkNotice'
import { EntityHeaderCard } from '../components/EntityHeaderCard'
import { formatIndianAmount, formatIndianAmountWithSide, formatTallyDate, stripAddLessPrefix } from '../lib/format'

/**
 * Group Detail — /reports/group/:snapshotId/:lineOrder (the report line's matched top-level chart
 * group) and /reports/group/:snapshotId/:lineOrder/subgroup/:groupGuid (any descendant, reached by
 * clicking a sub-group row). TallyPrime's own "Group Summary" screen explodes ONE level at a time —
 * a mix of bold sub-group-total rows and plain direct-ledger rows — rather than flattening the whole
 * subtree onto one page; clicking a sub-group row opens a new screen for just its own children.
 * Reuses the same React Query keys as useGroupMatches, so nothing here is a duplicate network call
 * once the Statement page has loaded.
 */
export function GroupDetail() {
  const { snapshotId: snapshotIdParam, lineOrder: lineOrderParam, groupGuid } = useParams<{
    snapshotId: string; lineOrder: string; groupGuid?: string
  }>()
  const snapshotId = Number(snapshotIdParam)
  const lineOrder = Number(lineOrderParam)
  const valid = Number.isInteger(snapshotId) && snapshotId > 0 && Number.isInteger(lineOrder) && lineOrder > 0

  const metadata = useQuery({
    queryKey: ['snapshot-chart-drilldown', snapshotId],
    queryFn: () => getSnapshotChartDrilldown(snapshotId),
    enabled: valid,
    retry: false,
  })

  const match = metadata.data?.groups.find((g) => g.lineOrder === lineOrder) ?? null

  const chartTree = useQuery({
    queryKey: ['snapshot-chart-tree', metadata.data?.chartExtractionId],
    queryFn: () => getChartTree(metadata.data!.chartExtractionId!),
    enabled: valid && metadata.data?.chartExtractionId !== null && metadata.data?.chartExtractionId !== undefined,
    retry: false,
  })

  const voucherCounts = useQuery({
    queryKey: ['snapshot-ledger-voucher-counts', snapshotId],
    queryFn: () => getSnapshotLedgerVoucherCounts(snapshotId),
    enabled: valid && metadata.data?.chartExtractionId !== null && metadata.data?.chartExtractionId !== undefined,
    retry: false,
  })

  // Supplies figures Tally reports directly under a group with no backing Ledger/Group master at
  // all (e.g. "Closing Stock", an inventory valuation) — see buildGroupLevelSummary's orphan rows.
  const snapshotDetail = useQuery({
    queryKey: ['group-detail-report-lines', snapshotId],
    queryFn: () => getSnapshotDetail(snapshotId),
    enabled: valid,
    retry: false,
  })

  if (!valid) {
    return <p className="text-sm text-red-700">Invalid group link.</p>
  }

  const backTo = metadata.data?.reportType === 'BALANCE_SHEET' ? '/reports/bs' : '/reports/pl'

  return (
    <div className="max-w-5xl space-y-4">
      <Link to={backTo} className="flex items-center gap-1 text-sm text-indigo-600 hover:underline">
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to statement
      </Link>

      {metadata.isLoading && <Loading label="Loading this line's chart link..." />}
      {metadata.isError && <ErrorMessage error={metadata.error} fallback="Could not load this line's chart link." />}

      {metadata.data && !match && (
        <p className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
          This line has no definitive chart-group match in this snapshot.
        </p>
      )}

      {metadata.data && match && (
        <>
          <EntityHeaderCard
            icon={Layers}
            title={match.chartGroupName}
            factLine={
              <>
                Reported as "{stripAddLessPrefix(match.lineLabel)}":{' '}
                <span className="font-medium text-slate-700">{formatIndianAmountWithSide(match.reportedAmount)}</span>
              </>
            }
            companyName={metadata.data.companyName}
            periodLabel={
              metadata.data.chartBalanceFromDate && metadata.data.chartBalanceToDate
                ? `${formatTallyDate(metadata.data.chartBalanceFromDate)} to ${formatTallyDate(metadata.data.chartBalanceToDate)}`
                : undefined
            }
          />

          <ChartLinkNotice metadata={metadata.data} />

          {chartTree.isLoading && <Loading label="Loading ledgers..." />}
          {chartTree.isError && <ErrorMessage error={chartTree.error} fallback="Could not load the linked chart." />}

          {chartTree.data && (() => {
            const rootGroup = findChartGroupByGuid(chartTree.data.roots, match.chartGroupGuid)
              ?? findChartGroupByGuid(chartTree.data.unplaced.groups, match.chartGroupGuid)
            if (!rootGroup) {
              return (
                <p className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  The stored match for "{stripAddLessPrefix(match.lineLabel)}" points to a group not present in the linked chart.
                </p>
              )
            }

            const path = findGroupPath(rootGroup, groupGuid ?? rootGroup.guid)
            if (!path) {
              return (
                <p className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  This sub-group link does not belong to "{rootGroup.name}"'s hierarchy for this report line.
                </p>
              )
            }
            const currentGroup = path[path.length - 1]
            const isRootLevel = path.length === 1

            const counts = voucherCounts.data?.counts
            const level = buildGroupLevelSummary(currentGroup, snapshotDetail.data?.detailLines)
            // Ledgers with at least one matched voucher first (so the ones worth opening are never
            // buried below empty ones), each bucket alphabetical; unknown-yet (still loading) stays in
            // its original alphabetical position rather than jumping once counts arrive.
            const ledgerRows = [...level.ledgerRows].sort((a, b) => {
              if (counts) {
                const aHas = (counts[a.id] ?? 0) > 0
                const bHas = (counts[b.id] ?? 0) > 0
                if (aHas !== bHas) return aHas ? -1 : 1
              }
              return a.name.localeCompare(b.name)
            })

            // Wait for the detail-lines fetch to settle before declaring this group empty — a group
            // whose only content is an orphan row (no sub-groups, no direct ledgers) would otherwise
            // flash the empty message until that second fetch resolves.
            if (snapshotDetail.isLoading) {
              return <Loading label="Loading..." />
            }
            if (level.subgroupRows.length === 0 && ledgerRows.length === 0 && level.orphanRows.length === 0) {
              return (
                <p className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                  This chart group has no ledgers of its own.
                </p>
              )
            }

            return (
              <>
                <Breadcrumb path={path} snapshotId={snapshotId} lineOrder={lineOrder} />
                {snapshotDetail.isError && (
                  <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    Could not load this report's own detail lines, so any figure Tally reports here with no
                    backing ledger (e.g. an inventory valuation like "Closing Stock") may be missing below.
                  </p>
                )}
                <GroupLevelTable
                  subgroupRows={level.subgroupRows}
                  ledgerRows={ledgerRows}
                  orphanRows={level.orphanRows}
                  debitTotal={level.debitTotal}
                  creditTotal={level.creditTotal}
                  snapshotId={snapshotId}
                  lineOrder={lineOrder}
                  groupParam={isRootLevel ? undefined : currentGroup.guid}
                  voucherCounts={counts}
                />
              </>
            )
          })()}
        </>
      )}
    </div>
  )
}

/** path[0] is always the report line's matched top-level group; the last entry is the level being
 *  viewed. Every entry but the last is a link back to that level; the last renders plain (current). */
function Breadcrumb({ path, snapshotId, lineOrder }: { path: ChartTreeGroupNode[]; snapshotId: number; lineOrder: number }) {
  if (path.length <= 1) return null
  return (
    <nav className="flex flex-wrap items-center gap-1 text-sm text-slate-500" aria-label="Chart group breadcrumb">
      {path.map((group, index) => {
        const isLast = index === path.length - 1
        const to = index === 0
          ? `/reports/group/${snapshotId}/${lineOrder}`
          : `/reports/group/${snapshotId}/${lineOrder}/subgroup/${group.guid}`
        return (
          <span key={group.guid} className="flex items-center gap-1">
            {index > 0 && <ChevronRight className="size-3.5 text-slate-300" aria-hidden="true" />}
            {isLast ? (
              <span className="font-semibold text-slate-700">{group.name}</span>
            ) : (
              <Link to={to} className="text-indigo-600 hover:underline">{group.name}</Link>
            )}
          </span>
        )
      })}
    </nav>
  )
}

/**
 * One level: bold sub-group rows (their own recursive Debit/Credit total; click drills one level
 * deeper) above plain direct-ledger rows (click opens that ledger's vouchers) — verified against the
 * real Tally Group Summary screen's own mix of the two row kinds at a single level.
 */
function GroupLevelTable({
  subgroupRows,
  ledgerRows,
  orphanRows,
  debitTotal,
  creditTotal,
  snapshotId,
  lineOrder,
  groupParam,
  voucherCounts,
}: {
  subgroupRows: SubgroupRow[]
  ledgerRows: GroupSummaryRow[]
  orphanRows: OrphanDetailRow[]
  debitTotal: string
  creditTotal: string
  snapshotId: number
  lineOrder: number
  groupParam: string | undefined
  voucherCounts: Record<number, number> | undefined
}) {
  const navigate = useNavigate()
  return (
    <div className="overflow-hidden rounded-lg border border-l-4 border-slate-200 border-l-indigo-500 bg-white shadow-sm">
      <table className="w-full table-fixed text-sm">
        <colgroup>
          <col className="w-[52%]" />
          <col className="w-[12%]" />
          <col className="w-[18%]" />
          <col className="w-[18%]" />
        </colgroup>
        <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
          <tr>
            <th className="px-3 py-2 font-medium">Particulars</th>
            <th className="px-3 py-2 text-right font-medium">Vouchers</th>
            <th className="px-3 py-2 text-right font-medium">Debit</th>
            <th className="px-3 py-2 text-right font-medium">Credit</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {subgroupRows.map((row) => {
            const to = `/reports/group/${snapshotId}/${lineOrder}/subgroup/${row.guid}`
            return (
              <tr
                key={row.guid}
                className="cursor-pointer transition-colors hover:bg-amber-300"
                onClick={() => navigate(to)}
              >
                <td className="px-3 py-2">
                  <Link
                    to={to}
                    className="flex items-center gap-1.5 font-semibold text-indigo-700 hover:text-indigo-800 hover:underline"
                  >
                    <Layers className="size-3.5 shrink-0" aria-hidden="true" />
                    {row.name}
                  </Link>
                </td>
                <td className="px-3 py-2" />
                <AmountCell amount={row.debitTotal} bold />
                <AmountCell amount={row.creditTotal} bold />
              </tr>
            )
          })}
          {ledgerRows.map((row) => {
            const count = voucherCounts ? voucherCounts[row.id] ?? 0 : undefined
            const to = `/reports/group/${snapshotId}/${lineOrder}/ledger/${row.id}${groupParam ? `?group=${encodeURIComponent(groupParam)}` : ''}`
            return (
              <tr
                key={row.id}
                className="cursor-pointer transition-colors hover:bg-amber-300"
                onClick={() => navigate(to)}
              >
                <td className="px-3 py-2 text-slate-700">
                  <Link
                    to={to}
                    className="font-medium text-indigo-600 hover:text-indigo-700 hover:underline"
                  >
                    {row.name}
                  </Link>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">
                  {count !== undefined && count > 0 ? count : ''}
                </td>
                <AmountCell amount={row.side === 'debit' ? row.amount : undefined} />
                <AmountCell amount={row.side === 'credit' ? row.amount : undefined} />
              </tr>
            )
          })}
          {orphanRows.map((row) => {
            const stockDirection = stockDrilldownDirection(row.name)
            const displayName = stripAddLessPrefix(row.name)
            return (
            <tr key={row.name} className="bg-slate-50/50">
              <td className="px-3 py-2 text-slate-700">
                {stockDirection ? (
                  <Link
                    to={`/reports/${snapshotId}/stock/${stockDirection}`}
                    className="font-medium text-indigo-600 hover:text-indigo-700 hover:underline"
                  >
                    {displayName}
                  </Link>
                ) : displayName}
                <span className="ml-2 inline-flex items-center gap-1 text-xs text-slate-400">
                  <Info className="size-3" aria-hidden="true" />
                  reported by Tally, no ledger behind it
                </span>
              </td>
              <td className="px-3 py-2" />
              <AmountCell amount={row.side === 'debit' ? row.amount : undefined} />
              <AmountCell amount={row.side === 'credit' ? row.amount : undefined} />
            </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-slate-300 bg-indigo-50 font-semibold text-slate-900">
            <td className="px-3 py-2">Grand Total</td>
            <td className="px-3 py-2" />
            <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(debitTotal)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatIndianAmount(creditTotal)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** `amount === undefined` means this ledger isn't on this side at all (empty cell); `null` means it is,
 *  but has no recorded closing balance ("Blank"). A sub-group total is always a real number string. */
function AmountCell({ amount, bold = false }: { amount: string | null | undefined; bold?: boolean }) {
  if (amount === undefined) return <td className="px-3 py-2" />
  return (
    <td className={`px-3 py-2 text-right tabular-nums ${amount === null ? 'text-slate-400' : bold ? 'font-semibold text-slate-900' : 'text-slate-900'}`}>
      {amount === null ? 'Blank' : formatIndianAmount(amount)}
    </td>
  )
}

function Loading({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
      <Loader2 className="size-4 animate-spin" />
      {label}
    </div>
  )
}

function ErrorMessage({ error, fallback }: { error: unknown; fallback: string }) {
  return (
    <p role="alert" className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      <AlertTriangle className="size-4 shrink-0" />
      {error instanceof Error ? error.message : fallback}
    </p>
  )
}
