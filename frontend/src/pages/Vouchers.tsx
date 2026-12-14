import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, FileX, Loader2, Search } from 'lucide-react'
import {
  getVoucherExtractions, getVoucherExtractionDetail, getVouchers, postVoucherExtraction,
  type VoucherSummary,
} from '../lib/api'
import { formatAmount } from '../lib/format'
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import { useSessionState } from '../lib/viewState'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { StatusBadge, toneForStatus } from '../components/StatusBadge'

const PAGE_SIZE = 20

export function Vouchers() {
  const { selectedCompany } = useSelectedCompany()
  const queryClient = useQueryClient()
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [dateError, setDateError] = useState<string | null>(null)
  // Persisted per tab so returning from Voucher Detail keeps the extraction, filters and page.
  const [extractionId, setExtractionId] = useSessionState<number | null>('vouchers.extractionId', null)
  const [voucherType, setVoucherType] = useSessionState('vouchers.voucherType', '')
  const [searchDraft, setSearchDraft] = useSessionState('vouchers.searchDraft', '')
  const [search, setSearch] = useSessionState('vouchers.search', '')
  const [page, setPage] = useSessionState('vouchers.page', 0)

  // Clear the selection when the company actually changes, not on initial mount.
  const prevCompany = useRef(selectedCompany)
  useEffect(() => {
    if (prevCompany.current !== selectedCompany) {
      prevCompany.current = selectedCompany
      setExtractionId(null)
      setVoucherType('')
      setSearchDraft('')
      setSearch('')
      setPage(0)
    }
  }, [selectedCompany, setExtractionId, setVoucherType, setSearchDraft, setSearch, setPage])

  const extractions = useQuery({
    queryKey: ['voucher-extractions', selectedCompany],
    queryFn: () => getVoucherExtractions({ companyName: selectedCompany ?? undefined, limit: 20 }),
    enabled: selectedCompany !== null,
  })

  const extractionDetail = useQuery({
    queryKey: ['voucher-extraction', extractionId],
    queryFn: () => getVoucherExtractionDetail(extractionId!),
    enabled: extractionId !== null,
  })

  const vouchers = useQuery({
    queryKey: ['vouchers', selectedCompany, extractionId, voucherType, search, page],
    queryFn: () => getVouchers(extractionId!, {
      voucherType: voucherType || undefined,
      search: search || undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    enabled: extractionId !== null,
  })

  const extraction = useMutation({
    mutationFn: postVoucherExtraction,
    onSuccess: (result, request) => {
      if (request.companyName === selectedCompany) {
        setExtractionId(result.extractionId)
        setVoucherType('')
        setSearchDraft('')
        setSearch('')
        setPage(0)
      }
    },
    onSettled: (_result, _error, request) => {
      void queryClient.invalidateQueries({ queryKey: ['voucher-extractions', request.companyName] })
    },
  })

  function selectExtraction(id: number) {
    setExtractionId(id)
    setVoucherType('')
    setSearchDraft('')
    setSearch('')
    setPage(0)
  }

  function submitSearch(e: React.FormEvent) {
    e.preventDefault()
    setSearch(searchDraft.trim())
    setPage(0)
  }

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

  if (!selectedCompany) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
        <p className="flex items-start gap-1.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          No company selected — go to Tally Connection first.
        </p>
      </div>
    )
  }

  const total = vouchers.data?.total ?? 0
  const hasNextPage = (page + 1) * PAGE_SIZE < total

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">
        Extract vouchers here, or find vouchers automatically extracted with a Chart of Accounts
        snapshot for {selectedCompany}.
      </p>

      <form onSubmit={handleExtract} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Extract vouchers from Tally</h2>
          <p className="mt-1 text-xs text-slate-500">
            A new extraction is saved separately; previous extractions are not overwritten. TallyPrime must have only {selectedCompany} loaded.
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
            {extraction.isPending ? 'Extracting...' : 'Extract from Tally'}
          </button>
        </div>
        {dateError && <p role="alert" className="text-sm text-red-700">{dateError}</p>}
        {extraction.isError && (
          <p role="alert" className="text-sm text-red-700">
            {extraction.error instanceof Error ? extraction.error.message : 'Voucher extraction failed.'}
          </p>
        )}
        {extraction.data && (
          <p role="status" className={`text-sm ${extraction.data.outside > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
            Extraction #{extraction.data.extractionId} {extraction.data.status === 'NO_DATA' ? 'completed with no vouchers' : 'completed'}:
            {' '}{extraction.data.inRange} of {extraction.data.total} returned vouchers are within the requested dates.
            {extraction.data.outside > 0 && ` ${extraction.data.outside} outside the requested dates were retained and flagged.`}
          </p>
        )}
      </form>

      <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Select a voucher extraction</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Vouchers are browsed per extraction — the same voucher can appear in more than one
            extraction if periods overlap, so extractions are never merged into one list.
          </p>
        </div>

        {extractions.isLoading && (
          <div className="flex items-center gap-2 p-6 text-sm text-slate-400">
            <Loader2 className="size-4 animate-spin" />
            Loading extractions...
          </div>
        )}

        {extractions.isError && (
          <div className="flex items-center gap-2 p-4 text-sm text-red-700">
            <AlertTriangle className="size-4" />
            {extractions.error instanceof Error ? extractions.error.message : 'Failed to load extractions.'}
          </div>
        )}

        {extractions.data && extractions.data.extractions.length === 0 && (
          <p className="p-6 text-center text-sm text-slate-400">
            No voucher extractions found for {selectedCompany}. Use the form above to extract vouchers.
          </p>
        )}

        {extractions.data && extractions.data.extractions.length > 0 && (
          <ul className="divide-y divide-slate-100">
            {extractions.data.extractions.map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => selectExtraction(x.id)}
                  className={`flex w-full items-center justify-between px-4 py-2.5 text-left text-sm hover:bg-slate-50 ${
                    extractionId === x.id ? 'bg-slate-50' : ''
                  }`}
                >
                  <span>
                    <span className="font-medium text-slate-900">#{x.id}</span>{' '}
                    <span className="text-slate-500">{x.fromDate} to {x.toDate}</span>{' '}
                    {x.status === 'OK' || x.status === 'NO_DATA' ? (
                      <span className="text-slate-400">
                        — {x.voucherCount ?? 0} voucher{x.voucherCount === 1 ? '' : 's'}
                      </span>
                    ) : (
                      <span className="text-amber-600">
                        — {x.status === 'ERROR' ? 'extraction failed, no vouchers saved' : 'extraction never finished'}
                      </span>
                    )}
                  </span>
                  <StatusBadge label={x.status} tone={toneForStatus(x.status)} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {extractionId !== null && (
        <div className="space-y-4">
          {extractionDetail.data?.status === 'ERROR' && (
            <p className="flex items-start gap-1.5 rounded-md bg-red-50 p-2 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                <strong>Extraction #{extractionId} failed</strong> — no vouchers were saved from it.
                This does not mean there were no transactions in the requested period; it means
                Tally's response could not be processed.
                {extractionDetail.data.errorMessage && <> Error: {extractionDetail.data.errorMessage}</>}
              </span>
            </p>
          )}

          {extractionDetail.data?.status === 'NO_DATA' && (
            <p className="flex items-start gap-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              Extraction #{extractionId} completed but Tally returned no vouchers for this period.
            </p>
          )}

          {extractionDetail.data?.status === 'PENDING' && (
            <p className="flex items-start gap-1.5 rounded-md bg-slate-50 p-2 text-xs text-slate-600">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              Extraction #{extractionId} never finished — neither a success nor a failure was recorded.
            </p>
          )}

          {extractionDetail.data?.periodCheck === 'WIDER_THAN_REQUESTED' && (
            <p className="flex items-start gap-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              {extractionDetail.data.periodNote}
            </p>
          )}

          <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <label className="text-sm text-slate-600">
              Voucher type
              <select
                value={voucherType}
                onChange={(e) => { setVoucherType(e.target.value); setPage(0) }}
                className="mt-1 block rounded-md border border-slate-200 px-2 py-1 text-sm"
              >
                <option value="">All</option>
                {extractionDetail.data?.voucherTypes.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </label>

            <form onSubmit={submitSearch} className="flex items-end gap-2">
              <label className="text-sm text-slate-600">
                Search
                <input
                  type="text"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="Voucher #, ledger..."
                  className="mt-1 block w-56 rounded-md border border-slate-200 px-2 py-1 text-sm"
                />
              </label>
              <button
                type="submit"
                className="flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
              >
                <Search className="size-3.5" />
                Search
              </button>
            </form>
          </div>

          {vouchers.isLoading && (
            <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-400 shadow-sm">
              <Loader2 className="size-4 animate-spin" />
              Loading vouchers...
            </div>
          )}

          {vouchers.isError && (
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-6 text-sm text-red-700 shadow-sm">
              <AlertTriangle className="size-4" />
              {vouchers.error instanceof Error ? vouchers.error.message : 'Failed to load vouchers.'}
            </div>
          )}

          {vouchers.data && vouchers.data.vouchers.length === 0 && (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 shadow-sm">
              <FileX className="size-6" />
              No vouchers match these filters.
            </div>
          )}

          {vouchers.data && vouchers.data.vouchers.length > 0 && (
            <ResponsiveTable>
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Vch Type</th>
                  <th className="px-3 py-2">Vch No.</th>
                  <th className="px-3 py-2 text-center">Entries</th>
                  <th className="px-3 py-2 text-right">Debit</th>
                  <th className="px-3 py-2 text-right">Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vouchers.data.vouchers.map((v: VoucherSummary) => (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2">
                      <Link to={`/vouchers/${extractionId}/${v.id}`} className="font-medium text-slate-900 underline">
                        {v.voucherDate}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-slate-600">{v.voucherType}</td>
                    <td className="px-3 py-2 text-slate-600">
                      {v.voucherNumber ?? <span className="italic text-slate-300">Not stored</span>}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          v.entriesBalance ? 'bg-slate-100 text-slate-600' : 'bg-red-50 text-red-700'
                        }`}
                        title={v.entriesBalance ? 'Entries sum to zero' : "Entries don't sum to zero"}
                      >
                        {v.entryCount}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatAmount(v.debitTotal)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatAmount(v.creditTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}

          {vouchers.data && total > 0 && (
            <div className="flex items-center justify-between text-sm text-slate-500">
              <span>{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((p) => p - 1)}
                  className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!hasNextPage}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
