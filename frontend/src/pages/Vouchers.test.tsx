import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { Vouchers } from './Vouchers'
import { SelectedCompanyProvider, useSelectedCompany } from '../state/SelectedCompanyContext'
import * as api from '../lib/api'

/** Lets a test switch the selected company without remounting, to check the reset-on-change behaviour. */
function CompanySwitcherHarness({ to }: { to: string }) {
  const { selectCompany } = useSelectedCompany()
  return (
    <>
      <button type="button" onClick={() => selectCompany(to)}>Switch company</button>
      <Vouchers />
    </>
  )
}

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getVoucherExtractions: vi.fn(),
    getVoucherExtractionDetail: vi.fn(),
    getVouchers: vi.fn(),
    getChartExtractions: vi.fn(),
    postVoucherExtraction: vi.fn(),
    postVoucherChartMatch: vi.fn(),
  }
})

const COMPANY = 'Venkateshwara Traders'
const STORAGE_KEY = 'tally-recon.selected-company'

function selectCompany(name = COMPANY) {
  sessionStorage.setItem(STORAGE_KEY, name)
}

function renderPage(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <SelectedCompanyProvider>
          <MemoryRouter>{children}</MemoryRouter>
        </SelectedCompanyProvider>
      </QueryClientProvider>
    )
  }
  return { ...render(<Vouchers />, { wrapper }), queryClient }
}

const EXTRACTION: api.VoucherExtractionSummary = {
  id: 4, companyName: COMPANY, fromDate: '2020-04-01', toDate: '2021-03-31',
  fetchedAt: '2026-10-27 11:02:29', status: 'OK', voucherCount: 736, periodCheck: 'ALL_WITHIN_REQUESTED',
}

const EXTRACTION_DETAIL: api.VoucherExtractionDetail = {
  ...EXTRACTION,
  periodNote: null, observedFromDate: '2020-04-01', observedToDate: '2021-03-31',
  errorMessage: null, voucherTypes: ['Payment', 'Sales'],
}

const VOUCHER: api.VoucherSummary = {
  id: 55, voucherDate: '2020-12-15', voucherType: 'Sales', voucherNumber: 'INV-001',
  narration: 'Sold goods', isCancelled: false, isOptional: false, affectsAccounts: true,
  entriesBalance: true, entryCount: 2, debitTotal: '-1000.00', creditTotal: '1000.00',
}

beforeEach(() => {
  vi.mocked(api.getVoucherExtractions).mockReset()
  vi.mocked(api.getVoucherExtractionDetail).mockReset()
  vi.mocked(api.getVouchers).mockReset()
  vi.mocked(api.getChartExtractions).mockReset()
  vi.mocked(api.postVoucherExtraction).mockReset()
  vi.mocked(api.postVoucherChartMatch).mockReset()
  sessionStorage.clear()
})

