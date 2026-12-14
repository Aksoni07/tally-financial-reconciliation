import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReportTree } from './ReportTree'
import type { ReportTreeNode } from '../lib/reportTree'

function node(overrides: Partial<ReportTreeNode> = {}): ReportTreeNode {
  return {
    id: 'line:1',
    label: 'Sales Accounts',
    rawLabel: 'Sales Accounts',
    amount: '686764.40',
    amountField: 'BSMAINAMT',
    kind: 'group',
    order: 1,
    children: [],
    ...overrides,
  }
}

describe('ReportTree', () => {
  it('renders a leaf node with no expand chevron', () => {
    render(<ReportTree nodes={[node({ kind: 'ledger', children: [] })]} />)
    expect(screen.getByText('Sales Accounts')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('expands to show real children on click, collapsed by default', async () => {
    const user = userEvent.setup()
    const child = node({ id: 'detail:1:1', label: 'Sales', amount: '445364.40', kind: 'ledger', order: 1, children: [] })
    render(<ReportTree nodes={[node({ children: [child] })]} />)

    expect(screen.queryByText('Sales')).not.toBeInTheDocument()
    await user.click(screen.getByText('Sales Accounts'))
    expect(screen.getByText('Sales')).toBeInTheDocument()
  })

  it('recurses into a grandchild level with no hardcoded depth limit', async () => {
    const user = userEvent.setup()
    const grandchild = node({ id: 'g:1', label: 'Deepest Ledger', amount: '1.00', kind: 'ledger', order: 1, children: [] })
    const child = node({ id: 'c:1', label: 'Mid Group', amount: '2.00', kind: 'group', order: 1, children: [grandchild] })
    render(<ReportTree nodes={[node({ children: [child] })]} />)

    await user.click(screen.getByText('Sales Accounts'))
    expect(screen.getByText('Mid Group')).toBeInTheDocument()
    expect(screen.queryByText('Deepest Ledger')).not.toBeInTheDocument()
    await user.click(screen.getByText('Mid Group'))
    expect(screen.getByText('Deepest Ledger')).toBeInTheDocument()
  })

  it('formats a null amount as "Blank", never "0"', () => {
    render(<ReportTree nodes={[node({ amount: null })]} />)
    expect(screen.getByText('Blank')).toBeInTheDocument()
  })

  it('renders an explicit empty state for zero nodes', () => {
    render(<ReportTree nodes={[]} />)
    expect(screen.getByText(/no report lines were stored/i)).toBeInTheDocument()
  })

  it('without onLeafClick, a leaf ledger row has no click behavior (existing P&L/Balance Sheet pages are unaffected)', async () => {
    const user = userEvent.setup()
    render(<ReportTree nodes={[node({ kind: 'ledger', children: [] })]} />)
    await user.click(screen.getByText('Sales Accounts'))
    expect(screen.getByText('Sales Accounts')).toBeInTheDocument()
  })

  it('with onLeafClick, clicking a leaf ledger node invokes it with that exact node', async () => {
    const user = userEvent.setup()
    const onLeafClick = vi.fn()
    const leaf = node({ id: 'ledger:716', label: 'Rent', kind: 'ledger', children: [] })
    render(<ReportTree nodes={[leaf]} onLeafClick={onLeafClick} />)

    await user.click(screen.getByText('Rent'))
    expect(onLeafClick).toHaveBeenCalledTimes(1)
    expect(onLeafClick).toHaveBeenCalledWith(leaf)
  })

  it('onLeafClick is never invoked for a group row with children — that click still only expands/collapses', async () => {
    const user = userEvent.setup()
    const onLeafClick = vi.fn()
    const child = node({ id: 'ledger:10', label: 'HDFC Bank', kind: 'ledger', children: [] })
    render(<ReportTree nodes={[node({ kind: 'group', children: [child] })]} onLeafClick={onLeafClick} />)

    await user.click(screen.getByText('Sales Accounts'))
    expect(onLeafClick).not.toHaveBeenCalled()
    expect(screen.getByText('HDFC Bank')).toBeInTheDocument()
  })

  it('onLeafClick is never invoked for an empty group (zero children) even though it is also a "leaf" row', async () => {
    const user = userEvent.setup()
    const onLeafClick = vi.fn()
    render(<ReportTree nodes={[node({ kind: 'group', children: [] })]} onLeafClick={onLeafClick} />)

    await user.click(screen.getByText('Sales Accounts'))
    expect(onLeafClick).not.toHaveBeenCalled()
  })
})
