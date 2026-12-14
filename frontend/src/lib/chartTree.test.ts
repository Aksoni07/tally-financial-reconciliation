import { describe, it, expect } from 'vitest'
import {
  buildChartTreeNodes, buildUnplacedNodes, buildOpeningBalanceById, parseLedgerNodeId,
  findGroupPath, buildGroupLevelSummary,
} from './chartTree'
import type { ChartTree, ChartTreeGroupNode, ChartTreeLedgerNode } from './api'

function ledger(id: number, name: string, opening: string | null, closing: string | null): ChartTreeLedgerNode {
  return {
    id, guid: `guid-l-${id}`, masterId: id, alterId: 1, name, rawName: name, isRoot: false,
    rawParentName: 'n/a', rawOpening: opening, openingBalance: opening, rawClosing: closing, closingBalance: closing,
  }
}

function group(id: number, name: string, children: ChartTreeGroupNode[], ledgers: ChartTreeLedgerNode[]): ChartTreeGroupNode {
  return {
    id, guid: `guid-g-${id}`, masterId: id, alterId: 1, name, rawName: name, isRoot: id === 1,
    depth: 0, rawParentName: 'Primary', children, ledgers,
  }
}

const EMPTY_TREE: ChartTree = { roots: [], rootLedgers: [], unplaced: { groups: [], ledgers: [] } }

describe('buildChartTreeNodes', () => {
  it('handles an empty chart extraction with no fabricated placeholder nodes', () => {
    expect(buildChartTreeNodes(EMPTY_TREE)).toEqual([])
  })

  it('assembles real multi-level depth (group -> subgroup -> ledger) with no hardcoded depth limit', () => {
    const leafLedger = ledger(10, 'HDFC Bank', '1000.00', '2000.00')
    const subgroup = group(2, 'Bank Accounts', [], [leafLedger])
    const root = group(1, 'Current Assets', [subgroup], [])
    const tree: ChartTree = { roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } }

    const nodes = buildChartTreeNodes(tree)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].label).toBe('Current Assets')
    expect(nodes[0].kind).toBe('group')
    expect(nodes[0].children).toHaveLength(1)
    expect(nodes[0].children[0].label).toBe('Bank Accounts')
    expect(nodes[0].children[0].children).toHaveLength(1)
    expect(nodes[0].children[0].children[0].label).toBe('HDFC Bank')
    expect(nodes[0].children[0].children[0].kind).toBe('ledger')
    expect(nodes[0].children[0].children[0].children).toEqual([])
  })

  it("a group's amount is the sum of its own ledgers' closing balances (a group has no balance of its own in Tally's data)", () => {
    const root = group(1, 'Current Assets', [], [
      ledger(10, 'HDFC Bank', '1000.00', '2000.00'),
      ledger(11, 'ICICI Bank', '500.00', '-500.50'),
    ])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].amount).toBe('1499.50')
  })

  it("a group's amount sums ledgers from its entire subtree, including nested sub-groups, not just its own direct ledgers", () => {
    const subgroup = group(2, 'Bank Accounts', [], [ledger(10, 'HDFC Bank', null, '2000.00')])
    const root = group(1, 'Current Assets', [subgroup], [ledger(11, 'Cash-in-Hand', null, '500.00')])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].amount).toBe('2500.00')
  })

  it('a group with no ledgers anywhere in its subtree has a null amount, not a fabricated zero', () => {
    const emptySubgroup = group(2, 'Empty Subgroup', [], [])
    const root = group(1, 'Current Assets', [emptySubgroup], [])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].amount).toBeNull()
  })

  it('a group amount is null — never a partial sum — if any ledger in its subtree has no closing balance', () => {
    const root = group(1, 'Current Assets', [], [
      ledger(10, 'HDFC Bank', '1000.00', '2000.00'),
      ledger(11, 'Unused Ledger', null, null),
    ])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].amount).toBeNull()
  })

  it("a ledger node's amount is its closing balance, preserved as a string with sign/decimals intact", () => {
    const root = group(1, 'Current Assets', [], [ledger(10, 'HDFC Bank', '1000.00', '-2000.50')])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].children[0].amount).toBe('-2000.50')
  })

  it('a null closing balance stays null, never coerced to "0"', () => {
    const root = group(1, 'Current Assets', [], [ledger(10, 'Unused Ledger', null, null)])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].children[0].amount).toBeNull()
  })

  it('reserved root ledgers (e.g. "Profit & Loss A/c") appear as siblings to group roots, not nested under any group', () => {
    const root = group(1, 'Current Assets', [], [])
    const rootLedger = ledger(99, 'Profit & Loss A/c', null, '-5434486.35')
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [rootLedger], unplaced: { groups: [], ledgers: [] } })
    expect(nodes.map((n) => n.label)).toEqual(['Current Assets', 'Profit & Loss A/c'])
    expect(nodes[1].kind).toBe('ledger')
  })

  it('stable ids derived from the real chart_groups/chart_ledgers id, never array index', () => {
    const root = group(1, 'Current Assets', [], [ledger(10, 'HDFC Bank', null, '1.00')])
    const nodes = buildChartTreeNodes({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(nodes[0].id).toBe('group:1')
    expect(nodes[0].children[0].id).toBe('ledger:10')
  })

  it('sorts siblings by name (adapter-level presentation choice, since the backend returns no order)', () => {
    const tree: ChartTree = {
      roots: [group(2, 'Zeta Group', [], []), group(1, 'Alpha Group', [], [])],
      rootLedgers: [],
      unplaced: { groups: [], ledgers: [] },
    }
    const nodes = buildChartTreeNodes(tree)
    expect(nodes.map((n) => n.label)).toEqual(['Alpha Group', 'Zeta Group'])
  })
})

