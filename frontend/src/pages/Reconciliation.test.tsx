import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { Reconciliation } from './Reconciliation'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getSnapshots: vi.fn(),
    postReconcile: vi.fn(),
    getLedgerVouchers: vi.fn(),
  }
})

const COMPANY = 'Venkateshwara Traders'
const STORAGE_KEY = 'tally-recon.selected-company'

function selectCompany(name = COMPANY) {
  sessionStorage.setItem(STORAGE_KEY, name)
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <SelectedCompanyProvider>
          <MemoryRouter>{children}</MemoryRouter>
        </SelectedCompanyProvider>
      </QueryClientProvider>
    )
  }
  return render(<Reconciliation />, { wrapper })
}

const SNAPSHOT: api.SnapshotSummary = {
  id: 57,
  companyName: COMPANY,
  reportType: 'PROFIT_AND_LOSS',
  fromDate: '2021-01-01',
  toDate: '2021-01-31',
  periodLabel: '2021-01-01 to 2021-01-31',
  fetchedAt: '2026-10-28 10:00:00',
  status: 'OK',
}

function corroboratedResult(overrides: Partial<api.PnlReconcileResponse> = {}): api.PnlReconcileResponse {
  return {
    requestedSnapshotId: 57,
    reportType: 'PROFIT_AND_LOSS',
    status: 'CORROBORATED',
    matched: 1,
    matchedEmpty: 0,
    mismatched: 0,
    ledgers: [
      { ledger: 'Rent', parents: ['Direct Expenses'], tallyAmount: '50000.00', openingBalance: '0.00', voucherSum: '50000.00', entryCount: 1, result: 'MATCH' },
    ],
    parentDifferences: [],
    note: '1 ledger(s) with non-zero amounts equal the sum of the posting vouchers dated inside the requested range.',
    snapshotId: 57,
    voucherExtractionId: 12,
    fromDate: '2021-01-01',
    toDate: '2021-01-31',
    vouchersUsed: 1,
    voucherPeriodCheck: 'ALL_WITHIN_REQUESTED',
    nonPostingInRange: [],
    unknownTypeInRange: 0,
    unbalancedInRange: 0,
    openingBalanceChartExtractionId: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getSnapshots).mockReset()
  vi.mocked(api.postReconcile).mockReset()
  vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 1 })
  sessionStorage.clear()
})

