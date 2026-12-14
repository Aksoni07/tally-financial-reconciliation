import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { ExtractReports } from './ExtractReports'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    postExtract: vi.fn(),
  }
})

const COMPANY = 'Venkateshwara Traders'
const STORAGE_KEY = 'tally-recon.selected-company'

function selectCompany() {
  sessionStorage.setItem(STORAGE_KEY, COMPANY)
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
  return render(<ExtractReports />, { wrapper })
}

function okResult(overrides: Partial<api.ExtractResponse> = {}): api.ExtractResponse {
  return {
    snapshotId: 42,
    reportType: 'PROFIT_AND_LOSS',
    status: 'OK',
    period: { fromDate: '2020-12-01', toDate: '2020-12-31', label: '2020-12-01 to 2020-12-31' },
    lineCount: 8,
    numericCount: 7,
    blankCount: 1,
    detailCount: 0,
    detailMismatches: [],
    activityEvidence: true,
    drilldown: {
      status: 'READY',
      chartExtractionId: 7,
      chartStatus: 'OK',
      groupCount: 12,
      ledgerCount: 34,
      chartIssueCount: 0,
      voucherExtractionId: 8,
      voucherStatus: 'OK',
      voucherPeriod: { fromDate: '2020-12-01', toDate: '2020-12-31', label: '2020-12-01 to 2020-12-31' },
      voucherCount: 14,
      inRangeVoucherCount: 14,
      entryCount: 30,
      matchedEntryCount: 28,
      ambiguousEntryCount: 1,
      unmatchedEntryCount: 1,
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.postExtract).mockReset()
  sessionStorage.clear()
})