describe('buildUnplacedNodes', () => {
  it('surfaces orphan groups and ledgers separately, never silently dropped', () => {
    const orphanGroup = group(5, 'Orphan Group', [], []) as ChartTreeGroupNode & { depth: null }
    orphanGroup.depth = null
    const orphanLedger = ledger(50, 'Orphan Ledger', null, '100.00')
    const tree: ChartTree = {
      roots: [],
      rootLedgers: [],
      unplaced: { groups: [orphanGroup], ledgers: [orphanLedger] },
    }
    const unplaced = buildUnplacedNodes(tree)
    expect(unplaced.map((n) => n.label)).toEqual(['Orphan Group', 'Orphan Ledger'])
  })

  it('an extraction with no integrity issues returns an empty unplaced list, not a fabricated one', () => {
    expect(buildUnplacedNodes(EMPTY_TREE)).toEqual([])
  })
})

describe('buildOpeningBalanceById', () => {
  it('maps every ledger (nested, root-level, and unplaced) to its real opening balance by node id', () => {
    const nested = ledger(10, 'HDFC Bank', '1000.00', '2000.00')
    const root = group(1, 'Current Assets', [], [nested])
    const rootLedger = ledger(99, 'Profit & Loss A/c', '-1.00', '-2.00')
    const unplacedLedger = ledger(50, 'Orphan Ledger', '5.00', '6.00')
    const tree: ChartTree = {
      roots: [root],
      rootLedgers: [rootLedger],
      unplaced: { groups: [], ledgers: [unplacedLedger] },
    }
    const map = buildOpeningBalanceById(tree)
    expect(map.get('ledger:10')).toBe('1000.00')
    expect(map.get('ledger:99')).toBe('-1.00')
    expect(map.get('ledger:50')).toBe('5.00')
  })

  it('a ledger with a null opening balance maps to null, not undefined or "0"', () => {
    const root = group(1, 'Current Assets', [], [ledger(10, 'HDFC Bank', null, '2000.00')])
    const map = buildOpeningBalanceById({ roots: [root], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    expect(map.get('ledger:10')).toBeNull()
  })
})

describe('findGroupPath', () => {
  it('returns a single-element path when the guid is the root itself', () => {
    const root = group(1, 'Current Assets', [], [])
    expect(findGroupPath(root, root.guid)).toEqual([root])
  })

  it('returns the full chain root -> ... -> target when the guid is a nested descendant', () => {
    const debtors = group(3, 'Sundry Debtors', [], [ledger(30, 'Alfa Provisions', null, '1000.00')])
    const bank = group(2, 'Bank Accounts', [], [])
    const root = group(1, 'Current Assets', [bank, debtors], [])
    const path = findGroupPath(root, debtors.guid)
    expect(path?.map((g) => g.name)).toEqual(['Current Assets', 'Sundry Debtors'])
  })

  it('returns null when the guid is not the root or anywhere in its subtree', () => {
    const root = group(1, 'Current Assets', [group(2, 'Bank Accounts', [], [])], [])
    expect(findGroupPath(root, 'guid-g-999')).toBeNull()
  })
})

describe('buildGroupLevelSummary', () => {
  it('shows direct ledgers but a single total row per direct sub-group — never flattening the sub-group open', () => {
    const debtorsLedger = ledger(30, 'Alfa Provisions', null, '1000.00')
    const debtors = group(3, 'Sundry Debtors', [], [debtorsLedger])
    const directLedger = ledger(40, 'CGST ITC', null, '50.00')
    const root = group(1, 'Current Assets', [debtors], [directLedger])

    const level = buildGroupLevelSummary(root)
    expect(level.subgroupRows).toEqual([{ guid: debtors.guid, name: 'Sundry Debtors', debitTotal: '0.00', creditTotal: '1000.00', chartLedgerMismatch: null }])
    expect(level.ledgerRows.map((r) => r.name)).toEqual(['CGST ITC'])
    // "Alfa Provisions" never appears as its own row at this level — only inside the Sundry Debtors total.
    expect(level.ledgerRows.some((r) => r.name === 'Alfa Provisions')).toBe(false)
  })

  it("a sub-group row's totals are its WHOLE subtree, summed gross per side (not netted into one column)", () => {
    const nested = group(4, 'Nested', [], [ledger(31, 'Nested Ledger', null, '-200.00')])
    const debtors = group(3, 'Sundry Debtors', [nested], [ledger(30, 'Alfa Provisions', null, '1000.00')])
    const root = group(1, 'Current Assets', [debtors], [])

    const level = buildGroupLevelSummary(root)
    expect(level.subgroupRows).toEqual([{ guid: debtors.guid, name: 'Sundry Debtors', debitTotal: '200.00', creditTotal: '1000.00', chartLedgerMismatch: null }])
  })

  it("the level's own Grand Total is the group's whole subtree, same figure the old flattened view used (sums are associative)", () => {
    const debtors = group(3, 'Sundry Debtors', [], [ledger(30, 'Alfa Provisions', null, '-200.00')])
    const root = group(1, 'Current Assets', [debtors], [ledger(40, 'CGST ITC', null, '50.00')])

    const level = buildGroupLevelSummary(root)
    expect(level.debitTotal).toBe('200.00')
    expect(level.creditTotal).toBe('50.00')
  })

  it('a group with sub-groups but no ledgers of its own has empty ledgerRows and still lists each sub-group', () => {
    const level = buildGroupLevelSummary(group(1, 'Current Assets', [group(2, 'Bank Accounts', [], [])], []))
    expect(level.ledgerRows).toEqual([])
    expect(level.subgroupRows.map((r) => r.name)).toEqual(['Bank Accounts'])
  })

  it('a leaf group (no children, no ledgers) returns everything empty, not an error', () => {
    const level = buildGroupLevelSummary(group(1, 'Empty Group', [], []))
    expect(level.subgroupRows).toEqual([])
    expect(level.ledgerRows).toEqual([])
    expect(level.debitTotal).toBe('0.00')
    expect(level.creditTotal).toBe('0.00')
  })

  it('direct ledgers and direct sub-groups are each sorted by name independently', () => {
    const level = buildGroupLevelSummary(group(1, 'Root', [
      group(3, 'Zeta Group', [], []), group(2, 'Alpha Group', [], []),
    ], [
      ledger(20, 'Zebra Ledger', null, '1.00'), ledger(10, 'Apple Ledger', null, '2.00'),
    ]))
    expect(level.subgroupRows.map((r) => r.name)).toEqual(['Alpha Group', 'Zeta Group'])
    expect(level.ledgerRows.map((r) => r.name)).toEqual(['Apple Ledger', 'Zebra Ledger'])
  })
})

describe('buildGroupLevelSummary — orphan detail lines (e.g. Closing Stock)', () => {
  it('omitting detailLines reproduces the exact pre-existing behavior (no orphan rows, no change to totals)', () => {
    const root = group(1, 'Current Assets', [], [ledger(40, 'CGST ITC', null, '-50000.00')])
    const level = buildGroupLevelSummary(root)
    expect(level.orphanRows).toEqual([])
    expect(level.debitTotal).toBe('50000.00')
    expect(level.creditTotal).toBe('0.00')
  })

  it('a detail line under this group with no matching chart ledger or sub-group becomes an orphan row, included in the totals', () => {
    const root = group(1, 'Current Assets', [], [ledger(40, 'CGST ITC', null, '-50000.00')])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Closing Stock', amount: '626347.74' },
    ])
    expect(level.orphanRows).toEqual([{ name: 'Closing Stock', side: 'credit', amount: '626347.74' }])
    // Grand Total now includes it (50000.00 Dr from CGST ITC unaffected on the debit side; credit gains it).
    expect(level.debitTotal).toBe('50000.00')
    expect(level.creditTotal).toBe('626347.74')
  })

  it('a negative orphan amount renders unsigned on the Debit side, same sign rule as everything else', () => {
    const root = group(1, 'Current Assets', [], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Some Adjustment', amount: '-1234.50' },
    ])
    expect(level.orphanRows).toEqual([{ name: 'Some Adjustment', side: 'debit', amount: '1234.50' }])
    expect(level.debitTotal).toBe('1234.50')
  })

  it('a detail line that already matches a known sub-group name is never duplicated as an orphan row', () => {
    const debtors = group(2, 'Sundry Debtors', [], [])
    const root = group(1, 'Current Assets', [debtors], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Sundry Debtors', amount: '-150841.03' },
    ])
    expect(level.orphanRows).toEqual([])
    expect(level.subgroupRows).toHaveLength(1)
    // This sub-group has no ledgers of its own (chart-ledger total 0.00), so it disagrees with
    // Tally's own reported -150841.03 for the same name — exactly today's real Sundry Debtors case.
    expect(level.subgroupRows[0].chartLedgerMismatch).toEqual({
      reportedAmount: '-150841.03', chartLedgerAmount: '0.00', difference: '-150841.03',
    })
  })

  it('a detail line that already matches a known direct ledger name is never duplicated as an orphan row', () => {
    const root = group(1, 'Current Assets', [], [ledger(40, 'CGST ITC', null, '-50000.00')])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'CGST ITC', amount: '-50000.00' },
    ])
    expect(level.orphanRows).toEqual([])
  })

  it('a detail line under a DIFFERENT parent is ignored, never bleeding into this level', () => {
    const root = group(1, 'Current Assets', [], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Fixed Assets', lineLabel: 'Computer', amount: '-50000.00' },
    ])
    expect(level.orphanRows).toEqual([])
  })

  it('a detail line with a null amount is skipped, not shown as a "Blank" orphan row', () => {
    const root = group(1, 'Current Assets', [], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Something Blank', amount: null },
    ])
    expect(level.orphanRows).toEqual([])
  })

  it('multiple orphan rows are sorted by name', () => {
    const root = group(1, 'Current Assets', [], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Zeta Value', amount: '1.00' },
      { parentLabel: 'Current Assets', lineLabel: 'Closing Stock', amount: '2.00' },
    ])
    expect(level.orphanRows.map((r) => r.name)).toEqual(['Closing Stock', 'Zeta Value'])
  })
})