describe('Reconciliation', () => {
  it('prompts to select a company when none is selected', () => {
    renderPage()
    expect(screen.getByText(/Select a company on Tally Connection first/)).toBeInTheDocument()
  })

  it('lists eligible (OK, P&L) snapshots for the selected company', async () => {
    selectCompany()
    renderPage()

    expect(await screen.findByText(/#57/)).toBeInTheDocument()
    await waitFor(() => expect(api.getSnapshots).toHaveBeenCalledWith(
      expect.objectContaining({ companyName: COMPANY, reportType: 'PROFIT_AND_LOSS', status: 'OK' }),
    ))
  })

  it('shows an empty state when there are no eligible snapshots', async () => {
    selectCompany()
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [], total: 0 })
    renderPage()

    expect(await screen.findByText(/No OK Profit & Loss snapshots found/)).toBeInTheDocument()
  })

  it('runs reconciliation and shows a CORROBORATED result with the ledger table', async () => {
    selectCompany()
    vi.mocked(api.postReconcile).mockResolvedValue(corroboratedResult())
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    await waitFor(() => expect(api.postReconcile).toHaveBeenCalledWith({ snapshotId: 57 }, expect.anything()))
    // Displayed as "Matched" — CORROBORATED is the underlying status value, not user-facing copy.
    expect(await screen.findByText('Matched')).toBeInTheDocument()
    expect(screen.getByText('Rent')).toBeInTheDocument()
    expect(screen.getAllByText('50,000.00 Cr').length).toBeGreaterThan(0)
    expect(screen.getByText('match')).toBeInTheDocument()
  })

  it('shows DISCREPANCY with a mismatched ledger visible', async () => {
    selectCompany()
    vi.mocked(api.postReconcile).mockResolvedValue(corroboratedResult({
      status: 'DISCREPANCY',
      matched: 0,
      mismatched: 1,
      ledgers: [
        { ledger: 'Rent', parents: ['Direct Expenses'], tallyAmount: '50000.00', openingBalance: '0.00', voucherSum: '40000.00', entryCount: 1, result: 'MISMATCH' },
      ],
      note: '1 ledger(s) differ from the voucher totals.',
    }))
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    // Displayed in Title Case, same convention as the other status labels on this page.
    expect(await screen.findByText('Discrepancy')).toBeInTheDocument()
    expect(screen.getByText('50,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('40,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('mismatch')).toBeInTheDocument()
  })

  it('shows an opening balance folded into the ledger comparison', async () => {
    selectCompany()
    vi.mocked(api.postReconcile).mockResolvedValue(corroboratedResult({
      ledgers: [
        { ledger: 'Sales Export', parents: ['Sales Accounts'], tallyAmount: '3035976.00', openingBalance: '3000000.00', voucherSum: '35976.00', entryCount: 3, result: 'MATCH' },
      ],
      openingBalanceChartExtractionId: 886,
    }))
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    // Indian grouping with a Dr/Cr suffix, same convention as the rest of the app — never a raw signed number.
    expect(await screen.findByText('30,00,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('35,976.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('30,35,976.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('match')).toBeInTheDocument()
  })

  it('shows parent differences reported but marked not corrected', async () => {
    selectCompany()
    vi.mocked(api.postReconcile).mockResolvedValue(corroboratedResult({
      parentDifferences: [{ parent: 'Sales Accounts', parentAmount: '602700.00', childSum: '602000.00', difference: '-700.00' }],
    }))
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    expect(await screen.findByText(/Sales Accounts/)).toBeInTheDocument()
    expect(screen.getByText(/reported, not corrected/)).toBeInTheDocument()
  })

  it('shows an honest error message when the reconciliation request fails', async () => {
    selectCompany()
    vi.mocked(api.postReconcile).mockRejectedValue(
      new api.ApiError('No OK voucher extraction covering 2021-01-01 to 2021-01-31. Run: npm run extract-vouchers', 409),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    expect(await screen.findByText('Reconciliation request failed')).toBeInTheDocument()
    expect(screen.getByText(/No OK voucher extraction covering/)).toBeInTheDocument()
  })

  it('warns when the reconciled snapshot differs from the one selected', async () => {
    selectCompany()
    vi.mocked(api.postReconcile).mockResolvedValue(corroboratedResult({ snapshotId: 58 }))
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    expect(await screen.findByText(/you selected snapshot #57/i)).toBeInTheDocument()
  })

  it('disables Run reconciliation while a request is in flight, preventing a duplicate submission', async () => {
    selectCompany()
    let resolveReconcile: ((v: api.ReconcileResponse) => void) | undefined
    vi.mocked(api.postReconcile).mockImplementation(
      () => new Promise((resolve) => { resolveReconcile = resolve }),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    const button = screen.getByRole('button', { name: 'Run reconciliation' })
    await user.click(button)
    await user.click(screen.getByRole('button', { name: /Reconciling/ }))

    expect(screen.getByRole('button', { name: /Reconciling/ })).toBeDisabled()
    expect(api.postReconcile).toHaveBeenCalledTimes(1)
    resolveReconcile?.(corroboratedResult())
  })
})

// ── Balance Sheet reconciliation ──────────────────────────────────────────────

const BS_SNAPSHOT: api.SnapshotSummary = {
  id: 44, companyName: COMPANY, reportType: 'BALANCE_SHEET',
  fromDate: '2020-12-01', toDate: '2020-12-31', periodLabel: 'as of 2020-12-31',
  fetchedAt: '2026-11-02 10:00:00', status: 'OK',
}

function bsResult(overrides: Partial<api.BsReconcileResponse> = {}): api.BsReconcileResponse {
  return {
    requestedSnapshotId: 44,
    reportType: 'BALANCE_SHEET',
    status: 'CORROBORATED',
    matched: 1, discrepancies: 0, reserved: 1, ambiguous: 0,
    ledgers: [
      { chartLedgerId: 2, ledger: 'Bank of Baroda-Savings A/c', parentGroup: 'Bank Accounts', opening: '-1729703.89', voucherSum: '-370695.60', entryCount: 8, expectedClosing: '-2100399.49', tallyClosing: '-2100399.49', result: 'MATCH', note: null },
      { chartLedgerId: 30, ledger: 'Profit & Loss A/c', parentGroup: null, opening: '-4944782.62', voucherSum: '0.00', entryCount: 0, expectedClosing: '-4944782.62', tallyClosing: '-4947511.86', result: 'RESERVED', note: "Movement is the period's net result, derived from the income and expense ledgers." },
    ],
    note: '1 ledger(s) equal their opening balance plus the posting vouchers.',
    snapshotId: 44, fromDate: '2020-12-01', toDate: '2020-12-31',
    chartExtractionId: 63, chartBalanceFromDate: '2020-12-01', chartBalanceToDate: '2020-12-31', chartStatus: 'OK',
    voucherExtractionId: 1, voucherPeriodCheck: 'ALL_WITHIN_REQUESTED', vouchersUsed: 42,
    ...overrides,
  }
}

describe('Reconciliation — Balance Sheet', () => {
  it('toggling to Balance Sheet lists BS snapshots and runs a BS reconciliation', async () => {
    selectCompany()
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [BS_SNAPSHOT], total: 1 })
    vi.mocked(api.postReconcile).mockResolvedValue(bsResult())
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))
    await waitFor(() => expect(api.getSnapshots).toHaveBeenCalledWith(
      expect.objectContaining({ reportType: 'BALANCE_SHEET', status: 'OK' }),
    ))

    await user.click(await screen.findByText(/#44/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    // Displayed as "Matched" — CORROBORATED is the underlying status value, not user-facing copy.
    expect(await screen.findByText('Matched')).toBeInTheDocument()
    // Real stored sources are shown for transparency.
    expect(screen.getByText('#63')).toBeInTheDocument()
    // The per-ledger identity (opening + vouchers = closing) is visible.
    expect(screen.getByText('Bank of Baroda-Savings A/c')).toBeInTheDocument()
    // Negative = Debit, unsigned with a trailing "Dr" — never a raw leading minus sign.
    expect(screen.getAllByText('21,00,399.49 Dr').length).toBeGreaterThan(0)
    // The Profit & Loss A/c ledger is shown RESERVED, not a discrepancy.
    expect(screen.getByText('Profit & Loss A/c')).toBeInTheDocument()
    expect(screen.getByText('Reserved')).toBeInTheDocument()
    // Opening and voucher sum are negative (debit) too — never shown with a raw leading minus sign.
    expect(screen.getByText('17,29,703.89 Dr')).toBeInTheDocument()
    expect(screen.getByText('3,70,695.60 Dr')).toBeInTheDocument()
    expect(screen.queryByText(/^-/)).not.toBeInTheDocument()
  })

  it('shows an actionable INSUFFICIENT state when no matching chart extraction exists', async () => {
    selectCompany()
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [BS_SNAPSHOT], total: 1 })
    vi.mocked(api.postReconcile).mockResolvedValue(bsResult({
      status: 'INSUFFICIENT', matched: 0, reserved: 0, ledgers: [],
      chartExtractionId: null, chartBalanceFromDate: null, chartBalanceToDate: null, chartStatus: null,
      voucherExtractionId: null, vouchersUsed: 0,
      note: 'No Chart of Accounts extraction for exactly 2020-12-01 to 2020-12-31 for "Venkateshwara Traders". Run a Chart of Accounts extraction for this exact period to enable Balance Sheet reconciliation.',
    }))
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))
    await user.click(await screen.findByText(/#44/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    expect(await screen.findByText('Cannot reconcile this snapshot yet')).toBeInTheDocument()
    expect(screen.getByText(/No Chart of Accounts extraction for exactly/)).toBeInTheDocument()
  })

  it('expands a ledger row to show the vouchers behind its sum', async () => {
    selectCompany()
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [BS_SNAPSHOT], total: 1 })
    vi.mocked(api.postReconcile).mockResolvedValue(bsResult())
    vi.mocked(api.getLedgerVouchers).mockResolvedValue({
      chartLedgerId: 2, chartLedgerGuid: 'g', chartLedgerName: 'Bank of Baroda-Savings A/c',
      chartExtractionId: 63, companyId: 1, companyName: COMPANY, total: 1,
      vouchers: [{
        voucherId: 1529, voucherExtractionId: 1, voucherDate: '2020-12-22', voucherType: 'Receipt',
        voucherNumber: '120', narration: null, isCancelled: false, isOptional: false,
        affectsAccounts: true, entriesBalance: true,
        entry: { entryId: 999, entryOrder: 1, ledgerName: 'Bank of Baroda-Savings A/c', rawLedgerName: 'Bank of Baroda-Savings A/c', amount: '-15850.00', rawAmount: '-15850.00', isDeemedPositive: false, matchNote: '' },
      }],
    })
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))
    await user.click(await screen.findByText(/#44/))
    await user.click(screen.getByRole('button', { name: 'Run reconciliation' }))

    await user.click(await screen.findByRole('button', { name: /Bank of Baroda-Savings A\/c/ }))
    await waitFor(() => expect(api.getLedgerVouchers).toHaveBeenCalledWith(2, expect.anything()))
    expect(await screen.findByText('22-Dec-20')).toBeInTheDocument()
    expect(screen.getByText('Receipt')).toBeInTheDocument()
  })
})
