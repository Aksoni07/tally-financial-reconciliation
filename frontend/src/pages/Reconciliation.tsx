import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, Building2, CalendarDays, CheckCircle2, ChevronDown, ChevronRight, Database, ExternalLink, FileCheck2, HelpCircle, Info, Layers, Loader2, Play, Search, XCircle } from 'lucide-react'
import { getLedgerVouchers, getPnlLedgerVouchers, getSnapshots, postReconcile, type BsReconcileResponse, type PnlReconcileResponse, type ReconcileResponse, type ReportType, type SnapshotSummary } from '../lib/api'
import { formatAmount, formatIndianAmountWithSide, formatTallyDate, formatFetchedDate } from '../lib/format'

const dateRange = (from: string, to: string): string => `${formatTallyDate(from)} – ${formatTallyDate(to)}`
import { useSelectedCompany } from '../state/SelectedCompanyContext'
import { useSessionState } from '../lib/viewState'
import { ResponsiveTable } from '../components/ResponsiveTable'
import { StatusBadge, toneForStatus } from '../components/StatusBadge'

const STATUS_ICONS: Record<ReconcileResponse['status'], typeof CheckCircle2> = {
  CORROBORATED: CheckCircle2, DISCREPANCY: XCircle, INSUFFICIENT: HelpCircle,
}

// Display-only — "Corroborated" reads as jargon to a general user; the underlying status value
// (used throughout the backend, API contract and tests) is left exactly as it is.
const RECONCILE_STATUS_LABEL: Record<ReconcileResponse['status'], string> = {
  CORROBORATED: 'Matched', DISCREPANCY: 'Discrepancy', INSUFFICIENT: 'Insufficient',
}

const REPORT_LABEL: Record<ReportType, string> = {
  PROFIT_AND_LOSS: 'Profit & Loss',
  BALANCE_SHEET: 'Balance Sheet',
}

export function Reconciliation() {
  const { selectedCompany } = useSelectedCompany()
  const queryClient = useQueryClient()
  // Persisted per tab so returning from a voucher drill-down keeps the selection.
  const [reportType, setReportType] = useSessionState<ReportType>('recon.reportType', 'PROFIT_AND_LOSS')
  const [selectedId, setSelectedId] = useSessionState<number | null>('recon.selectedId', null)
  const [search, setSearch] = useSessionState('recon.search', '')
  const submittingRef = useRef(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const mutation = useMutation({
    mutationFn: postReconcile,
    // Cached by snapshot id so the result survives navigating to a voucher and back.
    onSuccess: (data, variables) => { queryClient.setQueryData(['reconcile-result', variables.snapshotId], data) },
    onSettled: () => { submittingRef.current = false; setIsSubmitting(false) },
  })
  // No GET endpoint for a reconciliation result; enabled:false just reads what the mutation cached.
  const cachedResult = useQuery<ReconcileResponse>({
    queryKey: ['reconcile-result', selectedId],
    queryFn: async () => { throw new Error('unreachable') },
    enabled: false, gcTime: Infinity, staleTime: Infinity,
  }).data
  const displayedResult = mutation.isError ? undefined : (mutation.data ?? cachedResult)

  // Reset selection only when the company actually changes, not on initial mount.
  const prevCompany = useRef(selectedCompany)
  useEffect(() => {
    if (prevCompany.current !== selectedCompany) {
      prevCompany.current = selectedCompany
      setSelectedId(null); setSearch('')
    }
  }, [selectedCompany, setSelectedId, setSearch])
  function switchReportType(next: ReportType) {
    if (next === reportType) return
    setReportType(next); setSelectedId(null); setSearch(''); mutation.reset()
  }

  const snapshots = useQuery({
    queryKey: ['snapshots', 'reconciliation-eligible', reportType, selectedCompany],
    queryFn: () => getSnapshots({ companyName: selectedCompany ?? undefined, reportType, status: 'OK', limit: 20 }),
    enabled: selectedCompany !== null,
  })
  const busy = isSubmitting || mutation.isPending
  const selected = snapshots.data?.snapshots.find((snapshot) => snapshot.id === selectedId) ?? null
  const reportLabel = REPORT_LABEL[reportType]
  const visibleSnapshots = useMemo(() => {
    const query = search.trim().toLowerCase()
    const all = snapshots.data?.snapshots ?? []
    if (!query) return all
    return all.filter((snapshot) => String(snapshot.id).includes(query) || snapshot.fromDate.toLowerCase().includes(query) ||
      snapshot.toDate.toLowerCase().includes(query) || snapshot.companyName.toLowerCase().includes(query) ||
      (snapshot.periodLabel ?? '').toLowerCase().includes(query))
  }, [search, snapshots.data?.snapshots])

  function selectSnapshot(id: number) { setSelectedId(id); mutation.reset() }
  function runReconciliation() {
    if (selectedId === null || submittingRef.current || mutation.isPending) return
    submittingRef.current = true
    setIsSubmitting(true)
    mutation.mutate({ snapshotId: selectedId })
  }

  return (
    <div className="max-w-7xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-[14.5px] text-slate-500">Match a stored snapshot&apos;s ledgers against this company&apos;s vouchers.</p>
      </header>

      <ReportTypeToggle value={reportType} onChange={switchReportType} />

      {!selectedCompany ? <NoCompanyState /> : (
        <>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(21rem,0.9fr)]">
            <SnapshotSelector companyName={selectedCompany} reportLabel={reportLabel} search={search} onSearchChange={setSearch}
              snapshots={visibleSnapshots} totalSnapshots={snapshots.data?.snapshots.length ?? 0} selectedId={selectedId}
              isLoading={snapshots.isLoading} error={snapshots.isError ? snapshots.error : null} onSelect={selectSnapshot} />
            <SelectedSnapshotCard selected={selected} reportLabel={reportLabel} busy={busy} onRun={runReconciliation} />
          </div>
          {mutation.isError && <ReconciliationError error={mutation.error} />}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 px-5 py-4"><h2 className="text-xl font-bold tracking-tight text-slate-950">Reconciliation results</h2></div>
            {displayedResult ? <ReconciliationResult result={displayedResult} /> : <ReadyState selected={selected} reportLabel={reportLabel} />}
          </section>
        </>
      )}
    </div>
  )
}