describe('buildGroupLevelSummary — chartLedgerMismatch (Tally\'s own reported sub-group figure vs the chart-ledger sum)', () => {
  it('no detail line for this sub-group at all → null, nothing to compare against', () => {
    const debtors = group(2, 'Sundry Debtors', [], [ledger(30, 'Alfa Provisions', null, '-1000.00')])
    const root = group(1, 'Current Assets', [debtors], [])
    const level = buildGroupLevelSummary(root, [])
    expect(level.subgroupRows[0].chartLedgerMismatch).toBe(null)
  })

  it('Tally\'s reported figure agrees with the chart-ledger sum, to the cent → null, not a mismatch', () => {
    const debtors = group(2, 'Sundry Debtors', [], [ledger(30, 'Alfa Provisions', null, '-1000.00')])
    const root = group(1, 'Current Assets', [debtors], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Sundry Debtors', amount: '-1000.00' },
    ])
    expect(level.subgroupRows[0].chartLedgerMismatch).toBe(null)
  })

  it('a 1-cent disagreement still counts — no tolerance band, same discipline as detailMismatches', () => {
    const debtors = group(2, 'Sundry Debtors', [], [ledger(30, 'Alfa Provisions', null, '-1000.00')])
    const root = group(1, 'Current Assets', [debtors], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Sundry Debtors', amount: '-1000.01' },
    ])
    expect(level.subgroupRows[0].chartLedgerMismatch).toEqual({
      reportedAmount: '-1000.01', chartLedgerAmount: '-1000.00', difference: '-0.01',
    })
  })

  it('a credit-side chart-ledger total is netted with the correct sign before comparing', () => {
    const debtors = group(2, 'Sundry Creditors', [], [ledger(30, 'Vendor A', null, '500.00')])
    const root = group(1, 'Current Liabilities', [debtors], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Liabilities', lineLabel: 'Sundry Creditors', amount: '600.00' },
    ])
    expect(level.subgroupRows[0].chartLedgerMismatch).toEqual({
      reportedAmount: '600.00', chartLedgerAmount: '500.00', difference: '100.00',
    })
  })

  it('mismatch is per sub-group — one disagreeing and one agreeing sub-group at the same level are independent', () => {
    const debtors = group(2, 'Sundry Debtors', [], [ledger(30, 'Alfa Provisions', null, '-1000.00')])
    const creditors = group(3, 'Sundry Creditors', [], [ledger(31, 'Vendor A', null, '500.00')])
    const root = group(1, 'Current Assets', [debtors, creditors], [])
    const level = buildGroupLevelSummary(root, [
      { parentLabel: 'Current Assets', lineLabel: 'Sundry Debtors', amount: '-9999.00' }, // disagrees
      { parentLabel: 'Current Assets', lineLabel: 'Sundry Creditors', amount: '500.00' }, // agrees
    ])
    const byName = new Map(level.subgroupRows.map((r) => [r.name, r.chartLedgerMismatch]))
    expect(byName.get('Sundry Debtors')).not.toBe(null)
    expect(byName.get('Sundry Creditors')).toBe(null)
  })
})

describe('parseLedgerNodeId', () => {
  it('recovers the real chart_ledgers.id from a ledger node id', () => {
    expect(parseLedgerNodeId('ledger:716')).toBe(716)
  })

  it('returns null for a group node id, never misreading it as a ledger id', () => {
    expect(parseLedgerNodeId('group:42')).toBeNull()
  })

  it('returns null for an unrelated id shape (e.g. a P&L/Balance Sheet report-line node id)', () => {
    expect(parseLedgerNodeId('line:7')).toBeNull()
    expect(parseLedgerNodeId('not-a-ledger-id')).toBeNull()
  })
})
