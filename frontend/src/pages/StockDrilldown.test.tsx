import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ReactNode } from 'react'
import { StockDrilldown } from './StockDrilldown'
import * as api from '../lib/api'
import type { SnapshotStockDrilldown, StockItemRow } from '../lib/api'

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof api>('../lib/api')
  return {
    ...actual,
    getSnapshotStockDrilldown: vi.fn(),
    postStockExtraction: vi.fn(),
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
      <Route path="/reports/:snapshotId/stock/:direction" element={<StockDrilldown />} />
    </Routes>,
    { wrapper },
  )
}

function item(overrides: Partial<StockItemRow> = {}): StockItemRow {
  return {
    id: 1, guid: 'g-1', name: '50-50 Biscuits', parentStockGroupName: 'Biscuits and Wafers',
    baseUnits: 'Pcs', rawOpeningQty: '500 Pcs', openingValue: '-8500.00',
    rawClosingQty: '1205 Pcs', closingValue: '-12276.29',
    ...overrides,
  }
}

function drilldown(overrides: Partial<SnapshotStockDrilldown> = {}): SnapshotStockDrilldown {
  return {
    companyName: 'Venkateshwara Traders', fromDate: '2020-04-01', toDate: '2020-10-02',
    stockExtractionId: 1, items: [item()],
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(api.getSnapshotStockDrilldown).mockReset()
  vi.mocked(api.postStockExtraction).mockReset()
})

describe('StockDrilldown', () => {
  it('shows a loading state, then the company/period header once data arrives', async () => {
    vi.mocked(api.getSnapshotStockDrilldown).mockResolvedValue(drilldown())
    renderAt('/reports/57/stock/closing')

    expect(await screen.findByText('Closing Stock')).toBeInTheDocument()
    expect(screen.getByText('Venkateshwara Traders')).toBeInTheDocument()
  })

  it('an invalid direction param shows an error instead of calling the API', async () => {
    renderAt('/reports/57/stock/sideways')
    expect(await screen.findByText(/Invalid stock drill-down link/)).toBeInTheDocument()
    expect(api.getSnapshotStockDrilldown).not.toHaveBeenCalled()
  })

  it('no stock extraction yet: shows the empty state, never a table', async () => {
    vi.mocked(api.getSnapshotStockDrilldown).mockResolvedValue(drilldown({ stockExtractionId: null, items: null }))
    renderAt('/reports/57/stock/closing')

    expect(await screen.findByText(/No stock item extraction is linked/)).toBeInTheDocument()
    expect(screen.queryByText('Grand Total')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Extract stock items now/ })).toBeInTheDocument()
  })

  it('clicking "Extract stock items now" posts the extraction and then shows the refreshed items', async () => {
    vi.mocked(api.getSnapshotStockDrilldown)
      .mockResolvedValueOnce(drilldown({ stockExtractionId: null, items: null }))
      .mockResolvedValueOnce(drilldown())
    vi.mocked(api.postStockExtraction).mockResolvedValue({ extractionId: 1, status: 'OK', itemCount: 1 })
    const user = userEvent.setup()
    renderAt('/reports/57/stock/closing')

    await user.click(await screen.findByRole('button', { name: /Extract stock items now/ }))

    // react-query's mutationFn is invoked with a second (context) argument — check the variables only.
    expect(vi.mocked(api.postStockExtraction).mock.calls[0][0]).toEqual({
      companyName: 'Venkateshwara Traders', fromDate: '2020-04-01', toDate: '2020-10-02',
    })
    expect(await screen.findByText('50-50 Biscuits')).toBeInTheDocument()
  })

  it('closing direction: shows the closing qty/value, Grand Total split by Debit/Credit', async () => {
    vi.mocked(api.getSnapshotStockDrilldown).mockResolvedValue(drilldown({
      items: [
        item({ id: 1, name: 'Negative Item', closingValue: '-12276.29', rawClosingQty: '1205 Pcs' }),
        item({ id: 2, name: 'Positive Item', closingValue: '2940.00', rawClosingQty: '-147 Pcs' }),
      ],
    }))
    renderAt('/reports/57/stock/closing')

    await screen.findByText('Negative Item')
    const negativeRow = screen.getByText('Negative Item').closest('tr')!
    expect(within(negativeRow).getByText('1205 Pcs')).toBeInTheDocument()
    expect(within(negativeRow).getByText('12,276.29')).toBeInTheDocument()

    const positiveRow = screen.getByText('Positive Item').closest('tr')!
    expect(within(positiveRow).getByText('-147 Pcs')).toBeInTheDocument()
    expect(within(positiveRow).getByText('2,940.00')).toBeInTheDocument()

    // Debit = 12276.29 (Negative Item), Credit = 2940.00 (Positive Item) — never netted together.
    const grandTotalRow = screen.getByText('Grand Total').closest('tr')!
    expect(within(grandTotalRow).getByText('12,276.29')).toBeInTheDocument()
    expect(within(grandTotalRow).getByText('2,940.00')).toBeInTheDocument()
  })

  it('opening direction: reads the opening qty/value column, not the closing one', async () => {
    vi.mocked(api.getSnapshotStockDrilldown).mockResolvedValue(drilldown({
      items: [item({ rawOpeningQty: '500 Pcs', openingValue: '-8500.00', rawClosingQty: '9999 Pcs', closingValue: '-1.00' })],
    }))
    renderAt('/reports/57/stock/opening')

    expect(await screen.findByText('Opening Stock')).toBeInTheDocument()
    const row = (await screen.findByText('500 Pcs')).closest('tr')!
    expect(within(row).getByText('8,500.00')).toBeInTheDocument()
    expect(screen.queryByText('9999 Pcs')).not.toBeInTheDocument()
  })

  it('a stock item with no value for the requested direction renders a blank amount, not zero', async () => {
    vi.mocked(api.getSnapshotStockDrilldown).mockResolvedValue(drilldown({
      items: [item({ openingValue: null, rawOpeningQty: null })],
    }))
    renderAt('/reports/57/stock/opening')

    await screen.findByText('50-50 Biscuits')
    const row = screen.getByText('50-50 Biscuits').closest('tr')!
    expect(within(row).queryByText('0.00')).not.toBeInTheDocument()
  })

  it('more than one page of items: shows only the first 25 (alphabetical), with a working Next/Previous', async () => {
    // Zero-padded numbers sort the same alphabetically as numerically — avoids any ambiguity
    // about where the A-Z alphabet runs out or how punctuation sorts.
    const thirty = Array.from({ length: 30 }, (_, n) => {
      const label = String(n + 1).padStart(2, '0')
      return item({ id: n + 1, name: `Item ${label}`, closingValue: '-1.00', rawClosingQty: '1 Pcs' })
    })
    vi.mocked(api.getSnapshotStockDrilldown).mockResolvedValue(drilldown({ items: thirty }))
    const user = userEvent.setup()
    renderAt('/reports/57/stock/closing')

    expect(await screen.findByText('Item 01')).toBeInTheDocument()
    expect(screen.getByText('Item 25')).toBeInTheDocument()
    expect(screen.queryByText('Item 26')).not.toBeInTheDocument() // page 2 only
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()

    // Grand Total covers all 30 items (30 x 1.00 = 30.00), not just the first page's 25.
    const grandTotalRow = screen.getByText('Grand Total').closest('tr')!
    expect(within(grandTotalRow).getByText('30.00')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Next' }))

    expect(await screen.findByText('Item 30')).toBeInTheDocument()
    expect(screen.queryByText('Item 01')).not.toBeInTheDocument()
    expect(screen.getByText('26–30 of 30')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })
})