function ReportTypeToggle({ value, onChange }: { value: ReportType; onChange: (next: ReportType) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-sm font-semibold">
      {(['PROFIT_AND_LOSS', 'BALANCE_SHEET'] as const).map((type) => (
        <button key={type} type="button" onClick={() => onChange(type)} aria-pressed={value === type}
          className={['rounded-md px-4 py-1.5 transition', value === type ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'].join(' ')}>
          {REPORT_LABEL[type]}
        </button>
      ))}
    </div>
  )
}

function SnapshotSelector({ companyName, reportLabel, search, onSearchChange, snapshots, totalSnapshots, selectedId, isLoading, error, onSelect }: {
  companyName: string; reportLabel: string; search: string; onSearchChange: (value: string) => void; snapshots: SnapshotSummary[]; totalSnapshots: number
  selectedId: number | null; isLoading: boolean; error: unknown; onSelect: (id: number) => void
}) {
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
    <div className="border-b border-slate-200 px-5 py-4">
      <h2 className="text-[17px] font-bold tracking-tight text-slate-950">Select a {reportLabel} snapshot to reconcile</h2>
      <p className="mt-1 text-sm leading-5 text-slate-500">Only eligible OK snapshots for {companyName} are shown. Each needs ledger-level detail and voucher coverage for the same reporting period.</p>
    </div>
    <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
      <label className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
        <input value={search} onChange={(event) => onSearchChange(event.target.value)} placeholder="Search by snapshot ID or period..."
          className="w-full rounded-md border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-100" />
      </label>
      <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800"><CheckCircle2 className="size-3.5" />OK only</span>
    </div>
    {isLoading && <LoadingState label="Loading eligible snapshots..." />}
    {error !== null && <InlineError error={error} fallback="Failed to load snapshots." />}
    {!isLoading && !error && totalSnapshots === 0 && <EmptySnapshots reportLabel={reportLabel} />}
    {!isLoading && !error && totalSnapshots > 0 && snapshots.length === 0 && <p className="px-5 py-8 text-center text-sm text-slate-500">No snapshots match your search.</p>}
    {!isLoading && !error && snapshots.length > 0 && <ul className="divide-y divide-slate-100 px-2 py-1">
      {snapshots.map((snapshot) => {
        const active = selectedId === snapshot.id
        return <li key={snapshot.id}><button type="button" onClick={() => onSelect(snapshot.id)} aria-pressed={active}
          className={['grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm transition',
            active ? 'border-l-[3px] border-blue-600 bg-blue-50 pl-2.5' : 'border-l-[3px] border-transparent hover:bg-slate-50'].join(' ')}>
          <b className="text-slate-950">#{snapshot.id}</b><span className="truncate text-slate-600"><b className="font-medium text-slate-800">{snapshot.companyName}</b><span className="mx-2 text-slate-300">—</span>{dateRange(snapshot.fromDate, snapshot.toDate)}</span>
          <StatusBadge label={snapshot.status} tone={toneForStatus(snapshot.status)} />
          {active ? <CheckCircle2 className="size-5 text-blue-600" /> : <ChevronRight className="size-5 text-slate-400" />}
        </button></li>
      })}
    </ul>}
  </section>
}

function SelectedSnapshotCard({ selected, reportLabel, busy, onRun }: { selected: SnapshotSummary | null; reportLabel: string; busy: boolean; onRun: () => void }) {
  if (!selected) return <section className="flex min-h-64 flex-col justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center">
    <FileCheck2 className="mx-auto size-10 text-blue-300" /><h2 className="mt-4 text-lg font-bold text-slate-900">Choose a snapshot</h2>
    <p className="mt-1 text-sm leading-5 text-slate-500">Select an eligible {reportLabel} snapshot to review its details and start reconciliation.</p>
  </section>
  return <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
    <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
      <h2 className="text-[17px] font-bold tracking-tight text-slate-950">Selected snapshot #{selected.id}</h2>
      <Link to={`/reports/${selected.id}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 transition hover:text-blue-800">View snapshot <ExternalLink className="size-4" /></Link>
    </div>
    <dl className="divide-y divide-slate-200 px-5">
      <DetailRow icon={Building2} label="Company"><b className="text-slate-950">{selected.companyName}</b></DetailRow>
      <DetailRow icon={CalendarDays} label="Reporting period"><b className="text-slate-950">{dateRange(selected.fromDate, selected.toDate)}</b></DetailRow>
      <DetailRow icon={Database} label="Extraction status"><StatusBadge label={selected.status} tone={toneForStatus(selected.status)} /></DetailRow>
      <DetailRow icon={CalendarDays} label="Extracted at">{selected.fetchedAt ? formatFetchedDate(selected.fetchedAt) : '—'}</DetailRow>
    </dl>
    <div className="px-5 py-4"><button type="button" onClick={onRun} disabled={busy}
      className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-300 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60">
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}{busy ? 'Reconciling snapshot...' : 'Run reconciliation'}
    </button></div>
  </section>
}

function DetailRow({ icon: Icon, label, children }: { icon: typeof Building2; label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[1.1rem_minmax(7rem,0.8fr)_minmax(0,1.4fr)] items-center gap-3 py-3 text-sm">
    <Icon className="size-[18px] text-slate-400" /><dt className="text-slate-500">{label}</dt><dd className="text-right text-slate-700">{children}</dd>
  </div>
}

function ReadyState({ selected, reportLabel }: { selected: SnapshotSummary | null; reportLabel: string }) {
  return <div className="flex min-h-72 flex-col items-center justify-center px-6 py-10 text-center">
    <div className="relative flex size-24 items-center justify-center rounded-[28px] bg-blue-50"><FileCheck2 className="size-12 text-blue-400" /><CheckCircle2 className="absolute -bottom-1 -right-1 size-8 rounded-full bg-white p-0.5 text-blue-600" /></div>
    <h3 className="mt-5 text-2xl font-bold tracking-tight text-slate-950">Ready to reconcile</h3>
    <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">{selected ? `Run reconciliation to compare snapshot #${selected.id}'s ledgers with stored posting vouchers.` : `Select an eligible ${reportLabel} snapshot and run reconciliation to compare its ledgers with stored posting vouchers.`}</p>
    <p className="mt-5 inline-flex items-center gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-slate-600"><Info className="size-4 text-blue-600" />The reconciliation report will appear here after the run.</p>
  </div>
}

function ReconciliationResult({ result }: { result: ReconcileResponse }) {
  if (result.reportType === 'BALANCE_SHEET') return <BalanceSheetResult result={result} />
  return <PnlResult result={result} />
}

// ── Profit & Loss result ─────────────────────────────────────────────────────

function PnlResult({ result }: { result: PnlReconcileResponse }) {
  const Icon = STATUS_ICONS[result.status]
  return <div className="space-y-5 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
      <div className="flex items-center gap-3"><span className="flex size-10 items-center justify-center rounded-full bg-white shadow-sm"><Icon className="size-5 text-slate-600" /></span><div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Reconciliation status</p><StatusBadge label={RECONCILE_STATUS_LABEL[result.status] ?? result.status} tone={toneForStatus(result.status)} /></div></div>
      <p className="text-xs text-slate-500">Snapshot #{result.snapshotId} · {dateRange(result.fromDate, result.toDate)}</p>
    </div>
    {result.snapshotId !== result.requestedSnapshotId && <Notice tone="warning">You selected snapshot #{result.requestedSnapshotId}, but reconciliation reported snapshot <Link to={`/reports/${result.snapshotId}`} className="font-semibold underline">#{result.snapshotId}</Link> instead. Treat this result as invalid and report it.</Notice>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Voucher extraction" value={`#${result.voucherExtractionId}`} detail={`${result.vouchersUsed} posting voucher(s)`} />
      <Metric label="Ledgers matched" value={String(result.matched)} tone="success" />
      <Metric label="Blank on both sides" value={String(result.matchedEmpty)} />
      <Metric label="Ledgers differing" value={String(result.mismatched)} tone={result.mismatched > 0 ? 'error' : 'neutral'} />
    </div>
    <PnlWarnings result={result} />
    <div><div className="mb-3 flex items-center justify-between gap-3"><div><h3 className="text-base font-bold text-slate-950">Ledger comparison</h3><p className="mt-0.5 text-sm text-slate-500">Reported P&amp;L amounts compared with stored voucher sums.</p></div><span className="hidden items-center gap-1 text-xs font-medium text-slate-500 sm:inline-flex">Detailed results <ArrowRight className="size-3.5" /></span></div>
      {result.ledgers.length === 0 ? <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">No ledger lines were available to compare.</div> :
        <ResponsiveTable><thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Ledger</th><th className="px-4 py-3">Group(s)</th><th className="px-4 py-3 text-right">Opening</th><th className="px-4 py-3 text-right">Voucher sum</th><th className="px-4 py-3 text-right">Tally amount</th><th className="px-4 py-3 text-right">Entries</th><th className="px-4 py-3">Result</th></tr></thead>
          <tbody className="divide-y divide-slate-100 bg-white">{result.ledgers.map((ledger) => <PnlLedgerRow key={ledger.ledger} snapshotId={result.snapshotId} ledger={ledger} />)}</tbody>
        </ResponsiveTable>}
      <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500"><Info className="mt-0.5 size-3.5 shrink-0" />Expand a ledger to see the posting-voucher entries behind its voucher sum. For a shared name, every contributing entry across groups is listed, matching how the amounts are compared together.</p>
    </div>
  </div>
}

function PnlLedgerRow({ snapshotId, ledger }: { snapshotId: number; ledger: PnlReconcileResponse['ledgers'][number] }) {
  const [expanded, setExpanded] = useState(false)
  const expandable = ledger.entryCount > 0
  const vouchers = useQuery({
    queryKey: ['pnl-ledger-vouchers', snapshotId, ledger.ledger],
    queryFn: () => getPnlLedgerVouchers(snapshotId, ledger.ledger, { limit: 50 }),
    enabled: expanded && expandable,
  })
  const shared = ledger.parents.length > 1
  return <>
    <tr className={`transition ${expanded ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'}`}>
      <td className="px-4 py-3 font-medium text-slate-950">
        {expandable ? (
          <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 text-left hover:text-blue-700">
            {expanded ? <ChevronDown className="size-4 text-blue-600" /> : <ChevronRight className="size-4 text-slate-400" />}
            {ledger.ledger}
          </button>
        ) : <span className="inline-flex items-center gap-1.5 pl-[22px]">{ledger.ledger}</span>}
      </td>
      <td className="px-4 py-3 text-xs text-slate-500">{ledger.parents.join(', ')}{shared && <span className="ml-1 italic">(shared name — compared together)</span>}</td>
      <td className="px-4 py-3 text-right tabular-nums text-slate-700">{formatIndianAmountWithSide(ledger.openingBalance)}</td>
      <td className="px-4 py-3 text-right font-medium tabular-nums text-slate-900">{formatIndianAmountWithSide(ledger.voucherSum)}</td>
      <td className="px-4 py-3 text-right font-medium tabular-nums text-slate-900">{formatIndianAmountWithSide(ledger.tallyAmount)}</td>
      <td className="px-4 py-3 text-right tabular-nums text-slate-500">{ledger.entryCount}</td>
      <td className="px-4 py-3"><StatusBadge label={ledger.result.replace(/_/g, ' ').toLowerCase()} tone={toneForStatus(ledger.result)} /></td>
    </tr>
    {expanded && (
      <tr className="bg-slate-50/70">
        <td colSpan={7} className="px-4 py-3">
          <div className="pl-[22px]">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Posting-voucher entries behind the voucher sum{shared && ' (all groups sharing this name)'}</p>
            {vouchers.isLoading && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="size-4 animate-spin" />Loading vouchers...</p>}
            {vouchers.isError && <p className="flex items-center gap-2 text-sm text-red-700"><AlertTriangle className="size-4" />{vouchers.error instanceof Error ? vouchers.error.message : 'Failed to load vouchers.'}</p>}
            {vouchers.isSuccess && vouchers.data.entries.length === 0 && <p className="text-sm text-slate-500">No posting-voucher entries for this ledger in the period.</p>}
            {vouchers.isSuccess && vouchers.data.entries.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Vch Type</th><th className="px-3 py-2">Vch No.</th><th className="px-3 py-2 text-right">Entry amount</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {vouchers.data.entries.map((entry) => (
                      <tr key={`${entry.voucherId}:${entry.entryOrder}`} className="hover:bg-slate-50/80">
                        <td className="px-3 py-1.5 text-slate-700">{formatTallyDate(entry.voucherDate)}</td>
                        <td className="px-3 py-1.5 text-slate-700">{entry.voucherType}</td>
                        <td className="px-3 py-1.5 text-slate-500">
                          <Link to={`/vouchers/${entry.voucherExtractionId}/${entry.voucherId}`} className="text-blue-600 underline">{entry.voucherNumber ?? `#${entry.voucherId}`}</Link>
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-900">{formatIndianAmountWithSide(entry.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <tr><td className="px-3 py-2" colSpan={3}>Sum of listed entries</td><td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatIndianAmountWithSide(vouchers.data.totalAmount)}</td></tr>
                  </tfoot>
                </table>
                {vouchers.data.total > vouchers.data.entries.length && <p className="px-3 py-2 text-xs text-slate-400">Showing {vouchers.data.entries.length} of {vouchers.data.total} entries.</p>}
              </div>
            )}
          </div>
        </td>
      </tr>
    )}
  </>
}

function PnlWarnings({ result }: { result: PnlReconcileResponse }) {
  return <div className="space-y-2">
    {result.voucherPeriodCheck === 'WIDER_THAN_REQUESTED' && <Notice tone="info">The selected voucher extraction contains records outside this period; only vouchers dated inside the snapshot&apos;s period were used.</Notice>}
    {result.unknownTypeInRange > 0 && <Notice tone="warning">{result.unknownTypeInRange} voucher(s) in the range have an unknown type and were not summed.</Notice>}
    {result.unbalancedInRange > 0 && <Notice tone="warning">{result.unbalancedInRange} posting voucher(s) in the range do not balance (still summed).</Notice>}
    {result.parentDifferences.length > 0 &&<div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900"><p className="font-semibold">Tally&apos;s parent totals disagree with their children (reported, not corrected):</p><ul className="mt-1.5 list-inside list-disc space-y-1 text-xs leading-5">{result.parentDifferences.map((difference) => <li key={difference.parent}>&quot;{difference.parent}&quot;: Tally total {formatAmount(difference.parentAmount)}, children sum to {formatAmount(difference.childSum)} (difference {formatAmount(difference.difference)})</li>)}</ul></div>}
  </div>
}

// ── Balance Sheet result ─────────────────────────────────────────────────────

const BS_RESULT_LABEL: Record<string, string> = {
  MATCH: 'Match', DISCREPANCY: 'Discrepancy', RESERVED: 'Reserved', AMBIGUOUS: 'Ambiguous',
}

function BalanceSheetResult({ result }: { result: BsReconcileResponse }) {
  const Icon = STATUS_ICONS[result.status]
  const noSources = result.chartExtractionId === null || result.voucherExtractionId === null
  return <div className="space-y-5 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
      <div className="flex items-center gap-3"><span className="flex size-10 items-center justify-center rounded-full bg-white shadow-sm"><Icon className="size-5 text-slate-600" /></span><div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Reconciliation status</p><StatusBadge label={RECONCILE_STATUS_LABEL[result.status] ?? result.status} tone={toneForStatus(result.status)} /></div></div>
      <p className="text-xs text-slate-500">Snapshot #{result.snapshotId} · {dateRange(result.fromDate, result.toDate)}</p>
    </div>

    {result.snapshotId !== result.requestedSnapshotId && <Notice tone="warning">You selected snapshot #{result.requestedSnapshotId}, but reconciliation reported snapshot <Link to={`/reports/${result.snapshotId}`} className="font-semibold underline">#{result.snapshotId}</Link> instead. Treat this result as invalid and report it.</Notice>}

    {noSources ? (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-4 text-sm text-amber-900">
        <p className="flex items-start gap-2 font-semibold"><AlertTriangle className="mt-0.5 size-4 shrink-0" />Cannot reconcile this snapshot yet</p>
        <p className="mt-1 pl-6 leading-5">{result.note}</p>
      </div>
    ) : (
      <>
        <div className="grid gap-3 rounded-xl border border-blue-100 bg-blue-50/60 p-3 sm:grid-cols-2">
          <SourceCard label="Chart of Accounts extraction" value={`#${result.chartExtractionId}`} detail={`balances ${result.chartBalanceFromDate && result.chartBalanceToDate ? dateRange(result.chartBalanceFromDate, result.chartBalanceToDate) : '—'}${result.chartStatus === 'PARTIAL' ? ' · PARTIAL' : ''}`} />
          <SourceCard label="Voucher extraction" value={`#${result.voucherExtractionId}`} detail={`${result.vouchersUsed} posting voucher(s) in window`} />
        </div>

        <p className="flex items-start gap-1.5 text-xs text-slate-500">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          {result.chartBalanceFromDate === result.fromDate
            ? <span><b className="text-slate-700">Monthly window ({result.chartBalanceFromDate && result.chartBalanceToDate ? dateRange(result.chartBalanceFromDate, result.chartBalanceToDate) : '—'}).</b> In Tally, set the ledger&apos;s voucher date range to this month to match.</span>
            : <span><b className="text-slate-700">Financial-year-to-date window ({result.chartBalanceFromDate && result.chartBalanceToDate ? dateRange(result.chartBalanceFromDate, result.chartBalanceToDate) : '—'}).</b> Opening balance is as of {result.chartBalanceFromDate ? formatTallyDate(result.chartBalanceFromDate) : '—'}; in Tally, set the ledger&apos;s voucher date range to this full range to match.</span>}
        </p>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Ledgers matched" value={String(result.matched)} tone="success" />
          <Metric label="Discrepancies" value={String(result.discrepancies)} tone={result.discrepancies > 0 ? 'error' : 'neutral'} />
          <Metric label="Reserved (derived)" value={String(result.reserved)} />
          <Metric label="Ambiguous names" value={String(result.ambiguous)} />
        </div>

        <Notice tone="info">{result.note}</Notice>

        <div>
          <div className="mb-3"><h3 className="text-base font-bold text-slate-950">Ledger reconciliation</h3><p className="mt-0.5 text-sm text-slate-500">For each ledger: <b>opening + voucher sum = expected closing</b>, compared with Tally&apos;s closing balance. Expand a row to see the vouchers behind its sum.</p></div>
          {result.ledgers.length === 0 ? <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">No balance-carrying ledgers were available to compare.</div> :
            <ResponsiveTable>
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-3">Ledger</th>
                  <th className="px-3 py-3">Group</th>
                  <th className="px-3 py-3 text-right">Opening</th>
                  <th className="px-3 py-3 text-right">Voucher sum</th>
                  <th className="px-3 py-3 text-right">Expected closing</th>
                  <th className="px-3 py-3 text-right">Tally closing</th>
                  <th className="px-3 py-3">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {result.ledgers.map((ledger) => <BsLedgerRow key={`${ledger.ledger}:${ledger.chartLedgerId ?? 'x'}`} ledger={ledger} />)}
              </tbody>
            </ResponsiveTable>}
          <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500"><Info className="mt-0.5 size-3.5 shrink-0" />Inventory lines (Closing Stock) and group/sub-group totals are not individual ledgers, so they are not shown here and are not ledger-reconcilable.</p>
        </div>
      </>
    )}
  </div>
}

function BsLedgerRow({ ledger }: { ledger: BsReconcileResponse['ledgers'][number] }) {
  const [expanded, setExpanded] = useState(false)
  const expandable = ledger.chartLedgerId !== null
  const vouchers = useQuery({
    queryKey: ['ledger-vouchers', ledger.chartLedgerId],
    queryFn: () => getLedgerVouchers(ledger.chartLedgerId as number, { limit: 50 }),
    enabled: expanded && ledger.chartLedgerId !== null,
  })
  return <>
    <tr className={`transition ${expanded ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'}`}>
      <td className="px-3 py-2.5 font-medium text-slate-950">
        {expandable ? (
          <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 text-left hover:text-blue-700">
            {expanded ? <ChevronDown className="size-4 text-blue-600" /> : <ChevronRight className="size-4 text-slate-400" />}
            {ledger.ledger}
          </button>
        ) : <span className="inline-flex items-center gap-1.5 pl-[22px]">{ledger.ledger}</span>}
      </td>
      <td className="px-3 py-2.5 text-xs text-slate-500">{ledger.parentGroup ?? '—'}</td>
      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{formatIndianAmountWithSide(ledger.opening)}</td>
      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{formatIndianAmountWithSide(ledger.voucherSum)}<span className="ml-1 text-xs text-slate-400">({ledger.entryCount})</span></td>
      <td className="px-3 py-2.5 text-right font-medium tabular-nums text-slate-900">{formatIndianAmountWithSide(ledger.expectedClosing)}</td>
      <td className="px-3 py-2.5 text-right font-medium tabular-nums text-slate-900">{formatIndianAmountWithSide(ledger.tallyClosing)}</td>
      <td className="px-3 py-2.5"><StatusBadge label={BS_RESULT_LABEL[ledger.result] ?? ledger.result} tone={toneForStatus(ledger.result)} /></td>
    </tr>
    {ledger.note && (
      <tr className={expanded ? 'bg-blue-50/40' : ''}>
        <td colSpan={7} className="px-3 pb-2 pt-0 text-xs text-slate-500"><span className="pl-[22px]">{ledger.note}</span></td>
      </tr>
    )}
    {expanded && (
      <tr className="bg-slate-50/70">
        <td colSpan={7} className="px-3 py-3">
          <div className="pl-[22px]">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Posting vouchers behind the voucher sum</p>
            {vouchers.isLoading && <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="size-4 animate-spin" />Loading vouchers...</p>}
            {vouchers.isError && <p className="flex items-center gap-2 text-sm text-red-700"><AlertTriangle className="size-4" />{vouchers.error instanceof Error ? vouchers.error.message : 'Failed to load vouchers.'}</p>}
            {vouchers.isSuccess && vouchers.data.vouchers.length === 0 && <p className="text-sm text-slate-500">No vouchers are matched to this ledger in the period.</p>}
            {vouchers.isSuccess && vouchers.data.vouchers.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Vch Type</th><th className="px-3 py-2">Vch No.</th><th className="px-3 py-2 text-right">Entry amount</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {vouchers.data.vouchers.map((voucher) => (
                      <tr key={voucher.voucherId} className="hover:bg-slate-50/80">
                        <td className="px-3 py-1.5 text-slate-700">{formatTallyDate(voucher.voucherDate)}</td>
                        <td className="px-3 py-1.5 text-slate-700">{voucher.voucherType}</td>
                        <td className="px-3 py-1.5 text-slate-500">
                          <Link to={`/vouchers/${voucher.voucherExtractionId}/${voucher.voucherId}`} className="text-blue-600 underline">{voucher.voucherNumber ?? `#${voucher.voucherId}`}</Link>
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-900">{formatIndianAmountWithSide(voucher.entry.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {vouchers.data.total > vouchers.data.vouchers.length && <p className="px-3 py-2 text-xs text-slate-400">Showing {vouchers.data.vouchers.length} of {vouchers.data.total}.</p>}
              </div>
            )}
          </div>
        </td>
      </tr>
    )}
  </>
}

function SourceCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="flex items-center gap-3 rounded-lg border border-blue-100 bg-white px-3 py-2.5">
    <Layers className="size-5 shrink-0 text-blue-500" />
    <div><p className="text-xs font-medium text-slate-500">{label}</p><p className="text-sm font-bold text-slate-900">{value}<span className="ml-2 font-normal text-slate-500">{detail}</span></p></div>
  </div>
}

function Metric({ label, value, detail, tone = 'neutral' }: { label: string; value: string; detail?: string; tone?: 'success' | 'error' | 'neutral' }) {
  const colors = { success: 'border-emerald-100 bg-emerald-50/60', error: 'border-red-100 bg-red-50/60', neutral: 'border-slate-200 bg-white' }
  return <div className={`rounded-lg border p-3.5 ${colors[tone]}`}><p className="text-xs font-medium text-slate-500">{label}</p><p className="mt-1 text-xl font-bold tracking-tight text-slate-950">{value}</p>{detail && <p className="mt-0.5 text-xs text-slate-500">{detail}</p>}</div>
}

function Notice({ tone, children }: { tone: 'info' | 'warning' | 'neutral'; children: ReactNode }) {
  const styles = { info: 'border-blue-100 bg-blue-50/70 text-slate-700', warning: 'border-amber-200 bg-amber-50 text-amber-900', neutral: 'border-slate-200 bg-slate-50 text-slate-600' }
  return <p className={`flex items-start gap-2 rounded-lg border px-3.5 py-3 text-sm leading-5 ${styles[tone]}`}><Info className="mt-0.5 size-4 shrink-0" /><span>{children}</span></p>
}

function NoCompanyState() { return <section className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center shadow-sm"><Building2 className="mx-auto size-9 text-slate-300" /><h2 className="mt-3 text-lg font-bold text-slate-900">Choose a company to continue</h2><p className="mt-1 text-sm text-slate-500">Select a company on Tally Connection first, then return to reconcile its snapshots.</p></section> }
function EmptySnapshots({ reportLabel }: { reportLabel: string }) { return <div className="px-6 py-10 text-center"><Database className="mx-auto size-8 text-slate-300" /><p className="mt-3 text-sm font-semibold text-slate-700">No OK {reportLabel} snapshots found</p><p className="mt-1 text-sm text-slate-500">Extract a {reportLabel} report with detail first, then return here to reconcile it.</p></div> }
function LoadingState({ label }: { label: string }) { return <div className="flex items-center justify-center gap-2 px-6 py-10 text-sm text-slate-500"><Loader2 className="size-4 animate-spin" />{label}</div> }
function InlineError({ error, fallback }: { error: unknown; fallback: string }) { return <div className="m-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertTriangle className="mt-0.5 size-4 shrink-0" /><span>{error instanceof Error ? error.message : fallback}</span></div> }
function ReconciliationError({ error }: { error: unknown }) { return <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-800 shadow-sm"><p className="flex items-start gap-2 font-semibold"><AlertTriangle className="mt-0.5 size-4 shrink-0" />Reconciliation request failed</p><p className="mt-1 pl-6">{error instanceof Error ? error.message : 'Unknown error.'}</p></div> }
