import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { FinancialReports } from './FinancialReports'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getSnapshots: vi.fn(),
    getSnapshotCompanies: vi.fn(),
  }
})

function renderPage(route = '/reports') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
  return render(<FinancialReports />, { wrapper })
}

const SNAPSHOT: api.SnapshotSummary = {
  id: 57,
  companyName: 'Venkateshwara Traders',
  reportType: 'PROFIT_AND_LOSS',
  fromDate: '2021-01-01',
  toDate: '2021-01-31',
  periodLabel: '2021-01-01 to 2021-01-31',
  fetchedAt: '2026-10-28 10:00:00',
  status: 'OK',
}

beforeEach(() => {
  vi.mocked(api.getSnapshots).mockReset()
  vi.mocked(api.getSnapshotCompanies).mockReset()
  vi.mocked(api.getSnapshotCompanies).mockResolvedValue({ companies: ['Venkateshwara Traders'] })
})

describe('FinancialReports', () => {
  it('lists real snapshots from the API', async () => {
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 1 })
    renderPage()

    expect(await screen.findByText('#57')).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getByText('Venkateshwara Traders')).toBeInTheDocument()
    expect(within(table).getByText('2021-01-01 to 2021-01-31')).toBeInTheDocument()
    expect(within(table).getByText('OK')).toBeInTheDocument()
  })

  it('shows an honest empty state when no snapshots match', async () => {
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [], total: 0 })
    renderPage()

    expect(await screen.findByText(/No snapshots match these filters/)).toBeInTheDocument()
  })

  it('shows an error state when the API call fails', async () => {
    vi.mocked(api.getSnapshots).mockRejectedValue(new api.ApiError('Could not list snapshots.', 500))
    renderPage()

    expect(await screen.findByText('Could not list snapshots.')).toBeInTheDocument()
  })

  it('re-queries with the selected report type filter', async () => {
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 1 })
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('#57')

    await user.selectOptions(screen.getByLabelText('Report type'), 'BALANCE_SHEET')

    await waitFor(() => expect(api.getSnapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({ reportType: 'BALANCE_SHEET', offset: 0 }),
    ))
  })

  it('paginates with Next/Previous, passing the correct offset', async () => {
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 50 })
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('#57')

    const next = screen.getByRole('button', { name: 'Next' })
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    await user.click(next)

    await waitFor(() => expect(api.getSnapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 20 }),
    ))
  })

  it('locks to Profit & Loss and hides the Report type filter when routed with ?type=pl', async () => {
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 1 })
    renderPage('/reports?type=pl')

    expect(await screen.findByText('#57')).toBeInTheDocument()
    expect(screen.queryByLabelText('Report type')).not.toBeInTheDocument()
    expect(api.getSnapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({ reportType: 'PROFIT_AND_LOSS' }),
    )
  })

  it('locks to Balance Sheet and hides the Report type filter when routed with ?type=bs', async () => {
    vi.mocked(api.getSnapshots).mockResolvedValue({ snapshots: [SNAPSHOT], total: 1 })
    renderPage('/reports?type=bs')

    expect(await screen.findByText('#57')).toBeInTheDocument()
    expect(screen.queryByLabelText('Report type')).not.toBeInTheDocument()
    expect(api.getSnapshots).toHaveBeenLastCalledWith(
      expect.objectContaining({ reportType: 'BALANCE_SHEET' }),
    )
  })
})
