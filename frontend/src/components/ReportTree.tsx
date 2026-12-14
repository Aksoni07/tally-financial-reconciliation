import { Fragment, useState, type ReactNode } from 'react'
import { ChevronRight, ExternalLink, Layers } from 'lucide-react'
import { formatAmount } from '../lib/format'
import type { ReportTreeNode } from '../lib/reportTree'

// Recursive tree view with no hardcoded depth limit; a node with no children just renders without an expand chevron.
export interface ReportTreeProps {
  nodes: ReportTreeNode[]
  /** Optional extra row(s) rendered immediately after a given node (e.g. a mismatch warning banner). */
  renderAnnotation?: (node: ReportTreeNode) => ReactNode
  /** Optional small note rendered under a node's label (e.g. an XML-only-subtotal caption). */
  renderNote?: (node: ReportTreeNode) => ReactNode
  /** Opt-in: shows a left guide-line on indented child rows instead of plain whitespace. */
  nestedGuideLine?: boolean
  /** Hide the amount column when this hierarchy is only a navigation aid. */
  showAmounts?: boolean
  /** Alternate heading for the amount column, e.g. chart closing balances. */
  amountHeading?: string
  /** Alternate display text for null amounts. */
  nullAmountLabel?: string
  /** Opt-in: called when a leaf ledger row is clicked, instead of the usual expand/collapse. */
  onLeafClick?: (node: ReportTreeNode) => void
}

export function ReportTree({
  nodes,
  renderAnnotation,
  renderNote,
  nestedGuideLine = false,
  showAmounts = true,
  amountHeading = 'Amount',
  nullAmountLabel = 'Blank',
  onLeafClick,
}: ReportTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (nodes.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-400">
        No report lines were stored for this snapshot.
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
          <tr>
            <th className="px-3 py-2">Line</th>
            <th className="px-3 py-2">Type</th>
            {showAmounts && <th className="px-3 py-2 text-right">{amountHeading}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {nodes.map((node) => (
            <ReportTreeRow
              key={node.id}
              node={node}
              depth={0}
              expanded={expanded}
              onToggle={toggle}
              renderAnnotation={renderAnnotation}
              renderNote={renderNote}
              nestedGuideLine={nestedGuideLine}
              showAmounts={showAmounts}
              nullAmountLabel={nullAmountLabel}
              onLeafClick={onLeafClick}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function NodeTypeBadge({ kind }: { kind: ReportTreeNode['kind'] }) {
  if (kind === 'group') {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700">
        <Layers className="size-3" aria-hidden="true" />
        Section total
      </span>
    )
  }
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-500">
      Detail
    </span>
  )
}

function ReportTreeRow({
  node,
  depth,
  expanded,
  onToggle,
  renderAnnotation,
  renderNote,
  nestedGuideLine,
  showAmounts,
  nullAmountLabel,
  onLeafClick,
}: {
  node: ReportTreeNode
  depth: number
  expanded: Set<string>
  onToggle: (id: string) => void
  renderAnnotation?: (node: ReportTreeNode) => ReactNode
  renderNote?: (node: ReportTreeNode) => ReactNode
  nestedGuideLine: boolean
  showAmounts: boolean
  nullAmountLabel: string
  onLeafClick?: (node: ReportTreeNode) => void
}) {
  const hasChildren = node.children.length > 0
  const isOpen = expanded.has(node.id)
  const isGroupRow = depth === 0 && node.kind === 'group'
  const showGuideLine = nestedGuideLine && depth > 0
  const isClickableLeaf = !hasChildren && node.kind === 'ledger' && !!onLeafClick

  return (
    <Fragment>
      <tr
        className={[
          hasChildren || isClickableLeaf ? 'cursor-pointer' : '',
          isGroupRow ? 'bg-indigo-50/40 hover:bg-indigo-50' : hasChildren || isClickableLeaf ? 'hover:bg-slate-50' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={() => {
          if (hasChildren) onToggle(node.id)
          else if (isClickableLeaf) onLeafClick!(node)
        }}
      >
        <td className="py-2 pr-3" style={{ paddingLeft: showGuideLine ? undefined : `${12 + depth * 20}px` }}>
          <div
            className={showGuideLine ? 'ml-3 flex items-start gap-1.5 border-l border-slate-200 pl-4' : 'flex items-start gap-1.5'}
            style={showGuideLine ? { marginLeft: `${(depth - 1) * 20 + 12}px` } : undefined}
          >
            {hasChildren ? (
              <ChevronRight
                className={`mt-0.5 size-4 shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                aria-hidden="true"
              />
            ) : isClickableLeaf ? (
              <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-blue-500" aria-hidden="true" />
            ) : (
              <span className="mt-0.5 inline-block size-4 shrink-0" aria-hidden="true" />
            )}
            <div>
              <span
                className={
                  depth === 0 && node.kind === 'group'
                    ? 'font-medium text-slate-900'
                    : isClickableLeaf
                      ? 'text-blue-700 underline-offset-2 hover:underline'
                      : 'text-slate-700'
                }
              >
                {node.label}
              </span>
              {renderNote?.(node)}
            </div>
          </div>
        </td>
        <td className="px-3 py-2">
          <NodeTypeBadge kind={node.kind} />
        </td>
        {showAmounts && (
          <td className={`px-3 py-2 text-right tabular-nums ${node.amount === null ? 'text-slate-400' : 'text-slate-900'}`}>
            {node.amount === null ? nullAmountLabel : formatAmount(node.amount)}
          </td>
        )}
      </tr>

      {renderAnnotation?.(node)}

      {isOpen &&
        node.children.map((child) => (
          <ReportTreeRow
            key={child.id}
            node={child}
            depth={depth + 1}
            expanded={expanded}
            onToggle={onToggle}
            renderAnnotation={renderAnnotation}
            renderNote={renderNote}
            nestedGuideLine={nestedGuideLine}
            showAmounts={showAmounts}
            nullAmountLabel={nullAmountLabel}
            onLeafClick={onLeafClick}
          />
        ))}
    </Fragment>
  )
}
