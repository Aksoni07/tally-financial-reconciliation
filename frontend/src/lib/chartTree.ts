import type { ChartTree, ChartTreeGroupNode, ChartTreeLedgerNode, SnapshotChartDrilldown, StoredDetailLine } from './api'
import type { ReportTreeNode } from './reportTree'
import { buildGroupSummary, absAmount, type GroupSummaryRow } from './groupSummary'

// Maps the `/api/chart-extractions/:id/tree` response into ReportTreeNode[] so the Chart of Accounts Explorer
// can reuse the same recursive <ReportTree> component as the P&L/Balance Sheet pages.
// Node ids here are the backend's real chart_groups/chart_ledgers primary keys (`group:<id>` / `ledger:<id>`).
// A group has no balance of its own in Tally's data, so its amount is the sum of every ledger in its whole
// subtree (see aggregateGroupClosingBalance below) — null only when that sum can't be trusted. A ledger's
// amount is its own closing balance, with opening balance looked up separately since ReportTreeNode only has
// one amount field.
export function buildChartTreeNodes(tree: ChartTree): ReportTreeNode[] {
  const groupNodes = [...tree.roots].sort(byName).map(groupToNode)
  const rootLedgerNodes = [...tree.rootLedgers].sort(byName).map(ledgerToNode)
  return [...groupNodes, ...rootLedgerNodes]
}

// The backend returns groups/ledgers unordered; sorting by name is a presentation choice made here.
function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name)
}

/** Orphan/cycle-member groups and ledgers the backend could not place under any root — never silently dropped. */
export function buildUnplacedNodes(tree: ChartTree): ReportTreeNode[] {
  return [...tree.unplaced.groups.map(groupToNode), ...tree.unplaced.ledgers.map(ledgerToNode)]
}

/** Side-channel lookup for a ledger node's opening balance (ReportTreeNode has no second amount field). */
export function buildOpeningBalanceById(tree: ChartTree): Map<string, string | null> {
  const map = new Map<string, string | null>()
  function visitLedgers(ledgers: ChartTreeLedgerNode[]) {
    for (const l of ledgers) map.set(`ledger:${l.id}`, l.openingBalance)
  }
  function visitGroup(g: ChartTreeGroupNode) {
    visitLedgers(g.ledgers)
    g.children.forEach(visitGroup)
  }
  tree.roots.forEach(visitGroup)
  visitLedgers(tree.rootLedgers)
  tree.unplaced.groups.forEach(visitGroup)
  visitLedgers(tree.unplaced.ledgers)
  return map
}

function groupToNode(g: ChartTreeGroupNode): ReportTreeNode {
  return {
    id: `group:${g.id}`,
    label: g.name,
    rawLabel: g.rawName,
    amount: aggregateGroupClosingBalance(g),
    amountField: 'n/a',
    kind: 'group',
    order: g.id,
    children: [
      ...[...g.children].sort(byName).map(groupToNode),
      ...[...g.ledgers].sort(byName).map(ledgerToNode),
    ],
  }
}

/**
 * A group has no balance of its own in Tally's data — only ledgers do. This
 * recursively sums the closing balance of every ledger in the group's whole
 * subtree (its own ledgers plus every nested sub-group's), purely for
 * display here; nothing is written back or used by matching/reconciliation.
 *
 * Returns null — rendered as "Blank", same as a ledger with no balance —
 * whenever the sum cannot be trusted: no ledgers at all, or any ledger in
 * the subtree missing a closing balance (a Group-only extraction with no
 * ledger balances fetched). Never a partial sum.
 */
function aggregateGroupClosingBalance(group: ChartTreeGroupNode): string | null {
  const ledgers = collectLedgers(group)
  if (ledgers.length === 0) return null
  if (ledgers.some((l) => l.closingBalance === null)) return null
  const totalCents = ledgers.reduce((sum, l) => sum + toCents(l.closingBalance as string), 0n)
  return fromCents(totalCents)
}

function collectLedgers(group: ChartTreeGroupNode): ChartTreeLedgerNode[] {
  return [...group.ledgers, ...group.children.flatMap(collectLedgers)]
}

/** Exact decimal-to-cents conversion (never Number()/parseFloat) for the group-total sum above. */
function toCents(amount: string): bigint {
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  const [intPart, decPart = ''] = unsigned.split('.')
  const cents = BigInt(intPart || '0') * 100n + BigInt((decPart + '00').slice(0, 2))
  return negative ? -cents : cents
}