describe('ExtractReports', () => {
  it('blocks submission and shows a message when no company is selected', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Extract' }))

    expect(await screen.findByText(/Select a company/)).toBeInTheDocument()
    expect(api.postExtract).not.toHaveBeenCalled()
  })

  it('submits a This Month P&L extraction for the selected company and shows real results', async () => {
    selectCompany()
    vi.mocked(api.postExtract).mockResolvedValue(okResult())
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Extract' }))

    await waitFor(() => expect(api.postExtract).toHaveBeenCalledWith(
      { companyName: COMPANY, reportType: 'PROFIT_AND_LOSS', period: { preset: 'this-month' } },
      expect.anything(),
    ))

    expect(await screen.findByText('#42')).toBeInTheDocument()
    expect(screen.getByText('Top-level report lines stored')).toBeInTheDocument()
    expect(screen.getByText('Detail lines stored')).toBeInTheDocument()
    expect(screen.getByText('Drill-down ready')).toBeInTheDocument()
    expect(screen.getByText('In-range vouchers')).toBeInTheDocument()
    expect(screen.getByText('14')).toBeInTheDocument() // inRangeVoucherCount tile
    expect(screen.getByText('8')).toBeInTheDocument() // lineCount tile
    expect(screen.queryByText(/period status|UNVERIFIED|SUSPECT|observed to ignore/i)).not.toBeInTheDocument()

    const viewLink = screen.getByRole('link', { name: /View snapshot/ })
    expect(viewLink).toHaveAttribute('href', '/reports/42')

    // Numeric/blank counts are present but tucked under "Technical details".
    expect(screen.getByText('Technical details')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument() // numericCount
  })

  it('rejects a custom P&L range where the start date is after the end date, without calling the API', async () => {
    selectCompany()
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Custom' }))

    const dateInputs = document.querySelectorAll('input[type="date"]')
    fireEvent.change(dateInputs[0], { target: { value: '2021-01-31' } })
    fireEvent.change(dateInputs[1], { target: { value: '2021-01-01' } })

    await user.click(screen.getByRole('button', { name: 'Extract' }))

    expect(await screen.findByText(/Start date must not be after/)).toBeInTheDocument()
    expect(api.postExtract).not.toHaveBeenCalled()
  })

  it('submits a custom Balance Sheet as-of date', async () => {
    selectCompany()
    vi.mocked(api.postExtract).mockResolvedValue(
      okResult({ reportType: 'BALANCE_SHEET', asOfDate: '2020-12-31', detailCount: 3 }),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))
    await user.click(screen.getByRole('button', { name: 'Custom as-of date' }))

    const asOfInput = document.querySelector('input[type="date"]') as HTMLInputElement
    fireEvent.change(asOfInput, { target: { value: '2020-12-31' } })

    await user.click(screen.getByRole('button', { name: 'Extract' }))

    await waitFor(() => expect(api.postExtract).toHaveBeenCalledWith(
      { companyName: COMPANY, reportType: 'BALANCE_SHEET', period: { preset: 'custom', asOfDate: '2020-12-31' } },
      expect.anything(),
    ))

    expect(await screen.findByText('2020-12-31')).toBeInTheDocument()
  })

  it('submits Balance Sheet as of today for the quick preset', async () => {
    selectCompany()
    vi.mocked(api.postExtract).mockResolvedValue(
      okResult({ reportType: 'BALANCE_SHEET', asOfDate: '2026-11-04' }),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))
    await user.click(screen.getByRole('button', { name: 'As of today' }))
    await user.click(screen.getByRole('button', { name: 'Extract' }))

    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    await waitFor(() => expect(api.postExtract).toHaveBeenCalledWith(
      { companyName: COMPANY, reportType: 'BALANCE_SHEET', period: { preset: 'custom', asOfDate: today } },
      expect.anything(),
    ))
  })

  it('submits Balance Sheet as of the previous month-end for that quick preset', async () => {
    selectCompany()
    vi.mocked(api.postExtract).mockResolvedValue(
      okResult({ reportType: 'BALANCE_SHEET', asOfDate: '2026-10-31' }),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Balance Sheet' }))
    await user.click(screen.getByRole('button', { name: 'Last month-end' }))
    await user.click(screen.getByRole('button', { name: 'Extract' }))

    const now = new Date()
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0)
    const asOfDate = `${lastMonthEnd.getFullYear()}-${String(lastMonthEnd.getMonth() + 1).padStart(2, '0')}-${String(lastMonthEnd.getDate()).padStart(2, '0')}`
    await waitFor(() => expect(api.postExtract).toHaveBeenCalledWith(
      { companyName: COMPANY, reportType: 'BALANCE_SHEET', period: { preset: 'custom', asOfDate } },
      expect.anything(),
    ))
  })

  it('shows an honest error message when extraction fails', async () => {
    selectCompany()
    vi.mocked(api.postExtract).mockRejectedValue(
      new api.ApiError("\"Venkateshwara Traders\" is not currently loaded in TallyPrime.", 409),
    )
    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Extract' }))

    expect(await screen.findByText('Extraction failed')).toBeInTheDocument()
    expect(screen.getByText(/not currently loaded/)).toBeInTheDocument()
  })

  it('disables the Extract button immediately and prevents a duplicate submission from rapid clicks', async () => {
    selectCompany()
    let resolveExtract: ((v: api.ExtractResult) => void) | undefined
    vi.mocked(api.postExtract).mockImplementation(
      () => new Promise((resolve) => { resolveExtract = resolve }),
    )
    const user = userEvent.setup()
    renderPage()

    const button = screen.getByRole('button', { name: 'Extract' })
    // Fire two clicks back-to-back, as a user double-clicking would.
    await user.click(button)
    await user.click(screen.getByRole('button', { name: /Extracting/ }))

    expect(await screen.findByRole('button', { name: /Extracting/ })).toBeDisabled()
    expect(api.postExtract).toHaveBeenCalledTimes(1)
    resolveExtract?.(okResult())
  })

  it('warns before re-extracting an existing snapshot, and only proceeds on explicit confirmation', async () => {
    selectCompany()
    const warning: api.DuplicateWarningResponse = {
      duplicateWarning: true,
      existingSnapshotId: 7,
      fetchedAt: '2026-10-20 09:00:00',
      period: { fromDate: '2026-10-01', toDate: '2026-10-31', label: '2026-10-01 to 2026-10-31' },
    }
    vi.mocked(api.postExtract).mockResolvedValueOnce(warning)
    vi.mocked(api.postExtract).mockResolvedValueOnce(okResult({ snapshotId: 8 }))

    const user = userEvent.setup()
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Extract' }))

    expect(await screen.findByText('A snapshot for this already exists')).toBeInTheDocument()
    expect(screen.getByText(/Snapshot #7/)).toBeInTheDocument()
    // Not yet treated as a successful extraction.
    expect(screen.queryByText('Extraction stored')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Extract anyway' }))

    await waitFor(() => expect(api.postExtract).toHaveBeenLastCalledWith(
      expect.objectContaining({ companyName: COMPANY, confirmDuplicate: true }),
      expect.anything(),
    ))
    expect(await screen.findByText('#8')).toBeInTheDocument()
  })
})
