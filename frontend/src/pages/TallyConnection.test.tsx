import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { TallyConnection } from './TallyConnection'
import { SelectedCompanyProvider } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getHealth: vi.fn(),
    getTallyStatus: vi.fn(),
    getCompanies: vi.fn(),
  }
})

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <SelectedCompanyProvider>{children}</SelectedCompanyProvider>
      </QueryClientProvider>
    )
  }
  return render(<TallyConnection />, { wrapper })
}

beforeEach(() => {
  vi.mocked(api.getTallyStatus).mockReset()
  vi.mocked(api.getCompanies).mockReset()
  sessionStorage.clear()
})

describe('TallyConnection', () => {
  it('shows connected status with endpoint and loads companies', async () => {
    vi.mocked(api.getTallyStatus).mockResolvedValue({
      status: 'ok',
      reachable: true,
      endpoint: 'localhost:9000',
    })
    vi.mocked(api.getCompanies).mockResolvedValue({
      companies: ['Venkateshwara Traders'],
      note: 'Companies currently loaded in TallyPrime.',
    })

    renderPage()

    expect(await screen.findByText('Connected')).toBeInTheDocument()
    expect(screen.getByText('localhost:9000')).toBeInTheDocument()
    expect(await screen.findByText('Venkateshwara Traders')).toBeInTheDocument()
  })

  it('shows an honest error state and skips company lookup when Tally is unreachable', async () => {
    vi.mocked(api.getTallyStatus).mockResolvedValue({
      status: 'error',
      reachable: false,
      message: 'Could not reach TallyPrime.',
      endpoint: 'localhost:9000',
    })

    renderPage()

    expect(await screen.findByText('Unreachable')).toBeInTheDocument()
    expect(screen.getByText('Could not reach TallyPrime.')).toBeInTheDocument()
    expect(screen.getByText(/Skipped — TallyPrime is not reachable/)).toBeInTheDocument()
    expect(api.getCompanies).not.toHaveBeenCalled()
  })

  it('shows an empty-state message when no companies are loaded', async () => {
    vi.mocked(api.getTallyStatus).mockResolvedValue({
      status: 'ok',
      reachable: true,
      endpoint: 'localhost:9000',
    })
    vi.mocked(api.getCompanies).mockResolvedValue({ companies: [], note: 'note' })

    renderPage()

    expect(await screen.findByText('No companies are currently loaded in TallyPrime.')).toBeInTheDocument()
  })

  it('shows an error message when company discovery fails', async () => {
    vi.mocked(api.getTallyStatus).mockResolvedValue({
      status: 'ok',
      reachable: true,
      endpoint: 'localhost:9000',
    })
    vi.mocked(api.getCompanies).mockRejectedValue(new api.ApiError('TallyPrime is unreachable.', 503))

    renderPage()

    expect(await screen.findByText('TallyPrime is unreachable.')).toBeInTheDocument()
  })

  it('lets the user select a company', async () => {
    vi.mocked(api.getTallyStatus).mockResolvedValue({
      status: 'ok',
      reachable: true,
      endpoint: 'localhost:9000',
    })
    vi.mocked(api.getCompanies).mockResolvedValue({
      companies: ['Venkateshwara Traders'],
      note: 'note',
    })

    const user = userEvent.setup()
    renderPage()

    const selectButton = await screen.findByRole('button', { name: 'Select' })
    await user.click(selectButton)

    expect(await screen.findByText('Selected')).toBeInTheDocument()
  })

  it('refetches the connection status when the refresh button is clicked', async () => {
    vi.mocked(api.getTallyStatus).mockResolvedValue({
      status: 'ok',
      reachable: true,
      endpoint: 'localhost:9000',
    })
    vi.mocked(api.getCompanies).mockResolvedValue({ companies: [], note: 'note' })

    const user = userEvent.setup()
    renderPage()

    await screen.findByText('Connected')
    const callsBefore = vi.mocked(api.getTallyStatus).mock.calls.length

    const refreshButtons = screen.getAllByRole('button', { name: /Refresh/ })
    await user.click(refreshButtons[0])

    await waitFor(() => {
      expect(vi.mocked(api.getTallyStatus).mock.calls.length).toBeGreaterThan(callsBefore)
    })
  })
})