function fromCents(cents: bigint): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`
}

/** Recovers the real chart_ledgers.id from a node's synthetic id (`ledger:<id>`); null for a group or any other id shape. */
export function parseLedgerNodeId(nodeId: string): number | null {
  const match = /^ledger:(\d+)$/.exec(nodeId)
  if (!match) return null
  return Number(match[1])
}

/** A ledger pulled out of a chart tree, with the sub-group path between the group it was collected
 *  from and this ledger (that root group itself excluded). Used by the report-line group-drilldown
 *  pages (GroupDetail.tsx / GroupLedgerVouchers.tsx). */
export interface FlatLedger {
  id: number
  name: string
  rawName: string
  closingBalance: string | null
  groupPath: string[]
}

/** Finds a chart group anywhere in a tree, including nested children, by its guid. */
export function findChartGroupByGuid(groups: ChartTreeGroupNode[], guid: string): ChartTreeGroupNode | null {
  for (const group of groups) {
    if (group.guid === guid) return group
    const childMatch = findChartGroupByGuid(group.children, guid)
    if (childMatch) return childMatch
  }
  return null
}

/** All ledgers under a chart group, depth-first (its own ledgers first, then each sub-group's), each
 *  tagged with the sub-group path from `group` down to it. */
export function collectGroupLedgers(group: ChartTreeGroupNode, path: string[] = []): FlatLedger[] {
  const out: FlatLedger[] = []
  for (const ledger of [...group.ledgers].sort(byName)) {
    out.push({
      id: ledger.id,
      name: ledger.name,
      rawName: ledger.rawName,
      closingBalance: ledger.closingBalance,
      groupPath: path,
    })
  }
  for (const child of [...group.children].sort(byName)) {
    out.push(...collectGroupLedgers(child, [...path, child.name]))
  }
  return out
}

/** The chain of groups from `root` down to the group with `guid`, inclusive of both ends; null if
 *  `guid` is not `root` or anywhere in its subtree. Used to validate a sub-group link actually belongs
 *  to the report line's matched group (never trust a guid blindly), and to render breadcrumbs. */
export function findGroupPath(root: ChartTreeGroupNode, guid: string): ChartTreeGroupNode[] | null {
  if (root.guid === guid) return [root]
  for (const child of root.children) {
    const childPath = findGroupPath(child, guid)
    if (childPath) return [root, ...childPath]
  }
  return null
}

/** Tally's own statement reported a figure for this exact sub-group (its one-level-exploded detail
 *  line matched this sub-group's name) AND it disagrees, to the cent, with the chart-ledger bottom-up
 *  total shown here. Both numbers are Tally's own, from two different parts of the same extraction
 *  (the statement's own explode vs the linked Chart of Accounts) — this never corrects or picks a
 *  "winner", only surfaces that they differ. Revertible/removable on its own: computed here, carried
 *  on SubgroupRow, rendered as one optional icon in GroupDetail.tsx — nothing else depends on it. */
export interface ChartLedgerMismatch {
  /** Tally's own reported net for this sub-group, signed (negative = Dr), verbatim. */
  reportedAmount: string
  /** This row's own debitTotal/creditTotal, netted to the same signed convention. */
  chartLedgerAmount: string
  /** reportedAmount − chartLedgerAmount, signed. */
  difference: string
}

/** One row per direct sub-group of a Group Summary level — its own name/guid (to drill one level
 *  deeper) plus the Debit/Credit totals of its WHOLE subtree (sums are associative, so this equals
 *  what the flattened view would have totaled for just that branch). */
export interface SubgroupRow {
  guid: string
  name: string
  debitTotal: string
  creditTotal: string
  /** Null when Tally's statement didn't report a figure for this exact sub-group, or when it agrees
   *  with debitTotal/creditTotal (netted) down to the cent — see ChartLedgerMismatch. */
  chartLedgerMismatch: ChartLedgerMismatch | null
}

/** Nets debitTotal/creditTotal to the same signed convention as a Tally-reported amount (negative =
 *  Dr, same rule as groupSummary.ts's side classification), and compares against it. Null = agrees
 *  exactly or there's nothing to compare against. */
function computeChartLedgerMismatch(
  reportedAmount: string | null, debitTotal: string, creditTotal: string,
): ChartLedgerMismatch | null {
  if (reportedAmount === null) return null
  const chartLedgerNetCents = toCents(creditTotal) - toCents(debitTotal)
  const reportedCents = toCents(reportedAmount)
  if (chartLedgerNetCents === reportedCents) return null
  return {
    reportedAmount,
    chartLedgerAmount: fromCents(chartLedgerNetCents),
    difference: fromCents(reportedCents - chartLedgerNetCents),
  }
}

/** A figure Tally reports directly under a group (e.g. "Closing Stock", an inventory valuation) that
 *  corresponds to neither a known chart sub-group nor a known chart ledger — there is no Ledger or
 *  Group master behind it at all, so the chart of accounts has no way to represent it. Shown so the
 *  figure isn't silently dropped; never drillable (no voucher or sub-ledger data exists for it here). */
export interface OrphanDetailRow {
  name: string
  side: 'debit' | 'credit'
  amount: string
}

export interface GroupLevelSummary {
  /** This group's own direct sub-groups, sorted by name — bold "drill one level deeper" rows on a
   *  real TallyPrime Group Summary screen. */
  subgroupRows: SubgroupRow[]
  /** This group's own direct ledgers only (never a descendant's) — reuses groupSummary.ts's row shape
   *  unchanged; `groupPath` is always empty here since a direct ledger has none to show. */
  ledgerRows: GroupSummaryRow[]
  /** Reported directly under this group with no chart master behind them (see OrphanDetailRow),
   *  sorted by name. Always empty for any group below the top level — Tally's own EXPLODEFLAG only
   *  ever explodes a report line one level deep, so report_detail_lines never has a parentLabel
   *  matching a nested sub-group's name; filtering still applies the same way everywhere, rather than
   *  special-casing "root only", since it already returns nothing where it doesn't apply. */
  orphanRows: OrphanDetailRow[]
  /** The group's WHOLE subtree total, including any orphan rows' amounts (never silently excluded —
   *  excluding them would under-total relative to Tally's own figure, exactly the gap that motivated
   *  showing them at all). */
  debitTotal: string
  creditTotal: string
}

/**
 * One level of a TallyPrime "Group Summary" screen: a group's own direct ledgers plus one row per
 * direct sub-group showing that sub-group's own recursive total — never flattening deeper. Verified
 * live: clicking a bold sub-group row (e.g. "Sundry Debtors" under "Current Assets") opens a brand new
 * screen listing just its own children, rather than dumping the whole subtree onto one page.
 *
 * `detailLines` (the snapshot's report_detail_lines, from getSnapshotDetail — optional, defaults to
 * none) supplies any orphan rows; omitting it reproduces this function's exact pre-existing behavior.
 */
export function buildGroupLevelSummary(
  group: ChartTreeGroupNode,
  detailLines: Pick<StoredDetailLine, 'parentLabel' | 'lineLabel' | 'amount'>[] = [],
): GroupLevelSummary {
  const directLedgers = [...group.ledgers].sort(byName).map((l) => ({ id: l.id, name: l.name, closingBalance: l.closingBalance }))
  const ledgerRows = buildGroupSummary(directLedgers).rows

  const subgroupRows: SubgroupRow[] = [...group.children].sort(byName).map((child) => {
    const childTotals = buildGroupSummary(collectGroupLedgers(child))
    const reportedLine = detailLines.find((d) => d.parentLabel === group.name && d.lineLabel === child.name)
    const chartLedgerMismatch = computeChartLedgerMismatch(
      reportedLine?.amount ?? null, childTotals.debitTotal, childTotals.creditTotal,
    )
    return {
      guid: child.guid, name: child.name,
      debitTotal: childTotals.debitTotal, creditTotal: childTotals.creditTotal,
      chartLedgerMismatch,
    }
  })

  const known = new Set([...group.children.map((c) => c.name), ...group.ledgers.map((l) => l.name)])
  const orphanRows: OrphanDetailRow[] = detailLines
    .filter((d) => d.parentLabel === group.name && d.amount !== null && !known.has(d.lineLabel))
    .map((d): OrphanDetailRow => ({
      name: d.lineLabel,
      side: d.amount!.startsWith('-') ? 'debit' : 'credit',
      amount: absAmount(d.amount!),
    }))
    .sort(byName)

  const grandTotal = buildGroupSummary(collectGroupLedgers(group))
  const orphanDebitCents = orphanRows.filter((r) => r.side === 'debit').reduce((sum, r) => sum + toCents(r.amount), 0n)
  const orphanCreditCents = orphanRows.filter((r) => r.side === 'credit').reduce((sum, r) => sum + toCents(r.amount), 0n)

  return {
    subgroupRows,
    ledgerRows,
    orphanRows,
    debitTotal: fromCents(toCents(grandTotal.debitTotal) + orphanDebitCents),
    creditTotal: fromCents(toCents(grandTotal.creditTotal) + orphanCreditCents),
  }
}

/** The date window vouchers are scoped to for a snapshot's chart drilldown: the report's own From/To
 *  for P&L, or the linked chart's recorded balance-date window for Balance Sheet (which has no natural
 *  From date of its own). Used by the Group Detail/Ledger Vouchers pages. */
export function chartDrilldownWindow(metadata: SnapshotChartDrilldown): { from: string; to: string } {
  if (metadata.reportType === 'BALANCE_SHEET') {
    return {
      from: metadata.chartBalanceFromDate ?? metadata.fromDate,
      to: metadata.chartBalanceToDate ?? metadata.toDate,
    }
  }
  return { from: metadata.fromDate, to: metadata.toDate }
}

function ledgerToNode(l: ChartTreeLedgerNode): ReportTreeNode {
  return {
    id: `ledger:${l.id}`,
    label: l.name,
    rawLabel: l.rawName,
    amount: l.closingBalance,
    amountField: 'closingBalance',
    kind: 'ledger',
    order: l.id,
    children: [],
  }
}
