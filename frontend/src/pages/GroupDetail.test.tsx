import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ReactNode } from 'react'
import { GroupDetail } from './GroupDetail'
import * as api from '../lib/api'
import type { ChartTree, ChartTreeGroupNode, ChartTreeLedgerNode, SnapshotChartDrilldown, SnapshotDetailResponse, SnapshotLedgerVoucherCounts } from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getSnapshotChartDrilldown: vi.fn(),
    getChartTree: vi.fn(),
    getSnapshotLedgerVoucherCounts: vi.fn(),
    getSnapshotDetail: vi.fn(),
  }
})

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
  return render(
    <Routes>
      <Route path="/reports/group/:snapshotId/:lineOrder" element={<GroupDetail />} />
      <Route path="/reports/group/:snapshotId/:lineOrder/subgroup/:groupGuid" element={<GroupDetail />} />
    </Routes>,
    { wrapper },
  )
}

// Real screenshot shape, with small fabricated amounts: Current Assets -> Sundry Debtors -> VIP Debtors,
// plus a ledger directly under Current Assets (CGST ITC) — the exact mix of sub-group and direct-ledger
// rows a real TallyPrime Group Summary screen shows at one level.
function ledger(id: number, guid: string, name: string, closingBalance: string | null): ChartTreeLedgerNode {
  return {
    id, guid, masterId: id, alterId: 1, name, rawName: name, isRoot: false,
    rawParentName: 'n/a', rawOpening: null, openingBalance: null, rawClosing: closingBalance, closingBalance,
  }
}

const BIG_DEBTOR = ledger(50, 'l-big', 'Big Debtor', '100000.00')
const VIP_DEBTORS: ChartTreeGroupNode = {
  id: 3, guid: 'g-vip', masterId: 3, alterId: 1, name: 'VIP Debtors', rawName: 'VIP Debtors', isRoot: false,
  depth: 2, rawParentName: 'Sundry Debtors', children: [], ledgers: [BIG_DEBTOR],
}
const ALFA = ledger(30, 'l-alfa', 'Alfa Provisions', '-151912.00')
const ZETA = ledger(31, 'l-zeta', 'Zeta Provisions', '25556.00')
const SUNDRY_DEBTORS: ChartTreeGroupNode = {
  id: 2, guid: 'g-sd', masterId: 2, alterId: 1, name: 'Sundry Debtors', rawName: 'Sundry Debtors', isRoot: false,
  depth: 1, rawParentName: 'Current Assets', children: [VIP_DEBTORS], ledgers: [ALFA, ZETA],
}
const CGST_ITC = ledger(40, 'l-cgst', 'CGST ITC', '50000.00')
const CURRENT_ASSETS: ChartTreeGroupNode = {
  id: 1, guid: 'g-ca', masterId: 1, alterId: 1, name: 'Current Assets', rawName: 'Current Assets', isRoot: true,
  depth: 0, rawParentName: 'Primary', children: [SUNDRY_DEBTORS], ledgers: [CGST_ITC],
}

const TREE: ChartTree = { roots: [CURRENT_ASSETS], rootLedgers: [], unplaced: { groups: [], ledgers: [] } }

function metadata(overrides: Partial<SnapshotChartDrilldown> = {}): SnapshotChartDrilldown {
  return {
    snapshotId: 174,
    reportType: 'BALANCE_SHEET',
    fromDate: '2020-04-01',
    toDate: '2021-03-31',
    companyName: 'Venkateshwara Traders',
    chartLinkStatus: 'LINKED',
    chartExtractionId: 884,
    chartExtractionStatus: 'OK',
    chartBalanceFromDate: '2020-04-01',
    chartBalanceToDate: '2021-03-31',
    groups: [
      { lineOrder: 7, lineLabel: 'Current Assets', reportedAmount: '175556.00', chartGroupGuid: 'g-ca', chartGroupName: 'Current Assets' },
    ],
    ...overrides,
  }
}

function voucherCounts(counts: Record<number, number> = {}): SnapshotLedgerVoucherCounts {
  return { chartExtractionId: 884, counts }
}

