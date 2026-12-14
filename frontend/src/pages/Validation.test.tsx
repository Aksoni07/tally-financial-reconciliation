import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { Validation } from './Validation'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getSnapshots: vi.fn(),
    postValidate: vi.fn(),
    getHealth: vi.fn(),
    postVoucherDiff: vi.fn(),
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
  return render(<Validation />, { wrapper })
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

function passResult(overrides: Partial<api.ValidationResponse> = {}): api.ValidationResponse {
  return {
    requestedSnapshotId: 57,
    validationRunId: 900,
    snapshotId: 57,
    validatedAt: '2026-10-28 10:05:00',
    status: 'PASS',
    matched: 1,
    nullMatches: 0,
    activityMatches: 1,
    mismatches: 0,
    onlyInDb: 0,
    onlyInTally: 0,
    details: [
      { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00' },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getSnapshots).mockReset()
  vi.mocked(api.postValidate).mockReset()
  vi.mocked(api.getHealth).mockReset()
  vi.mocked(api.postVoucherDiff).mockReset()
  vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 1 })
  vi.mocked(api.getHealth).mockResolvedValue({ status: 'ok', database: 'connected', features: { voucherDiff: true } })
  sessionStorage.clear()
})

describe('Validation', () => {
  it('prompts to select a company when none is selected', () => {
    renderPage()
    expect(screen.getByText(/Select a company on Tally Connection first/)).toBeInTheDocument()
  })

  it('lists eligible (OK, P&L) snapshots for the selected company and requests them with the right filters', async () => {
    selectCompany()
    renderPage()

    expect(await screen.findByText(/#57/)).toBeInTheDocument()
    await waitFor(() => expect(api.getSnapshots).toHaveBeenCalledWith(
      expect.objectContaining({ companyName: COMPANY, reportType: 'PROFIT_AND_LOSS', status: 'OK' }),
    ))
  })

  it('switches to Balance Sheet snapshots when that toggle is selected', async () => {
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await screen.findByText(/#57/)
    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))

    await waitFor(() => expect(api.getSnapshots).toHaveBeenCalledWith(
      expect.objectContaining({ companyName: COMPANY, reportType: 'BALANCE_SHEET', status: 'OK' }),
    ))
  })

  it('shows an empty state when there are no eligible snapshots', async () => {
    selectCompany()
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [], total: 0 })
    renderPage()

    expect(await screen.findByText(/No OK P&L snapshots found/)).toBeInTheDocument()
  })

  it('shows an error state when the snapshot list fails to load', async () => {
    selectCompany()
    vi.mocked(api.getSnapshots).mockRejectedValue(new api.ApiError('Could not list snapshots.', 500));
    renderPage()

    expect(await screen.findByText('Could not list snapshots.')).toBeInTheDocument()
  })

  it('selecting a snapshot shows its summary and a Run validation button', async () => {
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))

    const summary = screen.getByText('Snapshot ID').closest('div') as HTMLElement
    expect(within(summary).getByText('Venkateshwara Traders')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run validation' })).toBeInTheDocument()
  })

  it('runs validation and shows a PASS result with the comparison table', async () => {
    selectCompany()
    vi.mocked(api.postValidate).mockResolvedValue(passResult())
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    await waitFor(() => expect(api.postValidate).toHaveBeenCalledWith({ snapshotId: 57 }, expect.anything()))
    expect(await screen.findByText('PASS')).toBeInTheDocument()
    expect(screen.getByText('Sales Accounts')).toBeInTheDocument()
    // Accounting terms — unsigned with a Dr/Cr suffix, same convention as the rest of the app.
    expect(screen.getAllByText('1,000.00 Cr').length).toBeGreaterThan(0) // stored == live, both formatted
    expect(screen.getByText('match')).toBeInTheDocument() // result badge, lowercased
    // No detail validation ran at all for this snapshot — never claim a line is "missing" detail
    // Tally was never asked to provide in the first place.
    expect(screen.queryByText(/No ledger-level detail returned by Tally/)).not.toBeInTheDocument()
  })

  it('lists summary lines first and reveals a summary line\'s own detail lines only after it is clicked', async () => {
    vi.mocked(api.postValidate).mockResolvedValue(passResult({
      details: [
        { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00' },
        { lineOrder: 2, lineLabel: 'Direct Expenses', isGroupTotal: false, result: 'MATCH', storedAmount: '-500.00', liveAmount: '-500.00' },
      ],
      detail: {
        matched: 2, nullMatches: 0, mismatches: 0, onlyInDb: 0, onlyInTally: 0,
        lines: [
          { lineOrder: 1, lineLabel: 'Sales Accounts › GST Sales', isGroupTotal: false, result: 'MATCH', storedAmount: '400.00', liveAmount: '400.00', level: 'DETAIL' },
          { lineOrder: 2, lineLabel: 'Sales Accounts › Sales', isGroupTotal: false, result: 'MATCH', storedAmount: '600.00', liveAmount: '600.00', level: 'DETAIL' },
        ],
      },
    }))
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    expect(await screen.findByText('Sales Accounts')).toBeInTheDocument()
    expect(screen.getByText('Direct Expenses')).toBeInTheDocument()
    // Detail lines are not shown until their summary line is expanded.
    expect(screen.queryByText('GST Sales')).not.toBeInTheDocument()
    expect(screen.queryByText('Sales')).not.toBeInTheDocument()
    expect(screen.getByText('2 detail lines')).toBeInTheDocument()
    await user.click(screen.getByText('Sales Accounts'))
    expect(await screen.findByText('GST Sales')).toBeInTheDocument()
    expect(screen.getByText('Sales')).toBeInTheDocument()
    expect(screen.getAllByText('400.00 Cr').length).toBeGreaterThan(0)
    expect(screen.getAllByText('600.00 Cr').length).toBeGreaterThan(0)

    await user.click(screen.getByText('Sales Accounts'))
    expect(screen.queryByText('GST Sales')).not.toBeInTheDocument()
  })

  it('a mismatched ledger row is itself clickable (no separate button) and fetches the voucher diff on expand', async () => {
    vi.mocked(api.postValidate).mockResolvedValue(passResult({
      details: [
        { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00' },
      ],
      detail: {
        matched: 0, nullMatches: 0, mismatches: 1, onlyInDb: 0, onlyInTally: 0,
        lines: [
          { lineOrder: 1, lineLabel: 'Sales Accounts › Rent', isGroupTotal: false, result: 'MISMATCH', storedAmount: '400.00', liveAmount: '450.00', level: 'DETAIL' },
        ],
      },
    }))
    vi.mocked(api.postVoucherDiff).mockResolvedValue({
      snapshotId: 57, reportType: 'PROFIT_AND_LOSS', voucherExtractionId: 12, ledgerName: 'Rent',
      fromDate: '2021-01-01', toDate: '2021-01-31',
      added: [{ guid: 'g-1', voucherDate: '2021-01-15', voucherType: 'Payment', voucherNumber: '14', amount: '50.00' }],
      removed: [], changed: [], unchangedCount: 0, liveVoucherSum: '450.00', openingBalanceUsed: '0.00',
      consistency: 'MATCH',
    })
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    await user.click(await screen.findByText('Sales Accounts'))
    expect(await screen.findByText('Rent')).toBeInTheDocument()
    expect(api.postVoucherDiff).not.toHaveBeenCalled()

    // Clicking the row itself (not a button) triggers the fetch and shows the result.
    await user.click(screen.getByText('Rent'))
    await waitFor(() => expect(api.postVoucherDiff).toHaveBeenCalledWith(
      { snapshotId: 57, ledgerName: 'Rent', tallyLiveAmount: '450.00' },
    ))
    expect(await screen.findByText('1 added')).toBeInTheDocument()

    // Clicking again collapses it; re-expanding fetches fresh rather than showing a stale result.
    await user.click(screen.getByText('Rent'))
    expect(screen.queryByText('1 added')).not.toBeInTheDocument()
    await user.click(screen.getByText('Rent'))
    await waitFor(() => expect(api.postVoucherDiff).toHaveBeenCalledTimes(2))
  })

  it('moves lines with no detail of their own to the bottom, keeping each group\'s own relative order', async () => {
    vi.mocked(api.postValidate).mockResolvedValue(passResult({
      details: [
        { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00' },
        { lineOrder: 2, lineLabel: 'Cost of Sales', isGroupTotal: true, result: 'MATCH', storedAmount: '-500.00', liveAmount: '-500.00' },
        { lineOrder: 3, lineLabel: 'Opening Stock', isGroupTotal: false, result: 'MATCH', storedAmount: '-200.00', liveAmount: '-200.00' },
        { lineOrder: 4, lineLabel: 'Direct Expenses', isGroupTotal: false, result: 'MATCH', storedAmount: '-300.00', liveAmount: '-300.00' },
      ],
      detail: {
        matched: 2, nullMatches: 0, mismatches: 0, onlyInDb: 0, onlyInTally: 0,
        lines: [
          { lineOrder: 1, lineLabel: 'Sales Accounts › GST Sales', isGroupTotal: false, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00', level: 'DETAIL' },
          { lineOrder: 2, lineLabel: 'Direct Expenses › Insurance', isGroupTotal: false, result: 'MATCH', storedAmount: '-300.00', liveAmount: '-300.00', level: 'DETAIL' },
        ],
      },
    }))
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    await screen.findByText('Sales Accounts')
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    // Row 0 is the header. Sales Accounts and Direct Expenses each have their own detail lines (so they
    // stay up top, in their original order); Cost of Sales and Opening Stock have none, so they move to
    // the bottom (also keeping their own original order relative to each other).
    const labels = rows.slice(1).map((r) => within(r).getAllByRole('cell')[1].textContent)
    expect(labels).toEqual([
      'Sales Accounts1 detail line',
      'Direct Expenses1 detail line',
      'Cost of Sales',
      'Opening Stock',
    ])
  })

  it('shows FAIL with the mismatched amounts visible', async () => {
    vi.mocked(api.postValidate).mockResolvedValue(passResult({
      status: 'FAIL',
      matched: 0,
      activityMatches: 0,
      mismatches: 1,
      details: [
        { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MISMATCH', storedAmount: '1000.00', liveAmount: '2000.00' },
      ],
    }))
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    expect(await screen.findByText('FAIL')).toBeInTheDocument()
    expect(screen.getByText('1,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('2,000.00 Cr')).toBeInTheDocument()
    expect(screen.getByText('mismatch')).toBeInTheDocument()
  })

  it('shows a negative (debit) amount unsigned with a trailing "Dr" — never a raw leading minus sign', async () => {
    vi.mocked(api.postValidate).mockResolvedValue(passResult({
      details: [
        { lineOrder: 1, lineLabel: 'Direct Expenses', isGroupTotal: true, result: 'MATCH', storedAmount: '-681732.00', liveAmount: '-681732.00' },
      ],
    }))
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    expect(await screen.findByText('PASS')).toBeInTheDocument()
    expect(screen.getAllByText('6,81,732.00 Dr').length).toBeGreaterThan(0)
    expect(screen.queryByText(/^-/)).not.toBeInTheDocument()
  })

  it('shows an honest error message when the validation request itself fails', async () => {
    vi.mocked(api.postValidate).mockRejectedValue(
      new api.ApiError('Snapshot #57 has status ERROR, not OK — only an OK snapshot can be validated.', 409),
    )
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    expect(await screen.findByText('Validation request failed')).toBeInTheDocument()
    expect(screen.getByText(/not OK/)).toBeInTheDocument()
  })

  it('warns when the validated snapshot differs from the one selected', async () => {
    vi.mocked(api.postValidate).mockResolvedValue(passResult({ snapshotId: 58 }))
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    await user.click(screen.getByRole('button', { name: 'Run validation' }))

    expect(await screen.findByText(/you selected snapshot #57/i)).toBeInTheDocument()
  })

  it('disables Run validation while a request is in flight, preventing a duplicate submission', async () => {
    let resolveValidate: ((v: api.ValidationResponse) => void) | undefined
    vi.mocked(api.postValidate).mockImplementation(
      () => new Promise((resolve) => { resolveValidate = resolve }),
    )
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#57/))
    const button = screen.getByRole('button', { name: 'Run validation' })
    await user.click(button)
    await user.click(screen.getByRole('button', { name: /Validating/ }))

    expect(screen.getByRole('button', { name: /Validating/ })).toBeDisabled()
    expect(api.postValidate).toHaveBeenCalledTimes(1)
    resolveValidate?.(passResult())
  })
})
