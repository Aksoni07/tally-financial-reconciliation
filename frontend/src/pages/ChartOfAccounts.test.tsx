import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { ChartOfAccounts } from './ChartOfAccounts'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getChartExtractions: vi.fn(),
    getChartExtractionDetail: vi.fn(),
    getChartTree: vi.fn(),
    postChartExtraction: vi.fn(),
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
  return render(<ChartOfAccounts />, { wrapper })
}

const EXTRACTION: api.ChartExtractionSummary = {
  id: 42,
  companyName: COMPANY,
  balanceFromDate: '2020-04-01',
  balanceToDate: '2021-03-31',
  fetchedAt: '2026-11-02 10:00:00',
  status: 'OK',
  groupCount: 2,
  ledgerCount: 1,
  integrityIssueCount: 0,
}

const TREE: api.ChartTree = {
  roots: [
    {
      id: 1, guid: 'g-root', masterId: 1, alterId: 1, name: 'Current Assets', rawName: 'Current Assets',
      isRoot: true, depth: 0, rawParentName: 'Primary',
      children: [],
      ledgers: [
        {
          id: 10, guid: 'l-1', masterId: 10, alterId: 1, name: 'HDFC Bank', rawName: 'HDFC Bank', isRoot: false,
          rawParentName: 'Current Assets', rawOpening: '1000.00', openingBalance: '1000.00',
          rawClosing: '2000.00', closingBalance: '2000.00',
        },
      ],
    },
  ],
  rootLedgers: [],
  unplaced: { groups: [], ledgers: [] },
}

beforeEach(() => {
  sessionStorage.clear()
  vi.mocked(api.getChartExtractions).mockReset()
  vi.mocked(api.getChartExtractionDetail).mockReset()
  vi.mocked(api.getChartTree).mockReset()
  vi.mocked(api.postChartExtraction).mockReset()
})

