import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ReactNode } from 'react'
import { GroupLedgerVouchers } from './GroupLedgerVouchers'
import * as api from '../lib/api'
import type {
  ChartTree, ChartTreeGroupNode, ChartTreeLedgerNode, LedgerVouchersResult, LedgerVoucherMonthsResult,
  SnapshotChartDrilldown,
} from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getSnapshotLedgerVouchers: vi.fn(),
    getSnapshotLedgerVoucherMonths: vi.fn(),
    getSnapshotChartDrilldown: vi.fn(),
    getChartTree: vi.fn(),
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
      <Route path="/reports/group/:snapshotId/:lineOrder/ledger/:ledgerId" element={<GroupLedgerVouchers />} />
    </Routes>,
    { wrapper },
  )
}

// Same fixture shape as GroupDetail.test.tsx: Current Assets -> Sundry Debtors -> VIP Debtors,
// with Alfa Provisions sitting directly under Sundry Debtors.
function ledger(id: number, guid: string, name: string): ChartTreeLedgerNode {
  return {
    id, guid, masterId: id, alterId: 1, name, rawName: name, isRoot: false,
    rawParentName: 'n/a', rawOpening: null, openingBalance: null, rawClosing: null, closingBalance: null,
  }
}
const ALFA = ledger(30, 'l-alfa', 'Alfa Provisions')
const VIP_DEBTORS: ChartTreeGroupNode = {
  id: 3, guid: 'g-vip', masterId: 3, alterId: 1, name: 'VIP Debtors', rawName: 'VIP Debtors', isRoot: false,
  depth: 2, rawParentName: 'Sundry Debtors', children: [], ledgers: [],
}
const SUNDRY_DEBTORS: ChartTreeGroupNode = {
  id: 2, guid: 'g-sd', masterId: 2, alterId: 1, name: 'Sundry Debtors', rawName: 'Sundry Debtors', isRoot: false,
  depth: 1, rawParentName: 'Current Assets', children: [VIP_DEBTORS], ledgers: [ALFA],
}
const CURRENT_ASSETS: ChartTreeGroupNode = {
  id: 1, guid: 'g-ca', masterId: 1, alterId: 1, name: 'Current Assets', rawName: 'Current Assets', isRoot: true,
  depth: 0, rawParentName: 'Primary', children: [SUNDRY_DEBTORS], ledgers: [],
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

function vouchersResult(overrides: Partial<LedgerVouchersResult> = {}): LedgerVouchersResult {
  return {
    chartLedgerId: 30,
    chartLedgerGuid: 'l-alfa',
    chartLedgerName: 'Alfa Provisions',
    chartExtractionId: 884,
    companyId: 1,
    companyName: 'Venkateshwara Traders',
    balanceFromDate: '2020-04-01',
    balanceToDate: '2021-03-31',
    total: 0,
    vouchers: [],
    ...overrides,
  }
}

function monthsResult(overrides: Partial<LedgerVoucherMonthsResult> = {}): LedgerVoucherMonthsResult {
  return {
    chartLedgerId: 30,
    chartLedgerGuid: 'l-alfa',
    chartLedgerName: 'Alfa Provisions',
    chartExtractionId: 884,
    companyId: 1,
    companyName: 'Venkateshwara Traders',
    balanceFromDate: '2020-04-01',
    balanceToDate: '2021-03-31',
    openingBalance: null,
    closingBalanceVerified: null,
    carriedForwardBalance: null,
    // Default: a single month, so the existing header/breadcrumb/period tests below (which don't care
    // about the monthly list itself) skip straight past it, same as before this feature existed.
    months: [{ month: '2020-04-01', voucherCount: 0, debitTotal: '0.00', creditTotal: '0.00', closingBalance: null }],
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getSnapshotLedgerVouchers).mockReset()
  vi.mocked(api.getSnapshotLedgerVoucherMonths).mockReset()
  vi.mocked(api.getSnapshotChartDrilldown).mockReset()
  vi.mocked(api.getChartTree).mockReset()
  vi.mocked(api.getSnapshotChartDrilldown).mockResolvedValue(metadata())
  vi.mocked(api.getChartTree).mockResolvedValue(TREE)
  vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult())
  vi.mocked(api.getSnapshotLedgerVouchers).mockResolvedValue(vouchersResult())
})

describe('GroupLedgerVouchers — period and breadcrumb', () => {
  it('shows the ledger\'s own period, Tally-style, next to its name', async () => {
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')
    expect(await screen.findByRole('heading', { name: 'Alfa Provisions' })).toBeInTheDocument()
    expect(screen.getByText('1-Apr-20 to 31-Mar-21')).toBeInTheDocument()
  })

  it('shows the full breadcrumb chain down to the ledger when opened from a nested sub-group', async () => {
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    const nav = await screen.findByRole('navigation', { name: /ledger breadcrumb/i })
    expect(nav).toHaveTextContent('Current Assets')
    expect(nav).toHaveTextContent('Sundry Debtors')
    expect(nav).toHaveTextContent('Alfa Provisions')
    expect(screen.getByRole('link', { name: 'Current Assets' })).toHaveAttribute('href', '/reports/group/174/7')
    expect(screen.getByRole('link', { name: 'Sundry Debtors' })).toHaveAttribute('href', '/reports/group/174/7/subgroup/g-sd')
  })

  it('shows a one-segment-plus-ledger breadcrumb when opened directly from the top-level group (no ?group param)', async () => {
    renderAt('/reports/group/174/7/ledger/30')

    const nav = await screen.findByRole('navigation', { name: /ledger breadcrumb/i })
    expect(nav).toHaveTextContent('Current Assets')
    expect(nav).toHaveTextContent('Alfa Provisions')
    expect(screen.queryByText('Sundry Debtors')).not.toBeInTheDocument()
  })

  it('omits the period line when the chart has no recorded window, rather than showing a blank or a guess', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({ balanceFromDate: null, balanceToDate: null }))
    vi.mocked(api.getSnapshotLedgerVouchers).mockResolvedValue(vouchersResult({ balanceFromDate: null, balanceToDate: null }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    await screen.findByRole('heading', { name: 'Alfa Provisions' })
    expect(screen.queryByText('1-Apr-20 to 31-Mar-21')).not.toBeInTheDocument()
  })
})

