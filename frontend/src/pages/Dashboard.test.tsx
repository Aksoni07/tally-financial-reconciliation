import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { Dashboard } from './Dashboard'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<typeof api>('../lib/api')),
  getSnapshots: vi.fn(),
  getSnapshotDetail: vi.fn(),
}))
vi.mock('../lib/queries', () => ({
  useHealthQuery: () => ({ data: { status: 'ok' }, isLoading: false }),
  useTallyStatusQuery: () => ({ data: { reachable: true, endpoint: 'localhost:9000' }, isLoading: false }),
}))

const COMPANY = 'Venkateshwara Traders'
const PL: api.SnapshotSummary = { id: 143, companyName: COMPANY, reportType: 'PROFIT_AND_LOSS', fromDate: '2021-01-01', toDate: '2021-03-31', periodLabel: null, fetchedAt: '2026-11-01', status: 'OK' }
const BS: api.SnapshotSummary = { id: 174, companyName: COMPANY, reportType: 'BALANCE_SHEET', fromDate: '2021-03-31', toDate: '2021-03-31', periodLabel: null, fetchedAt: '2026-11-01', status: 'OK' }

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}><SelectedCompanyProvider><MemoryRouter>{children}</MemoryRouter></SelectedCompanyProvider></QueryClientProvider>
  }
  return render(<Dashboard />, { wrapper: Wrapper })
}

beforeEach(() => {
  sessionStorage.clear()
  sessionStorage.setItem('tally-recon.selected-company', COMPANY)
  vi.mocked(api.getSnapshots).mockImplementation(async (filters) => {
    if (filters?.reportType === 'PROFIT_AND_LOSS') return { snapshots: [PL], total: 47 }
    if (filters?.reportType === 'BALANCE_SHEET') return { snapshots: [BS], total: 20 }
    return { snapshots: [PL, BS], total: 67 }
  })
  vi.mocked(api.getSnapshotDetail).mockResolvedValue({ ...BS, errorMessage: null, asOfDate: BS.toDate, lines: [], detailLines: [], detailMismatches: [] })
})

describe('Dashboard', () => {
  it('links the two headline cards to their own latest report snapshots', async () => {
    renderPage()
    const pnlLink = await screen.findByRole('link', { name: 'View Latest Profit & Loss' })
    const balanceSheetLink = screen.getByRole('link', { name: 'View Latest Balance Sheet' })

    expect(pnlLink).toHaveAttribute('href', '/reports/143')
    expect(balanceSheetLink).toHaveAttribute('href', '/reports/174')
    expect(screen.getByText(/2021-01-01 to 2021-03-31.*P&L #143/)).toBeInTheDocument()
    await waitFor(() => expect(api.getSnapshots).toHaveBeenCalledWith(expect.objectContaining({ reportType: 'PROFIT_AND_LOSS', status: 'OK' })))
    expect(api.getSnapshots).toHaveBeenCalledWith(expect.objectContaining({ reportType: 'BALANCE_SHEET', status: 'OK' }))
  })
})
