import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { History } from './History'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getValidationRuns: vi.fn(),
    getValidationRunDetail: vi.fn(),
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
  return render(<History />, { wrapper })
}

const RUN: api.ValidationRunSummary = {
  id: 900,
  snapshotId: 57,
  companyName: COMPANY,
  reportType: 'PROFIT_AND_LOSS',
  fromDate: '2021-01-01',
  toDate: '2021-01-31',
  periodLabel: '2021-01-01 to 2021-01-31',
  runAt: '2026-10-28 10:00:00',
  status: 'PASS',
  errorMessage: null,
  matchedCount: 5,
  nullMatchCount: 2,
  mismatchCount: 0,
  onlyInDbCount: 0,
  onlyInTallyCount: 0,
  detailMatchedCount: 7,
  detailMismatchCount: 0,
  detailOnlyInDbCount: 0,
  detailOnlyInTallyCount: 0,
}

const ERROR_RUN: api.ValidationRunSummary = {
  ...RUN,
  id: 901,
  status: 'ERROR',
  errorMessage: 'TallyPrime connection refused.',
}

function runDetail(overrides: Partial<api.ValidationRunDetail> = {}): api.ValidationRunDetail {
  return {
    id: 900,
    snapshotId: 57,
    companyName: COMPANY,
    reportType: 'PROFIT_AND_LOSS',
    fromDate: '2021-01-01',
    toDate: '2021-01-31',
    periodLabel: '2021-01-01 to 2021-01-31',
    runAt: '2026-10-28 10:00:00',
    status: 'PASS',
    errorMessage: null,
    matchedCount: 5,
    nullMatchCount: 2,
    mismatchCount: 0,
    onlyInDbCount: 0,
    onlyInTallyCount: 0,
    detailMatchedCount: 7,
    detailMismatchCount: 0,
    detailOnlyInDbCount: 0,
    detailOnlyInTallyCount: 0,
    details: [
      { lineOrder: 1, lineLabel: 'Sales Accounts', isGroupTotal: true, result: 'MATCH', storedAmount: '1000.00', liveAmount: '1000.00' },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getValidationRuns).mockReset()
  vi.mocked(api.getValidationRunDetail).mockReset()
  vi.mocked(api.getValidationRuns).mockResolvedValue({ runs: [RUN], total: 1 })
  sessionStorage.clear()
})

describe('History', () => {
  it('prompts to select a company when none is selected', () => {
    renderPage()
    expect(screen.getByText(/Select a company on Tally Connection first/)).toBeInTheDocument()
  })

  it('lists real validation runs from the API, scoped to the selected company', async () => {
    selectCompany()
    renderPage()

    expect(await screen.findByText('#900')).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getByText('Venkateshwara Traders')).toBeInTheDocument()
    expect(within(table).getByText('2021-01-01 to 2021-01-31')).toBeInTheDocument()
    expect(within(table).getByText('PASS')).toBeInTheDocument()
    expect(within(table).getByText('#57')).toBeInTheDocument() // link to the snapshot
    await waitFor(() => expect(api.getValidationRuns).toHaveBeenCalledWith(
      expect.objectContaining({ companyName: COMPANY }),
    ))
  })

  it('shows the stored error message on an ERROR row', async () => {
    selectCompany()
    vi.mocked(api.getValidationRuns).mockResolvedValue({ runs: [ERROR_RUN], total: 1 })
    renderPage()

    expect(await screen.findByText('TallyPrime connection refused.')).toBeInTheDocument()
  })

  it('shows an honest empty state when no runs match', async () => {
    selectCompany()
    vi.mocked(api.getValidationRuns).mockResolvedValue({ runs: [], total: 0 })
    renderPage()

    expect(await screen.findByText(/No validation runs match these filters/)).toBeInTheDocument()
  })

  it('shows an error state when the API call fails', async () => {
    selectCompany()
    vi.mocked(api.getValidationRuns).mockRejectedValue(new api.ApiError('Could not list validation runs.', 500))
    renderPage()

    expect(await screen.findByText('Could not list validation runs.')).toBeInTheDocument()
  })

  it('re-queries with the selected status filter', async () => {
    selectCompany()
    vi.mocked(api.getValidationRuns).mockResolvedValue({ runs: [RUN], total: 1 })
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('#900')

    await user.selectOptions(screen.getByLabelText('Status'), 'FAIL')

    await waitFor(() => expect(api.getValidationRuns).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'FAIL', offset: 0 }),
    ))
  })

  it('paginates with Next/Previous, passing the correct offset', async () => {
    selectCompany()
    vi.mocked(api.getValidationRuns).mockResolvedValue({ runs: [RUN], total: 50 })
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('#900')

    const next = screen.getByRole('button', { name: 'Next' })
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await user.click(next)

    await waitFor(() => expect(api.getValidationRuns).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 20 }),
    ))
  })

  it('expanding a row loads and shows its stored detail, without re-running validation', async () => {
    selectCompany()
    vi.mocked(api.getValidationRunDetail).mockResolvedValue(runDetail())
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('#900')

    await user.click(screen.getByRole('button', { name: 'Expand details' }))

    expect(await screen.findByText('Sales Accounts')).toBeInTheDocument()
    expect(screen.getByText(/read back as-is, not/)).toBeInTheDocument()
    expect(api.getValidationRunDetail).toHaveBeenCalledWith(900)
    expect(api.getValidationRunDetail).toHaveBeenCalledTimes(1)
    // This component only reads history; it never triggers a live validation.
  })

  it('collapses an expanded row on a second click', async () => {
    selectCompany()
    vi.mocked(api.getValidationRunDetail).mockResolvedValue(runDetail())
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('#900')

    await user.click(screen.getByRole('button', { name: 'Expand details' }))
    expect(await screen.findByText('Sales Accounts')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Collapse details' }))
    expect(screen.queryByText('Sales Accounts')).not.toBeInTheDocument()
  })
})
