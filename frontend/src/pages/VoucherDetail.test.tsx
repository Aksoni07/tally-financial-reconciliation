import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ReactNode } from 'react'
import { VoucherDetail } from './VoucherDetail'
import * as api from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getVoucherDetail: vi.fn(),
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
      <Route path="/vouchers/:extractionId/:voucherId" element={<VoucherDetail />} />
    </Routes>,
    { wrapper },
  )
}

function detail(overrides: Partial<api.VoucherDetail> = {}): api.VoucherDetail {
  return {
    id: 55,
    extractionId: 4,
    companyName: 'Venkateshwara Traders',
    voucherDate: '2020-12-15',
    voucherType: 'Sales',
    parentType: 'Sales',
    voucherNumber: 'INV-001',
    narration: 'Sold goods',
    isCancelled: false,
    isOptional: false,
    affectsAccounts: true,
    inRequestedRange: true,
    entriesBalance: true,
    entries: [
      { entryOrder: 1, ledgerName: 'Cash', rawLedgerName: 'Cash', rawAmount: '1000.00', amount: '1000.00', isDeemedPositive: false, matchStatus: 'MATCHED', matchNote: 'matched against chart extraction 462', chartLedgerId: 42, chartLedgerName: 'Cash', matchedChartExtractionId: 462 },
      { entryOrder: 2, ledgerName: 'Sales', rawLedgerName: 'Sales', rawAmount: '-1000.00', amount: '-1000.00', isDeemedPositive: true, matchStatus: 'MATCHED', matchNote: 'matched against chart extraction 462', chartLedgerId: 725, chartLedgerName: 'Sales', matchedChartExtractionId: 462 },
    ],
    inventoryEntries: [],
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getVoucherDetail).mockReset()
})

