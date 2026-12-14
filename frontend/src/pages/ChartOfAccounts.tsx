import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ChevronRight, Layers, Loader2 } from 'lucide-react'
import {
  getChartExtractions,
  getChartExtractionDetail,
  getChartTree,
  postChartExtraction,
  type ChartExtractionSummary,
} from '../lib/api'
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import { useSessionState } from '../lib/viewState'
import { StatusBadge, toneForStatus } from '../components/StatusBadge'
import { ReportTree } from '../components/ReportTree'
import { buildChartTreeNodes, buildUnplacedNodes, buildOpeningBalanceById, parseLedgerNodeId } from '../lib/chartTree'
import { formatAmount, formatTimestamp } from '../lib/format'
import type { ReportTreeNode } from '../lib/reportTree'

// Shared column widths for the extraction list header and its rows, so they always line up.
const EXTRACTION_ROW_COLS = 'grid-cols-[5rem_1fr_7rem_9rem_11rem_2rem]'
// Rows per page, so the list never needs its own inner scrollbar.
const EXTRACTION_PAGE_SIZE = 5

/** Chart of Accounts Explorer — /chart-of-accounts. No extraction is auto-selected; `selectedId` starts null and is only set by a user click or an explicit `?extraction=` deep link from Ledger Detail. */
export function ChartOfAccounts() {
  const { selectedCompany } = useSelectedCompany()
  const queryClient = useQueryClient()
  const [searchParams] = useSearchParams()
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [dateError, setDateError] = useState<string | null>(null)
  const deepLinkedId = (() => {
    const v = Number(searchParams.get('extraction'))
    return Number.isInteger(v) && v > 0 ? v : null
  })()
  // Persisted for the tab session so returning to this page (e.g. via Back) reopens the same extraction.
  const [selectedId, setSelectedId] = useSessionState<number | null>('chart.selectedId', null)
  const [page, setPage] = useState(0)

  // An explicit ?extraction=<id> deep link (e.g. the Back link from Ledger
  // Detail) always wins over the restored session selection.
  useEffect(() => {
    if (deepLinkedId !== null) setSelectedId(deepLinkedId)
  }, [deepLinkedId, setSelectedId])

  // Reset the selection only when the company genuinely changes — never on the
  // initial mount, so a remount keeps whatever extraction was open.
  const prevCompany = useRef(selectedCompany)
  useEffect(() => {
    if (prevCompany.current !== selectedCompany) {
      prevCompany.current = selectedCompany
      setSelectedId(null)
      setPage(0)
    }
  }, [selectedCompany, setSelectedId])

  const extractions = useQuery({
    queryKey: ['chart-extractions', selectedCompany],
    queryFn: () => getChartExtractions({ companyName: selectedCompany!, limit: 20 }),
    enabled: !!selectedCompany,
  })

  // Jump to whichever page holds the selected extraction (e.g. a restored session
  // selection or a deep link), so opening it never requires hunting across pages.
  useEffect(() => {
    if (!extractions.data || selectedId === null) return
    const idx = extractions.data.extractions.findIndex((item) => item.id === selectedId)
    if (idx === -1) return
    setPage(Math.floor(idx / EXTRACTION_PAGE_SIZE))
  }, [extractions.data, selectedId])

  const extraction = useMutation({
    mutationFn: postChartExtraction,
    onSuccess: (result, request) => {
      void queryClient.invalidateQueries({ queryKey: ['chart-extractions', request.companyName] })
      void queryClient.invalidateQueries({ queryKey: ['voucher-extractions', request.companyName] })
      void queryClient.invalidateQueries({ queryKey: ['chart-ledger-vouchers'] })
      if (request.companyName === selectedCompany) setSelectedId(result.extractionId)
    },
  })

  function handleExtract(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedCompany) return
    if (!fromDate || !toDate) {
      setDateError('Choose a start and end date.')
      return
    }
    if (fromDate > toDate) {
      setDateError('Start date must not be after the end date.')
      return
    }
    setDateError(null)
    extraction.mutate({ companyName: selectedCompany, fromDate, toDate })
  }

  return (
    <div className="max-w-5xl space-y-4">
      <p className="text-sm text-slate-500">
        Browse a stored chart-of-accounts extraction: Groups → Subgroups → Ledgers, with opening and
        closing balances where available.
      </p>

      {!selectedCompany && (
        <p className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
          Select a company on Tally Connection first.
        </p>
      )}

      {selectedCompany && (
        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <form onSubmit={handleExtract} className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Extract a new Chart of Accounts</h2>
              <p className="mt-1 text-xs text-slate-500">
                Fetches groups, ledgers, and balances, then extracts vouchers for the same dates and matches them to this chart.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm text-slate-600">
                Start date
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="mt-1 block rounded-md border border-slate-300 px-2.5 py-2 text-sm"
                  required
                />
              </label>
              <label className="text-sm text-slate-600">
                End date
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="mt-1 block rounded-md border border-slate-300 px-2.5 py-2 text-sm"
                  required
                />
              </label>
              <button
                type="submit"
                disabled={extraction.isPending}
                className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {extraction.isPending && <Loader2 className="size-4 animate-spin" />}
                {extraction.isPending ? 'Extracting and matching...' : 'Extract chart and vouchers'}
              </button>
            </div>
            {dateError && <p role="alert" className="text-sm text-red-700">{dateError}</p>}
            {extraction.isError && (
              <p role="alert" className="text-sm text-red-700">
                {extraction.error instanceof Error ? extraction.error.message : 'Chart extraction failed.'}
              </p>
            )}
            {extraction.data && (
              <div
                role="status"
                className={`space-y-1 text-sm ${extraction.data.status === 'PARTIAL' ? 'text-amber-800' : 'text-emerald-700'}`}
              >
                <p>
                  Chart extraction #{extraction.data.extractionId} {extraction.data.status.toLowerCase()}: {extraction.data.groupCount} groups,
                  {' '}{extraction.data.ledgerCount} {extraction.data.ledgerCount === 1 ? 'ledger' : 'ledgers'}
                  {extraction.data.issueCount > 0 ? `, ${extraction.data.issueCount} integrity issue(s)` : ''}.
                </p>
                {extraction.data.voucherMatching?.status === 'COMPLETED' && (
                  <>
                    <p>
                      Voucher extraction #{extraction.data.voucherMatching.voucherExtractionId} saved. Saved vouchers in this date range were checked against chart #{extraction.data.extractionId}:
                      {' '}{extraction.data.voucherMatching.totalEntries} entries, {extraction.data.voucherMatching.matched} matched,
                      {' '}{extraction.data.voucherMatching.ambiguous} ambiguous, {extraction.data.voucherMatching.unmatched} unmatched.
                    </p>
                    {extraction.data.voucherMatching.periodCheck === 'WIDER_THAN_REQUESTED' && (
                      <p className="text-amber-800">{extraction.data.voucherMatching.periodNote}</p>
                    )}
                  </>
                )}
                {extraction.data.voucherMatching?.status === 'SKIPPED' && (
                  <p>{extraction.data.voucherMatching.message}</p>
                )}
                {extraction.data.voucherMatching?.status === 'FAILED' && (
                  <p className="text-red-700">
                    Chart extraction succeeded, but automatic voucher extraction/matching failed:
                    {' '}{extraction.data.voucherMatching.message}
                  </p>
                )}
              </div>
            )}
          </form>

          <div className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Select a chart extraction for {selectedCompany}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Existing extractions are never selected automatically. A new extraction you start above
              opens here when it finishes.
            </p>
          </div>

          {extractions.isLoading && (
            <div className="flex items-center gap-2 p-6 text-sm text-slate-400">
              <Loader2 className="size-4 animate-spin" />
              Loading chart extractions...
            </div>
          )}

          {extractions.isError && (
            <div className="flex items-center gap-2 p-4 text-sm text-red-700">
              <AlertTriangle className="size-4" />
              {extractions.error instanceof Error ? extractions.error.message : 'Failed to load chart extractions.'}
            </div>
          )}

          {extractions.data && extractions.data.extractions.length === 0 && (
            <p className="p-6 text-center text-sm text-slate-400">
              No chart-of-accounts extractions found for {selectedCompany} yet.
            </p>
          )}

          {extractions.data && extractions.data.extractions.length > 0 && (() => {
            const all = extractions.data!.extractions
            const totalPages = Math.max(1, Math.ceil(all.length / EXTRACTION_PAGE_SIZE))
            const pageItems = all.slice(page * EXTRACTION_PAGE_SIZE, page * EXTRACTION_PAGE_SIZE + EXTRACTION_PAGE_SIZE)
            return (
              <div>
                <div className={`grid ${EXTRACTION_ROW_COLS} gap-4 border-b border-slate-100 bg-slate-50 px-4 py-2 text-xs font-medium uppercase tracking-wide text-slate-400`}>
                  <span>ID</span>
                  <span>Balances as of</span>
                  <span>Status</span>
                  <span>Integrity</span>
                  <span>Fetched at</span>
                  <span />
                </div>
                <ul className="divide-y divide-slate-100">
                  {pageItems.map((e: ChartExtractionSummary) => {
                    const isOpen = selectedId === e.id
                    return (
                      <li key={e.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(isOpen ? null : e.id)}
                          aria-expanded={isOpen}
                          className={`grid w-full ${EXTRACTION_ROW_COLS} items-center gap-4 px-4 py-3 text-left text-sm transition-colors hover:bg-slate-50 ${
                            isOpen ? 'bg-slate-50' : ''
                          }`}
                        >
                          <span className="w-fit rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                            #{e.id}
                          </span>
                          <span className="truncate font-medium text-slate-900">
                            {e.balanceToDate ? `Balances as of ${e.balanceToDate}` : 'Groups only (no ledger balances)'}
                          </span>
                          <span>
                            <StatusBadge label={e.status} tone={toneForStatus(e.status)} />
                          </span>
                          <span>
                            {e.integrityIssueCount > 0 ? (
                              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                                {e.integrityIssueCount} issue(s)
                              </span>
                            ) : (
                              <span className="text-xs text-slate-300">—</span>
                            )}
                          </span>
                          <span className="text-xs text-slate-400">{formatTimestamp(e.fetchedAt)}</span>
                          <span className="justify-self-end">
                            <ChevronRight
                              className={`size-4 text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                              aria-hidden="true"
                            />
                          </span>
                        </button>

                        {isOpen && <ExtractionAccordionPanel extractionId={e.id} />}
                      </li>
                    )
                  })}
                </ul>
                {totalPages > 1 && (
                  <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      disabled={page === 0}
                      className="rounded-md px-2 py-1 font-medium hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <span>Page {page + 1} of {totalPages}</span>
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                      disabled={page >= totalPages - 1}
                      className="rounded-md px-2 py-1 font-medium hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            )
          })()}
        </div>
      )}
    </div>
  )
}

/** Inline detail + hierarchy for one expanded extraction row — fetched only while that row is open. */
function ExtractionAccordionPanel({ extractionId }: { extractionId: number }) {
  const detail = useQuery({
    queryKey: ['chart-extraction-detail', extractionId],
    queryFn: () => getChartExtractionDetail(extractionId),
  })

  const tree = useQuery({
    queryKey: ['chart-extraction-tree', extractionId],
    queryFn: () => getChartTree(extractionId),
  })

  return (
    <div className="space-y-4 border-t border-slate-100 bg-slate-50/60 p-4">
      {detail.isLoading && (
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading extraction detail...
        </div>
      )}

      {detail.isError && (
        <div className="flex items-center gap-2 text-sm text-red-700">
          <AlertTriangle className="size-4" />
          {detail.error instanceof Error ? detail.error.message : 'Failed to load this extraction.'}
        </div>
      )}

      {detail.data && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-slate-400">Extraction ID</dt>
            <dd className="font-medium text-slate-900">#{detail.data.id}</dd>
            <dt className="text-slate-400">Company</dt>
            <dd>{detail.data.companyName}</dd>
            <dt className="text-slate-400">Balance date</dt>
            <dd>{detail.data.balanceToDate ?? 'n/a (groups only)'}</dd>
            <dt className="text-slate-400">Fetched at</dt>
            <dd>{detail.data.fetchedAt}</dd>
            <dt className="text-slate-400">Groups / Ledgers</dt>
            <dd>{detail.data.groupCount ?? '—'} / {detail.data.ledgerCount ?? '—'}</dd>
            <dt className="text-slate-400">Status</dt>
            <dd><StatusBadge label={detail.data.status} tone={toneForStatus(detail.data.status)} /></dd>
          </dl>

          {detail.data.status === 'PARTIAL' && (
            <p className="mt-3 flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              This extraction has {detail.data.integrityIssueCount} recorded integrity issue(s) (e.g. a group
              whose parent name could not be resolved, or a name collision). Every group/ledger Tally sent is
              still stored and shown below — nothing was dropped because of this.
            </p>
          )}

          {detail.data.status === 'ERROR' && (
            <p className="mt-3 flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              This extraction failed — no groups or ledgers are stored for it.
            </p>
          )}
        </div>
      )}

      {tree.isLoading && (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400">
          <Loader2 className="size-4 animate-spin" />
          Loading hierarchy...
        </div>
      )}

      {tree.isError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertTriangle className="size-4" />
          {tree.error instanceof Error ? tree.error.message : 'Failed to load this hierarchy.'}
        </div>
      )}

      {tree.data && <ChartTreeSection tree={tree.data} />}
    </div>
  )
}

function ChartTreeSection({ tree }: { tree: Parameters<typeof buildChartTreeNodes>[0] }) {
  const navigate = useNavigate()
  const nodes = buildChartTreeNodes(tree)
  const unplaced = buildUnplacedNodes(tree)
  const openingById = buildOpeningBalanceById(tree)

  function handleLeafClick(node: ReportTreeNode) {
    const ledgerId = parseLedgerNodeId(node.id)
    if (ledgerId !== null) navigate(`/chart-of-accounts/ledgers/${ledgerId}`)
  }

  const renderNote = (node: ReportTreeNode) => {
    if (node.kind !== 'ledger') return null
    const opening = openingById.get(node.id)
    if (opening === undefined) return null
    return (
      <p className="mt-0.5 text-xs font-normal text-slate-400">
        Opening balance: {formatAmount(opening)}
      </p>
    )
  }

  return (
    <div className="space-y-4">
      {nodes.length > 0 && (
        <ReportTree nodes={nodes} renderNote={renderNote} onLeafClick={handleLeafClick} amountHeading="Closing balance" />
      )}

      {unplaced.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-amber-800">
            <AlertTriangle className="size-4" />
            {unplaced.length} group/ledger record(s) could not be placed under a parent
          </h3>
          <p className="mt-1 text-xs text-amber-800">
            These have a missing or cyclic parent reference and are shown here, unchanged, rather than being
            silently dropped or guessed into a parent they didn't actually have.
          </p>
          <div className="mt-3">
            <ReportTree nodes={unplaced} renderNote={renderNote} onLeafClick={handleLeafClick} amountHeading="Closing balance" />
          </div>
        </div>
      )}

      {nodes.length === 0 && unplaced.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-400">
          <Layers className="size-6 text-slate-300" />
          This extraction has no stored groups or ledgers.
        </div>
      )}
    </div>
  )
}
