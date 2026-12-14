import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ReactNode } from 'react'
import { LedgerDetail } from './LedgerDetail'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getLedgerVouchers: vi.fn(),
    getLedgerVoucherMonths: vi.fn(),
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
      <Route path="/chart-of-accounts/ledgers/:ledgerId" element={<LedgerDetail />} />
    </Routes>,
    { wrapper },
  )
}

function monthsResult(overrides: Partial<api.LedgerVoucherMonthsResult> = {}): api.LedgerVoucherMonthsResult {
  return {
    chartLedgerId: 10,
    chartLedgerGuid: 'guid-10',
    chartLedgerName: 'Sales',
    chartExtractionId: 462,
    companyId: 1,
    companyName: 'Venkateshwara Traders',
    balanceFromDate: '2020-04-01',
    balanceToDate: '2021-03-31',
    openingBalance: null,
    closingBalanceVerified: null,
    carriedForwardBalance: null,
    months: [{ month: '2020-12-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null }],
    ...overrides,
  }
}

function result(overrides: Partial<api.LedgerVouchersResult> = {}): api.LedgerVouchersResult {
  return {
    chartLedgerId: 10,
    chartLedgerGuid: 'guid-10',
    chartLedgerName: 'Sales',
    chartExtractionId: 462,
    companyId: 1,
    companyName: 'Venkateshwara Traders',
    balanceFromDate: '2020-04-01',
    balanceToDate: '2021-03-31',
    total: 1,
    vouchers: [
      {
        voucherId: 55,
        voucherExtractionId: 27,
        voucherDate: '2020-12-15',
        voucherType: 'Sales',
        voucherNumber: 'INV-001',
        narration: 'Sold goods',
        isCancelled: false,
        isOptional: false,
        affectsAccounts: true,
        entriesBalance: true,
        contraLedgers: [],
        entry: {
          entryId: 1,
          entryOrder: 1,
          ledgerName: 'Sales',
          rawLedgerName: 'Sales',
          rawAmount: '-1000.00',
          amount: '-1000.00',
          isDeemedPositive: true,
          matchNote: 'Matched by unique name within this chart extraction.',
        },
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getLedgerVouchers).mockReset()
  vi.mocked(api.getLedgerVoucherMonths).mockReset()
})

describe('LedgerDetail', () => {
  it('shows an error for an invalid (non-numeric) ledger id without calling the API', () => {
    renderAt('/chart-of-accounts/ledgers/not-a-number')
    expect(screen.getByText(/invalid ledger link/i)).toBeInTheDocument()
    expect(api.getLedgerVoucherMonths).not.toHaveBeenCalled()
  })

  it('shows a breadcrumb back to Chart of Accounts and the ledger\'s own period, Tally-style', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult())
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sales' })).toBeInTheDocument())
    const nav = screen.getByRole('navigation', { name: /ledger breadcrumb/i })
    expect(within(nav).getByRole('link', { name: 'Chart of Accounts' })).toHaveAttribute('href', '/chart-of-accounts?extraction=462')
    expect(within(nav).getByText('Sales')).toBeInTheDocument()
    // Company name and period sit together on one subtitle row, Tally-style — not stacked separately.
    expect(screen.getByText('Venkateshwara Traders')).toBeInTheDocument()
    expect(screen.getByText('1-Apr-20 to 31-Mar-21')).toBeInTheDocument()
  })

  it('shows "Not recorded" for the period when the chart extraction has no recorded window, not a blank or a guess', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(
      monthsResult({ balanceFromDate: null, balanceToDate: null }),
    )
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Not recorded')).toBeInTheDocument())
  })

  it('a ledger whose activity falls inside a single month skips the month list and shows its vouchers directly', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult())
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('2020-12-15')).toBeInTheDocument())
    expect(api.getLedgerVouchers).toHaveBeenCalledWith(10, { limit: 20, offset: 0, month: '2020-12-01' })
    expect(screen.getByText('#462')).toBeInTheDocument()
    expect(screen.getByText('Venkateshwara Traders')).toBeInTheDocument()
    // Only one month exists, so there is nothing to go "back" to.
    expect(screen.queryByText(/back to months/i)).not.toBeInTheDocument()
    // amount '-1000.00' -> Debit column, unsigned — never shown with a "-" sign (accounting convention,
    // same as VoucherDetail.tsx and GroupLedgerVouchers.tsx).
    expect(screen.queryByText('-1,000.00')).not.toBeInTheDocument()
    const table = screen.getByRole('table')
    const row = within(table).getByText('2020-12-15').closest('tr')!
    const [debitCell, creditCell] = within(row).getAllByRole('cell').slice(3, 5)
    expect(debitCell).toHaveTextContent('1,000.00')
    expect(creditCell).toHaveTextContent('')
  })

  it('a ledger spanning several months shows the Tally-style monthly list first, each row Debit/Credit totaled', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      months: [
        { month: '2020-04-01', voucherCount: 2, debitTotal: '500.00', creditTotal: '0.00', closingBalance: null },
        { month: '2020-05-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null },
      ],
    }))
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Apr-20')).toBeInTheDocument())
    expect(screen.getByText('May-20')).toBeInTheDocument()
    expect(api.getLedgerVouchers).not.toHaveBeenCalled()
    // Grand total row sums both months, exact BigInt arithmetic — not a guess.
    const table = screen.getByRole('table')
    const totalRow = within(table).getByText('Total').closest('tr')!
    const cells = within(totalRow).getAllByRole('cell')
    expect(cells[1]).toHaveTextContent('3')
    expect(cells[2]).toHaveTextContent('500.00')
    expect(cells[3]).toHaveTextContent('1,000.00')
  })

  it('shows a Closing Balance column, Tally-style Dr/Cr, only when the backend computed one', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      closingBalanceVerified: true,
      months: [
        { month: '2020-04-01', voucherCount: 6, debitTotal: '75850.00', creditTotal: '28360.00', closingBalance: '7552510.00' },
        { month: '2020-05-01', voucherCount: 9, debitTotal: '18656.00', creditTotal: '415580.00', closingBalance: '-1200.00' },
      ],
    }))
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Closing Balance')).toBeInTheDocument())
    expect(screen.getByText('75,52,510.00 Cr')).toBeInTheDocument()
    // A negative running balance renders unsigned with a trailing "Dr", same convention as elsewhere.
    expect(screen.getByText('1,200.00 Dr')).toBeInTheDocument()
  })

  it('omits the Closing Balance column entirely when the ledger has no recorded opening balance', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      months: [
        { month: '2020-04-01', voucherCount: 6, debitTotal: '75850.00', creditTotal: '28360.00', closingBalance: null },
        { month: '2020-05-01', voucherCount: 9, debitTotal: '18656.00', creditTotal: '415580.00', closingBalance: null },
      ],
    }))
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Apr-20')).toBeInTheDocument())
    expect(screen.queryByText('Closing Balance')).not.toBeInTheDocument()
  })

  it('shows a visible warning only on a real, detected closing-balance discrepancy — never on an unverifiable one', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      closingBalanceVerified: false,
      months: [
        { month: '2020-04-01', voucherCount: 6, debitTotal: '75850.00', creditTotal: '28360.00', closingBalance: '7552510.00' },
        { month: '2020-05-01', voucherCount: 9, debitTotal: '18656.00', creditTotal: '415580.00', closingBalance: '7949434.00' },
      ],
    }))
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Closing Balance')).toBeInTheDocument())
    expect(screen.getByRole('tooltip')).toHaveTextContent(/doesn't match/i)
  })

  it('shows Opening/Current Total/Closing Balance for the single auto-selected month, seeded from the ledger\'s own opening balance', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      openingBalance: '3000.00',
      months: [{ month: '2020-12-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: '4000.00' }],
    }))
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Opening Balance')).toBeInTheDocument())
    expect(screen.getByText('3,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('Current Total')).toBeInTheDocument()
    expect(screen.getByText('1,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('Closing Balance')).toBeInTheDocument()
    expect(screen.getByText('4,000.00 Cr')).toBeInTheDocument()
  })

  it('a later month\'s Opening Balance is the previous shown month\'s own Closing Balance, not the ledger\'s original opening balance', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      openingBalance: '3000.00',
      months: [
        { month: '2020-04-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: '4000.00' },
        { month: '2020-05-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '2000.00', closingBalance: '6000.00' },
      ],
    }))
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await screen.findByText('Apr-20')
    await user.click(screen.getByText('May-20'))

    await waitFor(() => expect(screen.getByText('Opening Balance')).toBeInTheDocument())
    expect(screen.getByText('4,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('6,000.00 Cr')).toBeInTheDocument()
  })

  it('Current Total is always shown even when Opening/Closing Balance are unavailable, never withheld together', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      months: [{ month: '2020-12-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null }],
    }))
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Current Total')).toBeInTheDocument())
    expect(screen.getByText('1,000.00 Cr')).toBeInTheDocument()
    const openingRow = screen.getByText('Opening Balance').closest('div')!
    const closingRow = screen.getByText('Closing Balance').closest('div')!
    expect(openingRow).toHaveTextContent('—')
    expect(closingRow).toHaveTextContent('—')
  })

  it('clicking a month opens that month\'s vouchers, and "Back to months" returns to the list', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      months: [
        { month: '2020-04-01', voucherCount: 1, debitTotal: '500.00', creditTotal: '0.00', closingBalance: null },
        { month: '2020-05-01', voucherCount: 1, debitTotal: '0.00', creditTotal: '1000.00', closingBalance: null },
      ],
    }))
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('Apr-20')).toBeInTheDocument())
    await user.click(screen.getByText('Apr-20'))

    await waitFor(() => expect(api.getLedgerVouchers).toHaveBeenCalledWith(10, { limit: 20, offset: 0, month: '2020-04-01' }))
    expect(screen.getByText(/back to months/i)).toBeInTheDocument()
    expect(screen.getByText(/currently viewing apr-20/i)).toBeInTheDocument()

    await user.click(screen.getByText(/back to months/i))
    await waitFor(() => expect(screen.getByText('May-20')).toBeInTheDocument())
  })

  it('shows an honest empty state for a ledger with zero matched vouchers (e.g. an ambiguous "Rent" ledger), never a generic error', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(
      monthsResult({ chartLedgerId: 716, chartLedgerName: 'Rent', months: [] }),
    )
    renderAt('/chart-of-accounts/ledgers/716')

    await waitFor(() =>
      expect(screen.getByText(/no vouchers are definitively matched to this ledger/i)).toBeInTheDocument(),
    )
    expect(screen.getByText(/never guessed into a ledger/i)).toBeInTheDocument()
    expect(screen.queryByText(/could not load vouchers/i)).not.toBeInTheDocument()
    expect(api.getLedgerVouchers).not.toHaveBeenCalled()
  })

  it('shows a "carried forward" explanation instead of the generic empty state when opening equals closing with zero vouchers', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult({
      chartLedgerName: 'Sales Return',
      carriedForwardBalance: '-3500.00',
      months: [],
    }))
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText(/carried forward/i)).toBeInTheDocument())
    expect(screen.getByText(/carried forward/i)).toHaveTextContent('3,500.00 Dr')
    expect(screen.queryByText(/no vouchers are definitively matched/i)).not.toBeInTheDocument()
  })

  it('surfaces a real 404 (nonexistent ledger id) as an error, not a silent empty state', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockRejectedValue(new api.ApiError('No chart ledger found with id 999999.', 404))
    renderAt('/chart-of-accounts/ledgers/999999')

    await waitFor(() => expect(screen.getByText('No chart ledger found with id 999999.')).toBeInTheDocument())
  })

  it('links a voucher row to the existing Voucher Detail route using the real voucherExtractionId/voucherId pair', async () => {
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult())
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result())
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('2020-12-15')).toBeInTheDocument())
    const link = screen.getByRole('link', { name: '2020-12-15' })
    expect(link).toHaveAttribute('href', '/vouchers/27/55')
  })

  it('paginates using real limit/offset, advancing only on explicit Next click', async () => {
    const user = userEvent.setup()
    vi.mocked(api.getLedgerVoucherMonths).mockResolvedValue(monthsResult())
    vi.mocked(api.getLedgerVouchers).mockResolvedValue(result({ total: 45 }))
    renderAt('/chart-of-accounts/ledgers/10')

    await waitFor(() => expect(screen.getByText('1–20 of 45')).toBeInTheDocument())
    expect(api.getLedgerVouchers).toHaveBeenCalledWith(10, { limit: 20, offset: 0, month: '2020-12-01' })

    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(api.getLedgerVouchers).toHaveBeenCalledWith(10, { limit: 20, offset: 20, month: '2020-12-01' }))
  })
})