describe('VoucherDetail', () => {
  it('shows real voucher metadata and its ledger entries split into Debit/Credit columns, unsigned', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail())
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Venkateshwara Traders')).toBeInTheDocument()
    expect(screen.getByText('15-Dec-20')).toBeInTheDocument()
    expect(screen.getByText('INV-001')).toBeInTheDocument()
    expect(screen.getByText('Entries balance to zero')).toBeInTheDocument()

    // Cash (amount '1000.00', positive -> Credit) and Sales (amount '-1000.00', negative -> Debit)
    // both render as the same unsigned magnitude, each in its own column — never a "-" sign on screen.
    expect(screen.queryByText('-1,000.00')).not.toBeInTheDocument()
    const table = screen.getByRole('table')
    const cashRow = within(table).getByText('Cash').closest('tr')!
    const salesRow = within(table).getByText('Sales').closest('tr')!
    expect(within(cashRow).getAllByText('1,000.00')).toHaveLength(1)
    expect(within(salesRow).getAllByText('1,000.00')).toHaveLength(1)
  })

  it("shows the voucher's narration when present, labelled", async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({ narration: 'Recurrent Rent expenses' }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Narration:')).toBeInTheDocument()
    expect(screen.getByText('Recurrent Rent expenses')).toBeInTheDocument()
  })

  it('omits the narration block entirely when there is none, rather than showing a blank label', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({ narration: null }))
    renderAt('/vouchers/4/55')

    await screen.findByText('Venkateshwara Traders')
    expect(screen.queryByText('Narration:')).not.toBeInTheDocument()
  })

  it('renders each status flag as its own separately bordered badge, never run together as one string', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail())
    renderAt('/vouchers/4/55')

    const labels = ['Not cancelled', 'Not optional', 'Posts to accounts', 'Inside requested range', 'Entries balance to zero']
    const badges = await Promise.all(labels.map((l) => screen.findByText(l)))

    // Each label is a separate, bordered element so adjacent badges never visually merge.
    const seen = new Set<Element>()
    for (const badge of badges) {
      expect(seen.has(badge)).toBe(false)
      seen.add(badge)
      expect(badge.className).toMatch(/\bborder\b/)
      expect(badge.className).toMatch(/rounded-full/)
    }
  })

  it('labels a missing voucher number honestly, never as blank or zero', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({ voucherNumber: null, narration: null }))
    renderAt('/vouchers/4/55')

    expect(await screen.findAllByText('Not stored')).toHaveLength(1)
  })

  it('shows an unknown-posting-status note when affectsAccounts is null, not a false default', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({ affectsAccounts: null }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText(/posting status unverified/)).toBeInTheDocument()
    expect(screen.getByText(/voucher type isn't in Tally's voucher-type master/)).toBeInTheDocument()
  })

  it('shows a blank ledger-entry amount as blank, never as zero', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [{ entryOrder: 1, ledgerName: 'Suspense', rawLedgerName: 'Suspense', rawAmount: null, amount: null, isDeemedPositive: null, matchStatus: 'NOT_ATTEMPTED', matchNote: 'not attempted: predates voucher-ledger chart matching (migration 008)', chartLedgerId: null, chartLedgerName: null, matchedChartExtractionId: null }],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Suspense')).toBeInTheDocument()
    expect(screen.getByText('Blank')).toBeInTheDocument()
  })

  it('shows an honest error state for a voucher that cannot be loaded', async () => {
    vi.mocked(api.getVoucherDetail).mockRejectedValue(new api.ApiError('No voucher found with id 999999 in extraction #4.', 404))
    renderAt('/vouchers/4/999999')

    expect(await screen.findByText('Could not load this voucher')).toBeInTheDocument()
    expect(screen.getByText(/No voucher found with id 999999/)).toBeInTheDocument()
  })

  it('flags an unbalanced voucher instead of implying every voucher balances', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({ entriesBalance: false }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText("Entries don't sum to zero")).toBeInTheDocument()
  })

  it("shows a MATCHED entry's ledger name as a direct link to its chart ledger, and the shared chart extraction in the top info box", async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail())
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Chart extraction')).toBeInTheDocument()
    expect(screen.getByText('#462')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Cash' })
    expect(link).toHaveAttribute('href', '/chart-of-accounts/ledgers/42')
  })

  it('lists every distinct chart extraction id across entries in the top info box, never silently picking one', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [
        { entryOrder: 1, ledgerName: "Owner's Capital", rawLedgerName: "Owner's Capital", rawAmount: '100000.00', amount: '100000.00', isDeemedPositive: true, matchStatus: 'MATCHED', matchNote: 'matched', chartLedgerId: 10, chartLedgerName: "Owner's Capital", matchedChartExtractionId: 500 },
        { entryOrder: 2, ledgerName: 'Bank', rawLedgerName: 'Bank', rawAmount: '-100000.00', amount: '-100000.00', isDeemedPositive: false, matchStatus: 'MATCHED', matchNote: 'matched', chartLedgerId: 20, chartLedgerName: 'Bank', matchedChartExtractionId: 503 },
      ],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('#500, #503')).toBeInTheDocument()
  })

  it('omits the Chart extraction row entirely when no entry has ever been matched against one', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [{ entryOrder: 1, ledgerName: 'Old Ledger', rawLedgerName: 'Old Ledger', rawAmount: '100.00', amount: '100.00', isDeemedPositive: true, matchStatus: 'NOT_ATTEMPTED', matchNote: 'not attempted: predates voucher-ledger chart matching (migration 008)', chartLedgerId: null, chartLedgerName: null, matchedChartExtractionId: null }],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Old Ledger')).toBeInTheDocument()
    expect(screen.queryByText('Chart extraction')).not.toBeInTheDocument()
  })

  it('shows an AMBIGUOUS entry\'s ledger name as plain text, never linked', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [{
        entryOrder: 1, ledgerName: 'Rent', rawLedgerName: 'Rent', rawAmount: '-5000.00', amount: '-5000.00',
        isDeemedPositive: false, matchStatus: 'AMBIGUOUS',
        matchNote: '2 ledgers named "Rent" in chart extraction 462 — never guessed',
        chartLedgerId: null, chartLedgerName: null, matchedChartExtractionId: 462,
      }],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Rent')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Rent' })).not.toBeInTheDocument()
  })

  it('shows UNMATCHED and NOT_ATTEMPTED ledger names as plain text, neither linked, each amount in its own Debit/Credit column', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [
        { entryOrder: 1, ledgerName: 'Mystery Ledger', rawLedgerName: 'Mystery Ledger', rawAmount: '-100.00', amount: '-100.00', isDeemedPositive: false, matchStatus: 'UNMATCHED', matchNote: 'no chart ledger named "Mystery Ledger" was found', chartLedgerId: null, chartLedgerName: null, matchedChartExtractionId: 462 },
        { entryOrder: 2, ledgerName: 'Old Ledger', rawLedgerName: 'Old Ledger', rawAmount: '100.00', amount: '100.00', isDeemedPositive: true, matchStatus: 'NOT_ATTEMPTED', matchNote: 'not attempted: predates voucher-ledger chart matching (migration 008)', chartLedgerId: null, chartLedgerName: null, matchedChartExtractionId: null },
      ],
    }))
    renderAt('/vouchers/4/55')

    const table = await screen.findByRole('table')
    expect(screen.queryByRole('link', { name: 'Mystery Ledger' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Old Ledger' })).not.toBeInTheDocument()
    const mysteryRow = within(table).getByText('Mystery Ledger').closest('tr')!
    const oldRow = within(table).getByText('Old Ledger').closest('tr')!
    expect(within(mysteryRow).getAllByRole('cell')[2]).toHaveTextContent('100.00')
    expect(within(oldRow).getAllByRole('cell')[3]).toHaveTextContent('100.00')
  })

  it('never links a MATCHED entry whose chart ledger name is missing, even though chartLedgerId is set (avoids linking to the wrong ledger)', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [
        { entryOrder: 1, ledgerName: 'Broken Match', rawLedgerName: 'Broken Match', rawAmount: '-10', amount: '-10.00', isDeemedPositive: false, matchStatus: 'MATCHED', matchNote: null, chartLedgerId: 42, chartLedgerName: null, matchedChartExtractionId: 462 },
      ],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Broken Match')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Broken Match/ })).not.toBeInTheDocument()
  })

  it('never shows a raw-vs-cleaned name sub-line — the only possible difference is trimmed whitespace, invisible on screen anyway', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      entries: [
        { entryOrder: 1, ledgerName: 'Cash', rawLedgerName: ' Cash ', rawAmount: '1000', amount: '1000.00', isDeemedPositive: false, matchStatus: 'MATCHED', matchNote: 'matched', chartLedgerId: 42, chartLedgerName: 'Cash', matchedChartExtractionId: 462 },
        { entryOrder: 2, ledgerName: 'Sales', rawLedgerName: 'Sales', rawAmount: '-1000', amount: '-1000.00', isDeemedPositive: true, matchStatus: 'MATCHED', matchNote: 'matched', chartLedgerId: 725, chartLedgerName: 'Sales', matchedChartExtractionId: 462 },
      ],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Cash')).toBeInTheDocument()
    expect(screen.queryByText(/^Raw:/)).not.toBeInTheDocument()
    expect(screen.queryByText(/-1,000\.00/)).not.toBeInTheDocument()

    // Cash (positive amount) is Credit-side; Sales (negative amount) is Debit-side — each shows
    // the unsigned magnitude in its own column, with the other column blank for that row. Scoped to
    // the table since the voucher's own Type field ("Sales") would otherwise also match "Sales".
    const table = screen.getByRole('table')
    const cashRow = within(table).getByText('Cash').closest('tr')!
    const salesRow = within(table).getByText('Sales').closest('tr')!
    const [cashDebitCell, cashCreditCell] = within(cashRow).getAllByRole('cell').slice(2, 4)
    const [salesDebitCell, salesCreditCell] = within(salesRow).getAllByRole('cell').slice(2, 4)
    expect(cashDebitCell).toHaveTextContent('')
    expect(cashCreditCell).toHaveTextContent('1,000.00')
    expect(salesDebitCell).toHaveTextContent('1,000.00')
    expect(salesCreditCell).toHaveTextContent('')
  })

  it('shows an Items section with stock item name, Actual/Billed qty, rate, discount and amount when inventory entries exist', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      inventoryEntries: [
        { entryOrder: 1, stockItemName: 'Garcia Vega Cigars', rawStockItemName: 'Garcia Vega Cigars\r\n', rate: '2400.00/Pcs', rawAmount: '48000.00', amount: '48000.00', actualQty: '21 Pcs', billedQty: '20 Pcs', discountPercent: '0', isDeemedPositive: false },
        { entryOrder: 2, stockItemName: 'Dutch Masters Cigars', rawStockItemName: 'Dutch Masters Cigars', rate: '3500.00/Pcs', rawAmount: '70000.00', amount: '70000.00', actualQty: '20 Pcs', billedQty: '20 Pcs', discountPercent: '2', isDeemedPositive: false },
      ],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Items')).toBeInTheDocument()
    expect(screen.getByText('Garcia Vega Cigars')).toBeInTheDocument()
    expect(screen.getByText('Dutch Masters Cigars')).toBeInTheDocument()
    // Actual and Billed are shown as separate columns, not merged into one "Qty" — a voucher with a
    // non-billed quantity (free sample, damage, etc.) must not have that difference hidden.
    expect(screen.getByText('Quantity')).toBeInTheDocument()
    expect(screen.getByText('Actual')).toBeInTheDocument()
    expect(screen.getByText('Billed')).toBeInTheDocument()
    expect(screen.getByText('21 Pcs')).toBeInTheDocument()
    // "20 Pcs" appears 3 times: item 1's Billed, item 2's Actual, and item 2's Billed.
    expect(screen.getAllByText('20 Pcs')).toHaveLength(3)
    expect(screen.getByText('2400.00/Pcs')).toBeInTheDocument()
    expect(screen.getByText('0%')).toBeInTheDocument()
    expect(screen.getByText('2%')).toBeInTheDocument()
    expect(screen.getByText('48,000.00')).toBeInTheDocument()
    expect(screen.getByText('70,000.00')).toBeInTheDocument()
    // No raw-vs-cleaned name sub-line — see the ledger-entries test above for why.
    expect(screen.queryByText(/^Raw:/)).not.toBeInTheDocument()
    // Items total row also sums Actual (21+20=41) and Billed (20+20=40) quantities, Tally-style.
    expect(screen.getByText('41 Pcs')).toBeInTheDocument()
    expect(screen.getByText('40 Pcs')).toBeInTheDocument()
  })

  it('leaves the Items-total quantity cells blank when items use different units, never guessing a combined figure', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({
      inventoryEntries: [
        { entryOrder: 1, stockItemName: 'Rice', rawStockItemName: 'Rice', rate: '50.00/Kg', rawAmount: '500.00', amount: '500.00', actualQty: '10 Kg', billedQty: '10 Kg', discountPercent: null, isDeemedPositive: false },
        { entryOrder: 2, stockItemName: 'Soap', rawStockItemName: 'Soap', rate: '20.00/Pcs', rawAmount: '200.00', amount: '200.00', actualQty: '10 Pcs', billedQty: '10 Pcs', discountPercent: null, isDeemedPositive: false },
      ],
    }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Rice')).toBeInTheDocument()
    const totalsRow = screen.getByText('Items total').closest('tr')!
    const cells = within(totalsRow).getAllByRole('cell')
    expect(cells[1]).toHaveTextContent('')
    expect(cells[2]).toHaveTextContent('')
  })

  it('omits the Items section entirely when there are no inventory entries (pure accounting vouchers)', async () => {
    vi.mocked(api.getVoucherDetail).mockResolvedValue(detail({ inventoryEntries: [] }))
    renderAt('/vouchers/4/55')

    expect(await screen.findByText('Ledger entries')).toBeInTheDocument()
    expect(screen.queryByText('Items')).not.toBeInTheDocument()
  })
})