describe('ChartOfAccounts', () => {
  it('shows an empty state and never fetches when no company is selected', () => {
    renderPage()
    expect(screen.getByText(/select a company on tally connection first/i)).toBeInTheDocument()
    expect(api.getChartExtractions).not.toHaveBeenCalled()
  })

  it('lists chart extractions for the selected company once one is chosen', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    renderPage()
    await waitFor(() => expect(screen.getByText('#42')).toBeInTheDocument())
    expect(api.getChartExtractions).toHaveBeenCalledWith({ companyName: COMPANY, limit: 20 })
  })

  it('shows an honest empty state when no extractions exist, rather than an error', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions).mockResolvedValue({ extractions: [], total: 0 })
    renderPage()
    await waitFor(() => expect(screen.getByText(/no chart-of-accounts extractions found/i)).toBeInTheDocument())
  })

  it('creates a new extraction from the page and refreshes the company list', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions)
      .mockResolvedValueOnce({ extractions: [], total: 0 })
      .mockResolvedValue({ extractions: [{ ...EXTRACTION, id: 43 }], total: 1 })
    vi.mocked(api.getChartExtractionDetail).mockResolvedValue({ ...EXTRACTION, id: 43, errorMessage: null })
    vi.mocked(api.getChartTree).mockResolvedValue(TREE)
    vi.mocked(api.postChartExtraction).mockResolvedValue({
      extractionId: 43,
      status: 'OK',
      groupCount: 2,
      ledgerCount: 1,
      issueCount: 0,
      issuesByType: {},
      voucherMatching: {
        status: 'COMPLETED',
        voucherExtractionId: 44,
        totalEntries: 12,
        matched: 10,
        ambiguous: 1,
        unmatched: 1,
        periodCheck: 'ALL_WITHIN_REQUESTED',
        periodNote: 'All vouchers are within the requested period.',
      },
    })
    renderPage()

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2020-04-01' } })
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2021-03-31' } })
    await userEvent.click(screen.getByRole('button', { name: /extract chart and vouchers/i }))

    await waitFor(() => expect(api.postChartExtraction).toHaveBeenCalled())
    expect(vi.mocked(api.postChartExtraction).mock.calls[0][0]).toEqual({
      companyName: COMPANY,
      fromDate: '2020-04-01',
      toDate: '2021-03-31',
    })
    expect(await screen.findByText(/extraction #43 ok: 2 groups, 1 ledger/i)).toBeInTheDocument()
    expect(await screen.findByText(/voucher extraction #44 saved\. saved vouchers in this date range were checked against chart #43: 12 entries, 10 matched, 1 ambiguous, 1 unmatched/i)).toBeInTheDocument()
    await waitFor(() => expect(api.getChartExtractions).toHaveBeenCalledTimes(2))
    expect(screen.getAllByText('#43')).toHaveLength(2)
  })

  it('surfaces a load error without crashing', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions).mockRejectedValue(new api.ApiError('boom', 500))
    renderPage()
    await waitFor(() => expect(screen.getByText('boom')).toBeInTheDocument())
  })

  it('never fetches the tree until the user explicitly picks an extraction (no auto-selection of "latest")', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    renderPage()
    await waitFor(() => expect(screen.getByText('#42')).toBeInTheDocument())
    expect(api.getChartTree).not.toHaveBeenCalled()
    expect(api.getChartExtractionDetail).not.toHaveBeenCalled()
  })

  it('fetches and renders the real tree only after an explicit click, using the exact selected extraction id', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getChartExtractionDetail).mockResolvedValue({ ...EXTRACTION, errorMessage: null })
    vi.mocked(api.getChartTree).mockResolvedValue(TREE)
    renderPage()

    await waitFor(() => expect(screen.getByText('#42')).toBeInTheDocument())
    await userEvent.click(screen.getByText('#42'))

    await waitFor(() => expect(screen.getByText('Current Assets')).toBeInTheDocument())
    expect(api.getChartExtractionDetail).toHaveBeenCalledWith(42)
    expect(api.getChartTree).toHaveBeenCalledWith(42)
  })

  it('expands a group to reveal its real ledger, with its opening balance shown as a note', async () => {
    selectCompany()
    vi.mocked(api.getChartExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getChartExtractionDetail).mockResolvedValue({ ...EXTRACTION, errorMessage: null })
    vi.mocked(api.getChartTree).mockResolvedValue(TREE)
    renderPage()

    await waitFor(() => expect(screen.getByText('#42')).toBeInTheDocument())
    await userEvent.click(screen.getByText('#42'))
    await waitFor(() => expect(screen.getByText('Current Assets')).toBeInTheDocument())

    await userEvent.click(screen.getByText('Current Assets'))
    expect(screen.getByText('HDFC Bank')).toBeInTheDocument()
    expect(screen.getByText(/opening balance: 1,000\.00/i)).toBeInTheDocument()
    // 2,000.00 appears twice: HDFC Bank's own closing balance, and "Current Assets"'s
    // group total, which is the sum of every ledger in its subtree (just this one here).
    expect(screen.getAllByText('2,000.00')).toHaveLength(2)
  })

  it('surfaces unplaced (orphan) groups/ledgers separately, never dropping or merging them into the main tree', async () => {
    selectCompany()
    const unplacedTree: api.ChartTree = {
      roots: [],
      rootLedgers: [],
      unplaced: {
        groups: [
          {
            id: 5, guid: 'g-orphan', masterId: 5, alterId: 1, name: 'Orphan Group', rawName: 'Orphan Group',
            isRoot: false, depth: null, rawParentName: 'Nonexistent Parent', children: [], ledgers: [],
          },
        ],
        ledgers: [],
      },
    }
    vi.mocked(api.getChartExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getChartExtractionDetail).mockResolvedValue({ ...EXTRACTION, status: 'PARTIAL', integrityIssueCount: 1, errorMessage: null })
    vi.mocked(api.getChartTree).mockResolvedValue(unplacedTree)
    renderPage()

    await waitFor(() => expect(screen.getByText('#42')).toBeInTheDocument())
    await userEvent.click(screen.getByText('#42'))

    await waitFor(() => expect(screen.getByText('Orphan Group')).toBeInTheDocument())
    expect(screen.getByText(/could not be placed under a parent/i)).toBeInTheDocument()
    expect(screen.getByText(/1 recorded integrity issue/i)).toBeInTheDocument()
  })
})