describe('GroupLedgerVouchers — Tally-style monthly grouping', () => {
  it('a single month of activity skips the month list and opens its vouchers directly, preserving ?group in the call', async () => {
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    await screen.findByRole('heading', { name: 'Alfa Provisions' })
    expect(api.getSnapshotLedgerVouchers).toHaveBeenCalledWith(174, 30, { limit: 20, offset: 0, month: '2020-04-01' })
    expect(screen.queryByText(/back to months/i)).not.toBeInTheDocument()
  })

  it('shows Opening/Current Total/Closing Balance for the single auto-selected month, seeded from the ledger\'s own opening balance', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({
      openingBalance: '-500000.00',
      months: [{ month: '2020-04-01', voucherCount: 10, debitTotal: '31536.00', creditTotal: '147035.60', closingBalance: '-384500.40' }],
    }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    await screen.findByText('Opening Balance')
    expect(screen.getByText('5,00,000.00 Dr')).toBeInTheDocument()
    expect(screen.getByText('Current Total')).toBeInTheDocument()
    expect(screen.getByText('Closing Balance')).toBeInTheDocument()
    expect(screen.getByText('3,84,500.40 Dr')).toBeInTheDocument()
  })

  it('more than one month shows the monthly list first, without fetching any vouchers yet', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({
      months: [
        { month: '2020-04-01', voucherCount: 2, debitTotal: '500.00', creditTotal: '0.00', closingBalance: null },
        { month: '2020-05-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null },
      ],
    }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    expect(await screen.findByText('Apr-20')).toBeInTheDocument()
    expect(screen.getByText('May-20')).toBeInTheDocument()
    expect(api.getSnapshotLedgerVouchers).not.toHaveBeenCalled()
  })

  it('clicking a month opens its vouchers and keeps the existing ?group param; "Back to months" returns to the list', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({
      months: [
        { month: '2020-04-01', voucherCount: 1, debitTotal: '500.00', creditTotal: '0.00', closingBalance: null },
        { month: '2020-05-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null },
      ],
    }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    await screen.findByText('Apr-20')
    await user.click(screen.getByText('Apr-20'))

    await screen.findByText(/back to months/i)
    expect(api.getSnapshotLedgerVouchers).toHaveBeenCalledWith(174, 30, { limit: 20, offset: 0, month: '2020-04-01' })
    // The breadcrumb's "Sundry Debtors" link still carries ?group=g-sd — the month drill-down must not drop it.
    expect(screen.getByRole('link', { name: 'Sundry Debtors' })).toHaveAttribute('href', '/reports/group/174/7/subgroup/g-sd')

    await user.click(screen.getByText(/back to months/i))
    await screen.findByText('May-20')
  })

  it('shows a Closing Balance column, Tally-style Dr/Cr, only when the backend computed one (e.g. a Balance Sheet drilldown)', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({
      closingBalanceVerified: true,
      months: [
        { month: '2020-04-01', voucherCount: 10, debitTotal: '31536.00', creditTotal: '147035.60', closingBalance: '-384500.40' },
        { month: '2020-05-01', voucherCount: 17, debitTotal: '355258.80', creditTotal: '241373.08', closingBalance: '-498386.12' },
      ],
    }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    await screen.findByText('Closing Balance')
    expect(screen.getByText('3,84,500.40 Dr')).toBeInTheDocument()
    expect(screen.getByText('4,98,386.12 Dr')).toBeInTheDocument()
  })

  it('shows a visible warning only on a real, detected closing-balance discrepancy', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({
      closingBalanceVerified: false,
      months: [
        { month: '2020-04-01', voucherCount: 10, debitTotal: '31536.00', creditTotal: '147035.60', closingBalance: '-384500.40' },
        { month: '2020-05-01', voucherCount: 17, debitTotal: '355258.80', creditTotal: '241373.08', closingBalance: '-498386.12' },
      ],
    }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    await screen.findByText('Closing Balance')
    expect(screen.getByRole('tooltip')).toHaveTextContent(/doesn't match/i)
  })

  it('zero months at all shows the honest empty state, never calling getSnapshotLedgerVouchers', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({ months: [] }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    expect(await screen.findByText(/no vouchers are definitively matched to this ledger for this report/i)).toBeInTheDocument()
    expect(api.getSnapshotLedgerVouchers).not.toHaveBeenCalled()
  })

  it('shows a "carried forward" explanation instead of the generic empty state when opening equals closing with zero vouchers', async () => {
    vi.mocked(api.getSnapshotLedgerVoucherMonths).mockResolvedValue(monthsResult({
      carriedForwardBalance: '-3500.00',
      months: [],
    }))
    renderAt('/reports/group/174/7/ledger/30?group=g-sd')

    expect(await screen.findByText(/carried forward/i)).toBeInTheDocument()
    expect(screen.getByText(/carried forward/i)).toHaveTextContent('3,500.00 Dr')
    expect(screen.queryByText(/no vouchers are definitively matched/i)).not.toBeInTheDocument()
    expect(api.getSnapshotLedgerVouchers).not.toHaveBeenCalled()
  })
})