function snapshotDetail(detailLines: SnapshotDetailResponse['detailLines'] = []): SnapshotDetailResponse {
  return {
    id: 174, companyName: 'Venkateshwara Traders', reportType: 'BALANCE_SHEET',
    fromDate: '2020-04-01', toDate: '2021-03-31', periodLabel: null,
    fetchedAt: '2026-11-19 00:00:00', status: 'OK', errorMessage: null,
    lines: [], detailLines, detailMismatches: [],
  }
}

beforeEach(() => {
  vi.mocked(api.getSnapshotChartDrilldown).mockReset()
  vi.mocked(api.getChartTree).mockReset()
  vi.mocked(api.getSnapshotLedgerVoucherCounts).mockReset()
  vi.mocked(api.getSnapshotDetail).mockReset()
  vi.mocked(api.getSnapshotChartDrilldown).mockResolvedValue(metadata())
  vi.mocked(api.getChartTree).mockResolvedValue(TREE)
  vi.mocked(api.getSnapshotLedgerVoucherCounts).mockResolvedValue(voucherCounts())
  vi.mocked(api.getSnapshotDetail).mockResolvedValue(snapshotDetail())
})

describe('GroupDetail — one level at a time', () => {
  it('the header\'s reported amount is unsigned with a Dr/Cr suffix, never a leading minus sign', async () => {
    vi.mocked(api.getSnapshotChartDrilldown).mockResolvedValue(metadata({
      groups: [{ lineOrder: 7, lineLabel: 'Current Assets', reportedAmount: '-3959004.80', chartGroupGuid: 'g-ca', chartGroupName: 'Current Assets' }],
    }))
    renderAt('/reports/group/174/7')

    expect(await screen.findByText('39,59,004.80 Dr')).toBeInTheDocument()
    expect(screen.queryByText(/-39,59,004\.80/)).not.toBeInTheDocument()
  })

  it('shows the linked chart\'s own period, Tally-style, next to the reported amount', async () => {
    renderAt('/reports/group/174/7')
    expect(await screen.findByText('Current Assets')).toBeInTheDocument()
    expect(screen.getByText('1-Apr-20 to 31-Mar-21')).toBeInTheDocument()
  })

  it('shows the company name alongside the period on one subtitle row', async () => {
    renderAt('/reports/group/174/7')
    await screen.findByText('Current Assets')
    expect(screen.getByText('Venkateshwara Traders')).toBeInTheDocument()
  })

  it('top level shows the sub-group as one bold total row and the direct ledger as its own row — never flattened', async () => {
    renderAt('/reports/group/174/7')

    expect(await screen.findByText('Sundry Debtors')).toBeInTheDocument()
    expect(screen.getByText('CGST ITC')).toBeInTheDocument()
    // The sub-group's own descendants never appear as rows at this level.
    expect(screen.queryByText('Alfa Provisions')).not.toBeInTheDocument()
    expect(screen.queryByText('Big Debtor')).not.toBeInTheDocument()
    // Sundry Debtors' row is its WHOLE subtree total (Alfa -151912 debit, Zeta +25556 and Big Debtor +100000 credit).
    const sundryRow = screen.getByText('Sundry Debtors').closest('tr')!
    expect(within(sundryRow).getByText('1,51,912.00')).toBeInTheDocument()
    expect(within(sundryRow).getByText('1,25,556.00')).toBeInTheDocument()
    // Grand Total for this level is still the group's whole subtree (same figure as before this feature existed).
    const grandTotalRow = screen.getByText('Grand Total').closest('tr')!
    expect(within(grandTotalRow).getByText('1,51,912.00')).toBeInTheDocument()
    expect(within(grandTotalRow).getByText('1,75,556.00')).toBeInTheDocument()
    // No breadcrumb at the top level — there is nowhere "up" to show.
    expect(screen.queryByRole('navigation', { name: /breadcrumb/i })).not.toBeInTheDocument()
  })

  it('clicking the sub-group row drills into just that sub-group, with a breadcrumb back to the parent', async () => {
    const user = userEvent.setup()
    renderAt('/reports/group/174/7')

    await user.click(await screen.findByText('Sundry Debtors'))

    expect(await screen.findByText('Alfa Provisions')).toBeInTheDocument()
    expect(screen.getByText('Zeta Provisions')).toBeInTheDocument()
    expect(screen.getByText('VIP Debtors')).toBeInTheDocument()
    // CGST ITC belongs to the parent level, not here.
    expect(screen.queryByText('CGST ITC')).not.toBeInTheDocument()
    // Breadcrumb: "Current Assets" (link, parent) and "Sundry Debtors" (current, not a link).
    const nav = screen.getByRole('navigation', { name: /breadcrumb/i })
    expect(nav).toHaveTextContent('Current Assets')
    expect(nav).toHaveTextContent('Sundry Debtors')
    expect(screen.getByRole('link', { name: 'Current Assets' })).toHaveAttribute('href', '/reports/group/174/7')
  })

  it('the breadcrumb for a third level lists the full chain, each ancestor a link to its own level', async () => {
    renderAt('/reports/group/174/7/subgroup/g-vip')

    expect(await screen.findByText('Big Debtor')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: /breadcrumb/i })
    expect(nav).toHaveTextContent('Current Assets')
    expect(nav).toHaveTextContent('Sundry Debtors')
    expect(nav).toHaveTextContent('VIP Debtors')
    expect(screen.getByRole('link', { name: 'Current Assets' })).toHaveAttribute('href', '/reports/group/174/7')
    expect(screen.getByRole('link', { name: 'Sundry Debtors' })).toHaveAttribute('href', '/reports/group/174/7/subgroup/g-sd')
  })

  it("a ledger link below the top level carries the current sub-group as a query param, for the back-to-group link", async () => {
    renderAt('/reports/group/174/7/subgroup/g-sd')

    const link = await screen.findByRole('link', { name: 'Alfa Provisions' })
    expect(link).toHaveAttribute('href', '/reports/group/174/7/ledger/30?group=g-sd')
  })

  it('a ledger link at the top level carries no query param at all (unchanged from before this feature)', async () => {
    renderAt('/reports/group/174/7')
    expect(await screen.findByRole('link', { name: 'CGST ITC' })).toHaveAttribute('href', '/reports/group/174/7/ledger/40')
  })

  it('vouchers-first sorting still applies within one level\'s direct ledgers, overriding alphabetical order', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherCounts).mockResolvedValue(voucherCounts({ [ZETA.id]: 2 }))
    renderAt('/reports/group/174/7/subgroup/g-sd')

    await screen.findByText('Alfa Provisions')
    const names = screen.getAllByText(/Provisions$/).map((el) => el.textContent)
    expect(names).toEqual(['Zeta Provisions', 'Alfa Provisions'])
    // Voucher count has its own dedicated column now, not an inline badge next to the name.
    const row = screen.getByText('Zeta Provisions').closest('tr')!
    const cells = within(row).getAllByRole('cell')
    expect(cells[1]).toHaveTextContent('2')
  })

  it('voucher count has its own column — blank for a sub-group row, since a sub-group total has no single voucher count of its own', async () => {
    renderAt('/reports/group/174/7')

    await screen.findByText('Sundry Debtors')
    const subgroupRow = screen.getByText('Sundry Debtors').closest('tr')!
    const cells = within(subgroupRow).getAllByRole('cell')
    expect(screen.getByText('Vouchers')).toBeInTheDocument()
    expect(cells[1]).toHaveTextContent('')
  })

  it('a sub-group guid that does not belong to this report line\'s hierarchy is rejected, not silently resolved', async () => {
    renderAt('/reports/group/174/7/subgroup/g-not-real')
    expect(await screen.findByText(/does not belong to "Current Assets"/)).toBeInTheDocument()
  })

  it('a report line with no definitive chart-group match shows that message, unaffected by this feature', async () => {
    vi.mocked(api.getSnapshotChartDrilldown).mockResolvedValue(metadata({ groups: [] }))
    renderAt('/reports/group/174/7')
    expect(await screen.findByText(/no definitive chart-group match/)).toBeInTheDocument()
  })

  it('shows an orphan figure (e.g. Closing Stock) that Tally reports with no backing ledger, folded into the Grand Total', async () => {
    vi.mocked(api.getSnapshotDetail).mockResolvedValue(snapshotDetail([
      { detailOrder: 1, parentLineOrder: 7, parentLabel: 'Current Assets', lineLabel: 'Closing Stock', rawLabel: 'Closing Stock', amountField: 'BSSUBAMT', rawAmount: '626347.74', amount: '626347.74' },
    ]))
    renderAt('/reports/group/174/7')

    expect(await screen.findByText('Closing Stock')).toBeInTheDocument()
    expect(screen.getByText(/reported by Tally, no ledger behind it/)).toBeInTheDocument()
    const closingStockRow = screen.getByText('Closing Stock').closest('tr')!
    expect(within(closingStockRow).getByText('6,26,347.74')).toBeInTheDocument()
    // Grand Total credit gains the orphan figure on top of Sundry Debtors' (1,25,556.00) and CGST ITC's
    // (50,000.00) own credit contributions: 125556.00 + 50000.00 + 626347.74 = 801903.74.
    const grandTotalRow = screen.getByText('Grand Total').closest('tr')!
    expect(within(grandTotalRow).getByText('8,01,903.74')).toBeInTheDocument()
    // Opening/Closing Stock are the only orphan rows with their own further drill-down — into
    // the Stock Item master, not a voucher/sub-ledger like every other row on this page.
    expect(screen.getByRole('link', { name: 'Closing Stock' })).toHaveAttribute('href', '/reports/174/stock/closing')
  })

  it('an orphan figure that is NOT Opening/Closing Stock stays plain text, never a stock-drilldown link', async () => {
    vi.mocked(api.getSnapshotDetail).mockResolvedValue(snapshotDetail([
      { detailOrder: 1, parentLineOrder: 7, parentLabel: 'Current Assets', lineLabel: 'Some Other Caption', rawLabel: 'Some Other Caption', amountField: 'BSSUBAMT', rawAmount: '100.00', amount: '100.00' },
    ]))
    renderAt('/reports/group/174/7')

    expect(await screen.findByText('Some Other Caption')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Some Other Caption' })).not.toBeInTheDocument()
  })

  it('a detail line already shown as a sub-group row (e.g. Sundry Debtors) is never duplicated as an orphan row', async () => {
    vi.mocked(api.getSnapshotDetail).mockResolvedValue(snapshotDetail([
      { detailOrder: 1, parentLineOrder: 7, parentLabel: 'Current Assets', lineLabel: 'Sundry Debtors', rawLabel: 'Sundry Debtors', amountField: 'BSSUBAMT', rawAmount: '-150841.03', amount: '-150841.03' },
    ]))
    renderAt('/reports/group/174/7')

    await screen.findByText('Sundry Debtors')
    // Exactly one "Sundry Debtors" row (the real sub-group row), never a second orphan row for it.
    expect(screen.getAllByText('Sundry Debtors')).toHaveLength(1)
    expect(screen.queryByText(/reported by Tally, no ledger behind it/)).not.toBeInTheDocument()
  })

  it('an orphan figure never appears at a deeper level — report_detail_lines only ever has top-level parents', async () => {
    vi.mocked(api.getSnapshotDetail).mockResolvedValue(snapshotDetail([
      { detailOrder: 1, parentLineOrder: 7, parentLabel: 'Current Assets', lineLabel: 'Closing Stock', rawLabel: 'Closing Stock', amountField: 'BSSUBAMT', rawAmount: '626347.74', amount: '626347.74' },
    ]))
    renderAt('/reports/group/174/7/subgroup/g-sd')

    await screen.findByText('Alfa Provisions')
    expect(screen.queryByText('Closing Stock')).not.toBeInTheDocument()
  })

  it('a leaf sub-group (no children, no ledgers of its own) shows the empty-group message', async () => {
    const emptyGroup: ChartTreeGroupNode = {
      id: 9, guid: 'g-empty', masterId: 9, alterId: 1, name: 'Empty Group', rawName: 'Empty Group', isRoot: true,
      depth: 0, rawParentName: 'Primary', children: [], ledgers: [],
    }
    vi.mocked(api.getChartTree).mockResolvedValue({ roots: [emptyGroup], rootLedgers: [], unplaced: { groups: [], ledgers: [] } })
    vi.mocked(api.getSnapshotChartDrilldown).mockResolvedValue(metadata({
      groups: [{ lineOrder: 7, lineLabel: 'Empty Group', reportedAmount: null, chartGroupGuid: 'g-empty', chartGroupName: 'Empty Group' }],
    }))
    renderAt('/reports/group/174/7')
    expect(await screen.findByText('This chart group has no ledgers of its own.')).toBeInTheDocument()
  })
})
