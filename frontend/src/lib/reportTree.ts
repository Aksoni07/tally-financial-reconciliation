// One node in a report's hierarchy. `children` is recursive, though the backend currently only ever populates one level.
// amount is kept as `string | null` rather than parsed to a number, so the exact stored decimal and sign survive untouched until formatAmount renders it.
// Built by lib/chartTree.ts (buildChartTreeNodes/buildUnplacedNodes) for the Chart of Accounts Explorer.
export interface ReportTreeNode {
  /** Derived from lineOrder/detailOrder, which are unique per snapshot; the API doesn't expose a DB row id to use instead. */
  id: string
  label: string
  rawLabel: string
  amount: string | null
  amountField: string
  /** Derived from the API's `isGroupTotal` field. Detail lines never carry that field, so they're always 'ledger'. */
  kind: 'group' | 'ledger'
  /** The real order field this node was sorted by (lineOrder or detailOrder). */
  order: number
  children: ReportTreeNode[]
}