describe('Vouchers', () => {
  it('prompts to select a company when none is selected', () => {
    renderPage()
    expect(screen.getByText(/No company selected/)).toBeInTheDocument()
    expect(api.getVoucherExtractions).not.toHaveBeenCalled()
  })

  it('lists real extractions for the selected company', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    renderPage()

    expect(await screen.findByText(/#4/)).toBeInTheDocument()
    await waitFor(() => expect(api.getVoucherExtractions).toHaveBeenCalledWith(
      expect.objectContaining({ companyName: COMPANY }),
    ))
  })

  it('shows an empty state when the company has no voucher extractions', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [], total: 0 })
    renderPage()

    expect(await screen.findByText(/No voucher extractions found/)).toBeInTheDocument()
  })

  it('shows an error state when the extraction list fails to load', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockRejectedValue(new api.ApiError('Could not list voucher extractions.', 500))
    renderPage()

    expect(await screen.findByText('Could not list voucher extractions.')).toBeInTheDocument()
  })

  it('starts a new extraction from the page and shows its result', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [], total: 0 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue({
      ...EXTRACTION_DETAIL, id: 27, fromDate: '2021-01-01', toDate: '2021-01-30',
    })
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [], total: 0 })
    vi.mocked(api.postVoucherExtraction).mockResolvedValue({
      extractionId: 27, status: 'OK', total: 4, inRange: 4, outside: 0,
      posting: 3, nonPosting: 1, unknownType: 0, unbalanced: 0, entryCount: 8,
      observedFrom: '2021-01-01', observedTo: '2021-01-30',
      periodCheck: 'ALL_WITHIN_REQUESTED', periodNote: 'All returned vouchers are within the requested period.',
    })
    const user = userEvent.setup()
    renderPage()

    await user.type(await screen.findByLabelText('Start date'), '2021-01-01')
    await user.type(screen.getByLabelText('End date'), '2021-01-30')
    await user.click(screen.getByRole('button', { name: 'Extract from Tally' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Extraction #27 completed')
    expect(screen.getByRole('status')).toHaveTextContent('4 of 4 returned vouchers')
    expect(vi.mocked(api.postVoucherExtraction).mock.calls[0][0]).toEqual({
      companyName: COMPANY, fromDate: '2021-01-01', toDate: '2021-01-30',
    })
  })

  it('rejects a reversed date range without sending an extraction request', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [], total: 0 })
    const user = userEvent.setup()
    renderPage()

    await user.type(await screen.findByLabelText('Start date'), '2021-01-31')
    await user.type(screen.getByLabelText('End date'), '2021-01-01')
    await user.click(screen.getByRole('button', { name: 'Extract from Tally' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Start date must not be after the end date.')
    expect(api.postVoucherExtraction).not.toHaveBeenCalled()
  })

  it('selecting an extraction loads and shows its real vouchers', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [VOUCHER], total: 1 })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))

    expect(await screen.findByText('INV-001')).toBeInTheDocument()
    expect(screen.getByText('-1,000.00')).toBeInTheDocument()
    expect(screen.getByText('1,000.00')).toBeInTheDocument()
    await waitFor(() => expect(api.getVouchers).toHaveBeenCalledWith(4, expect.objectContaining({ limit: 20, offset: 0 })))
  })

  it('keeps voucher browsing simple without a manual chart-matching control', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [], total: 0 })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))
    expect(await screen.findByText('No vouchers match these filters.')).toBeInTheDocument()
    expect(screen.queryByText('Match to Chart of Accounts')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Match vouchers' })).not.toBeInTheDocument()
    expect(api.getChartExtractions).not.toHaveBeenCalled()
    expect(api.postVoucherChartMatch).not.toHaveBeenCalled()
  })

  it('shows an honest empty state when no vouchers match the filters, never a fabricated row', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [], total: 0 })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))

    expect(await screen.findByText('No vouchers match these filters.')).toBeInTheDocument()
  })

  it('applies the voucher type filter', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [VOUCHER], total: 1 })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))
    await screen.findByText('INV-001')

    await user.selectOptions(screen.getByLabelText('Voucher type'), 'Sales')

    await waitFor(() => expect(api.getVouchers).toHaveBeenLastCalledWith(
      4, expect.objectContaining({ voucherType: 'Sales' }),
    ))
  })

  it('applies a search term on submit', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [VOUCHER], total: 1 })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))
    await screen.findByText('INV-001')

    await user.type(screen.getByLabelText('Search'), 'Robert')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    await waitFor(() => expect(api.getVouchers).toHaveBeenLastCalledWith(
      4, expect.objectContaining({ search: 'Robert' }),
    ))
  })

  it('paginates with Next, passing the correct offset', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [VOUCHER], total: 50 })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))
    await screen.findByText('INV-001')

    await user.click(screen.getByRole('button', { name: 'Next' }))

    await waitFor(() => expect(api.getVouchers).toHaveBeenLastCalledWith(
      4, expect.objectContaining({ offset: 20 }),
    ))
  })

  it('resets the selected extraction and re-queries when the company changes in place', async () => {
    selectCompany('Company A')
    const extractionB: api.VoucherExtractionSummary = { ...EXTRACTION, id: 9, companyName: 'Company B' }
    vi.mocked(api.getVoucherExtractions).mockImplementation(async (filters = {}) =>
      filters.companyName === 'Company B'
        ? { extractions: [extractionB], total: 1 }
        : { extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [VOUCHER], total: 1 })

    const user = userEvent.setup()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <SelectedCompanyProvider>
          <MemoryRouter>
            <CompanySwitcherHarness to="Company B" />
          </MemoryRouter>
        </SelectedCompanyProvider>
      </QueryClientProvider>,
    )

    await user.click(await screen.findByText(/#4/)) // select Company A's extraction
    await screen.findByText('INV-001')

    await user.click(screen.getByRole('button', { name: 'Switch company' }))

    // Vouchers for the old extraction are no longer shown — selection reset.
    await waitFor(() => expect(screen.queryByText('INV-001')).not.toBeInTheDocument())
    // The list now reflects Company B's own extraction, not Company A's.
    expect(await screen.findByText(/#9/)).toBeInTheDocument()
    await waitFor(() => expect(api.getVoucherExtractions).toHaveBeenLastCalledWith(
      expect.objectContaining({ companyName: 'Company B' }),
    ))
  })

  it('an ERROR extraction never shows "0 vouchers" — a failed count is not a real zero', async () => {
    selectCompany()
    const errored: api.VoucherExtractionSummary = { ...EXTRACTION, id: 2, status: 'ERROR', voucherCount: null, periodCheck: null }
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [errored], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue({
      ...EXTRACTION_DETAIL, id: 2, status: 'ERROR', voucherCount: null, periodCheck: null,
      errorMessage: 'invalid numeric amount', voucherTypes: [],
    })
    vi.mocked(api.getVouchers).mockResolvedValue({ vouchers: [], total: 0 })
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText(/extraction failed, no vouchers saved/)).toBeInTheDocument()
    expect(screen.queryByText(/0 vouchers/)).not.toBeInTheDocument()

    await user.click(screen.getByText(/#2/))

    expect(await screen.findByText(/Extraction #2 failed/)).toBeInTheDocument()
    expect(screen.getByText(/does not mean there were no transactions/)).toBeInTheDocument()
    expect(screen.getByText(/invalid numeric amount/)).toBeInTheDocument()
  })

  it('a NO_DATA extraction shows its genuine zero count, distinct from an ERROR extraction', async () => {
    selectCompany()
    const noData: api.VoucherExtractionSummary = { ...EXTRACTION, id: 7, status: 'NO_DATA', voucherCount: 0, periodCheck: 'EMPTY' }
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [noData], total: 1 })
    renderPage()

    expect(await screen.findByText(/0 vouchers/)).toBeInTheDocument()
  })

  it('lists a missing voucher number as "Not stored", matching the detail page wording', async () => {
    selectCompany()
    vi.mocked(api.getVoucherExtractions).mockResolvedValue({ extractions: [EXTRACTION], total: 1 })
    vi.mocked(api.getVoucherExtractionDetail).mockResolvedValue(EXTRACTION_DETAIL)
    vi.mocked(api.getVouchers).mockResolvedValue({
      vouchers: [{ ...VOUCHER, voucherNumber: null, narration: null }], total: 1,
    })
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByText(/#4/))

    expect(await screen.findAllByText('Not stored')).toHaveLength(1)
  })
})
