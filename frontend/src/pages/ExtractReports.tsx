import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  CircleCheck,
  Database,
  Info,
  Link2,
  Loader2,
  Scale,
  Settings2,
  ShieldCheck,
} from 'lucide-react'
import {
  postExtract,
  isDuplicateWarning,
  type ExtractPeriodInput,
  type ExtractRequest,
  type ExtractResponse,
  type DuplicateWarningResponse,
  type ReportType,
} from '../lib/api'
import { useSelectedCompany } from '../state/SelectedCompanyContext'

type PeriodMode = 'this-month' | 'last-month' | 'custom'

function todayIso(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const DISPLAY_DATE = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

function balanceSheetPresetDate(mode: 'this-month' | 'last-month', now = new Date()): string {
  const date = mode === 'this-month'
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
    : new Date(now.getFullYear(), now.getMonth(), 0)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

// Preview only — the backend computes the actual dates from its own clock at request time.
function presetRangeLabel(mode: 'this-month' | 'last-month'): string {
  const now = new Date()
  const monthOffset = mode === 'this-month' ? 0 : -1
  const first = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1)
  const last = new Date(now.getFullYear(), now.getMonth() + monthOffset + 1, 0)
  return `${DISPLAY_DATE.format(first)} — ${DISPLAY_DATE.format(last)}`
}

// Timings below are calibrated from live profiling of the real pipeline (chart ~0.4-0.7s,
// vouchers ~3.5-6s dominated by the Tally fetch + XML parse, matching ~0.5-2s, report ~0.2s) — an
// approximation to make the checklist feel accurate, not a guarantee; the real result always wins
// as soon as it arrives, and the final entry is a standing reassurance for slower/larger periods.
interface ProgressStage {
  label: string
  atMs: number
}

function stagesFor(reportType: ReportType): ProgressStage[] {
  const chartStage = { label: 'Extracting the Chart of Accounts', atMs: reportType === 'BALANCE_SHEET' ? 650 : 300 }
  return [
    { label: 'Confirming the company in TallyPrime', atMs: 0 },
    ...(reportType === 'BALANCE_SHEET'
      ? [{ label: 'Loading Balance Sheet financial-year dates', atMs: 300 }]
      : []),
    chartStage,
    { label: 'Extracting vouchers for the period', atMs: 1000 },
    { label: 'Matching voucher entries to the chart', atMs: 4300 },
    { label: 'Compiling the report snapshot', atMs: 5000 },
    { label: 'Still working — larger periods can take a little longer', atMs: 6500 },
  ]
}

/** Advances through `stages` on a wall-clock timer while `active`; resets to the first stage as
 *  soon as it isn't (so the next extraction starts the checklist over, not mid-way through). */
function useStagedProgress(active: boolean, reportType: ReportType): { index: number; stages: ProgressStage[] } {
  const stages = useMemo(() => stagesFor(reportType), [reportType])
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (!active) {
      setIndex(0)
      return
    }
    const timers = stages.map((stage, i) => setTimeout(() => setIndex(i), stage.atMs))
    return () => { timers.forEach(clearTimeout) }
  }, [active, stages])

  return { index, stages }
}

function ExtractionProgress({ reportType }: { reportType: ReportType }) {
  const { index, stages } = useStagedProgress(true, reportType)
  const checklist = stages.slice(0, -1)
  const onFallback = index === stages.length - 1

  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-blue-900">
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
        {onFallback ? stages[index].label : `${stages[index].label}…`}
      </p>
      <ul className="mt-3 space-y-1.5">
        {checklist.map((stage, i) => (
          <li key={stage.label} className="flex items-center gap-2 text-xs">
            {i < index ? (
              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
            ) : i === index ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-blue-600" aria-hidden="true" />
            ) : (
              <span className="size-3.5 shrink-0 rounded-full border border-slate-300" aria-hidden="true" />
            )}
            <span className={i <= index ? 'text-slate-700' : 'text-slate-400'}>{stage.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ExtractionResultSkeleton() {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm" aria-hidden="true">
      <div className="h-4 w-44 animate-pulse rounded bg-slate-200" />
      <div className="mt-4 space-y-2">
        <div className="h-3 w-56 animate-pulse rounded bg-slate-100" />
        <div className="h-3 w-48 animate-pulse rounded bg-slate-100" />
        <div className="h-3 w-40 animate-pulse rounded bg-slate-100" />
        <div className="h-3 w-52 animate-pulse rounded bg-slate-100" />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="h-16 animate-pulse rounded-md bg-slate-100" />
        <div className="h-16 animate-pulse rounded-md bg-slate-100" />
      </div>
      <div className="mt-4 h-20 animate-pulse rounded-md bg-slate-100" />
    </div>
  )
}

function buildPeriodInput(
  reportType: ReportType,
  mode: PeriodMode,
  customFrom: string,
  customTo: string,
  customAsOf: string,
): { ok: true; period: ExtractPeriodInput } | { ok: false; message: string } {
  if (reportType === 'BALANCE_SHEET') {
    const asOfDate = mode === 'custom' ? customAsOf : balanceSheetPresetDate(mode)
    if (!asOfDate) return { ok: false, message: 'Pick an as-of date.' }
    return { ok: true, period: { preset: 'custom', asOfDate } }
  }

  if (mode === 'this-month') return { ok: true, period: { preset: 'this-month' } }
  if (mode === 'last-month') return { ok: true, period: { preset: 'last-month' } }

  if (!customFrom || !customTo) return { ok: false, message: 'Pick a start and end date.' }
  if (customFrom > customTo) return { ok: false, message: 'Start date must not be after the end date.' }
  return { ok: true, period: { preset: 'custom', fromDate: customFrom, toDate: customTo } }
}

export function ExtractReports() {
  const { selectedCompany } = useSelectedCompany()
  const [reportType, setReportType] = useState<ReportType>('PROFIT_AND_LOSS')
  const [periodMode, setPeriodMode] = useState<PeriodMode>('this-month')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [customAsOf, setCustomAsOf] = useState(todayIso())
  const [validationError, setValidationError] = useState<string | null>(null)

  // submittingRef blocks a double submit before the disabled button has re-rendered.
  const submittingRef = useRef(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const lastRequestRef = useRef<ExtractRequest | null>(null)

  const mutation = useMutation({
    mutationFn: postExtract,
    onSettled: () => {
      submittingRef.current = false
      setIsSubmitting(false)
    },
  })

  const busy = isSubmitting || mutation.isPending

  function runExtract(request: ExtractRequest) {
    if (submittingRef.current || mutation.isPending) return // duplicate-submission guard
    submittingRef.current = true
    setIsSubmitting(true)
    lastRequestRef.current = request
    mutation.mutate(request)
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (submittingRef.current || mutation.isPending) return

    if (!selectedCompany) {
      setValidationError('Select a company on the Tally Connection page first.')
      return
    }
    const built = buildPeriodInput(reportType, periodMode, customFrom, customTo, customAsOf)
    if (!built.ok) {
      setValidationError(built.message)
      return
    }
    setValidationError(null)
    runExtract({ companyName: selectedCompany, reportType, period: built.period })
  }

  function handleConfirmDuplicate() {
    if (!lastRequestRef.current) return
    runExtract({ ...lastRequestRef.current, confirmDuplicate: true })
  }

  const duplicateWarning = mutation.data && isDuplicateWarning(mutation.data) ? mutation.data : null
  const result = mutation.data && !isDuplicateWarning(mutation.data) ? mutation.data : null

  return (
    <div className="max-w-6xl space-y-4">
      <p className="text-sm text-slate-500">Fetch a financial statement from TallyPrime and save an immutable snapshot.</p>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <form onSubmit={handleSubmit} className="space-y-5 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100">
                <Settings2 className="size-4.5 text-slate-500" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-base font-semibold text-slate-900">Configure extraction</h2>
                <p className="text-xs text-slate-500">
                  Choose the company and report, then select a {reportType === 'BALANCE_SHEET' ? 'Balance Sheet date' : 'reporting period'}.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700">Company</label>
              <div className="mt-1.5 flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
                <Database className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
                {selectedCompany ? (
                  <span className="font-medium text-slate-900">{selectedCompany}</span>
                ) : (
                  <span className="text-red-600">None selected — go to Tally Connection first.</span>
                )}
              </div>
              {selectedCompany && (
                <p className="mt-1 flex items-center gap-1 text-xs text-slate-400">
                  <Info className="size-3" aria-hidden="true" />
                  Selected on the Tally Connection page
                </p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700">Report type</label>
              <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(
                  [
                    { value: 'PROFIT_AND_LOSS', label: 'Profit & Loss', sub: 'Income and expense statement', icon: BarChart3 },
                    { value: 'BALANCE_SHEET', label: 'Balance Sheet', sub: 'Financial position statement', icon: Scale },
                  ] as const
                ).map(({ value, label, sub, icon: Icon }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setReportType(value)}
                    aria-pressed={reportType === value}
                    aria-label={label}
                    className={`flex items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                      reportType === value
                        ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-500'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className={`flex size-9 shrink-0 items-center justify-center rounded-md ${
                        reportType === value ? 'bg-blue-100 text-blue-600' : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      <Icon className="size-4.5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-900">{label}</span>
                      <span className="block text-xs text-slate-500">{sub}</span>
                    </span>
                    <span
                      className={`ml-auto size-4 shrink-0 rounded-full border-2 ${
                        reportType === value ? 'border-blue-600 bg-blue-600 ring-2 ring-white' : 'border-slate-300'
                      }`}
                      aria-hidden="true"
                    />
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700">Reporting period</label>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {(['this-month', 'last-month', 'custom'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setPeriodMode(mode)}
                    className={`rounded-md border px-3.5 py-2 text-sm font-medium ${
                      periodMode === mode
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {reportType === 'BALANCE_SHEET'
                      ? mode === 'this-month' ? 'As of today' : mode === 'last-month' ? 'Last month-end' : 'Custom as-of date'
                      : mode === 'this-month' ? 'This Month' : mode === 'last-month' ? 'Last Month' : 'Custom'}
                  </button>
                ))}
              </div>

              {reportType === 'PROFIT_AND_LOSS' && (periodMode === 'this-month' || periodMode === 'last-month') && (
                <p className="mt-2.5 flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                  <Info className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  {presetRangeLabel(periodMode)}
                </p>
              )}
              {reportType === 'BALANCE_SHEET' && periodMode !== 'custom' && (
                <p className="mt-2.5 flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                  <Info className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  As of {DISPLAY_DATE.format(new Date(`${balanceSheetPresetDate(periodMode)}T00:00:00`))}
                </p>
              )}

              {periodMode === 'custom' && reportType === 'PROFIT_AND_LOSS' && (
                <div className="mt-2.5 flex gap-3">
                  <label className="text-sm text-slate-600">
                    Start date
                    <input
                      type="date"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      className="mt-1 block rounded-md border border-slate-200 px-2 py-1.5 text-sm"
                    />
                  </label>
                  <label className="text-sm text-slate-600">
                    End date
                    <input
                      type="date"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                      className="mt-1 block rounded-md border border-slate-200 px-2 py-1.5 text-sm"
                    />
                  </label>
                </div>
              )}

              {periodMode === 'custom' && reportType === 'BALANCE_SHEET' && (
                <div className="mt-2.5">
                  <label className="text-sm text-slate-600">
                    As-of date
                    <input
                      type="date"
                      value={customAsOf}
                      onChange={(e) => setCustomAsOf(e.target.value)}
                      className="mt-1 block rounded-md border border-slate-200 px-2 py-1.5 text-sm"
                    />
                  </label>
                </div>
              )}

              {periodMode === 'custom' && (
                <p className="mt-2.5 flex items-center gap-1.5 text-xs text-slate-400">
                  <Info className="size-3 shrink-0" aria-hidden="true" />
                  {reportType === 'BALANCE_SHEET'
                    ? 'Choose the exact date for the Balance Sheet.'
                    : 'Custom dates can be selected when Custom is chosen.'}
                </p>
              )}
            </div>

            {validationError && (
              <p className="flex items-start gap-1.5 rounded-md bg-red-50 p-2 text-sm text-red-700">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                {validationError}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Database className="size-4" aria-hidden="true" />}
              {busy ? 'Extracting...' : 'Extract'}
            </button>
            <p className="-mt-3 flex items-center justify-center gap-1 text-center text-xs text-slate-400">
              <Info className="size-3 shrink-0" aria-hidden="true" />
              A new snapshot will be created; existing snapshots remain unchanged.
            </p>
          </form>

          {busy && (
            <div className="mt-4 space-y-4">
              <ExtractionProgress reportType={reportType} />
              <ExtractionResultSkeleton />
            </div>
          )}

          {!busy && mutation.isError && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <p className="flex items-start gap-1.5 font-medium">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Extraction failed
              </p>
              <p className="mt-1">{mutation.error instanceof Error ? mutation.error.message : 'Unknown error.'}</p>
            </div>
          )}

          {!busy && duplicateWarning && (
            <div className="mt-4">
              <DuplicateWarningCard warning={duplicateWarning} busy={busy} onConfirm={handleConfirmDuplicate} />
            </div>
          )}

          {!busy && result && (
            <div className="mt-4 space-y-4">
              <ExtractionResultCard result={result} company={selectedCompany} />
              <DrilldownSummaryCard result={result} />
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-blue-50">
                <ShieldCheck className="size-3.5 text-blue-600" aria-hidden="true" />
              </span>
              Before you extract
            </h3>
            <ul className="space-y-2 text-sm text-slate-600">
              {['Confirm the active company in TallyPrime', 'Choose the correct statement', 'Check the reporting period'].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" aria-hidden="true" />
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <p className="flex items-start gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs italic text-slate-500">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            Extraction does not validate or reconcile figures.
          </p>
        </div>
      </div>
    </div>
  )
}

function DuplicateWarningCard({
  warning,
  busy,
  onConfirm,
}: {
  warning: DuplicateWarningResponse
  busy: boolean
  onConfirm: () => void
}) {
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-4" />
        A snapshot for this already exists
      </p>
      <p className="mt-1">
        Snapshot #{warning.existingSnapshotId} already covers{' '}
        {warning.period.fromDate} to {warning.period.toDate}, extracted at {warning.fetchedAt}.
        Extracting again will store a <strong>new, separate</strong> snapshot — the existing one
        is never overwritten or deleted.
      </p>
      <button
        type="button"
        onClick={onConfirm}
        disabled={busy}
        className="mt-3 flex items-center gap-2 rounded-md border border-amber-400 bg-white px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
      >
        {busy && <Loader2 className="size-4 animate-spin" />}
        Extract anyway
      </button>
    </div>
  )
}

function ExtractionResultCard({ result, company }: { result: ExtractResponse; company: string | null }) {
  const isNoData = result.status === 'NO_DATA'
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <p className={`flex items-center gap-1.5 text-sm font-semibold ${isNoData ? 'text-amber-700' : 'text-emerald-700'}`}>
        {isNoData ? <AlertTriangle className="size-4" /> : <CheckCircle2 className="size-4" />}
        {isNoData ? 'Extracted, but no data' : 'Extraction stored'}
      </p>

      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-400">Snapshot ID</dt>
        <dd className="text-slate-900">
          #{result.snapshotId}{' '}
          <Link to={`/reports/${result.snapshotId}`} className="ml-1 text-xs font-medium text-slate-600 underline">
            View snapshot →
          </Link>
        </dd>
        <dt className="text-slate-400">Chart extraction</dt>
        <dd className="text-slate-900">#{result.drilldown.chartExtractionId}</dd>
        <dt className="text-slate-400">Company</dt>
        <dd>{company ?? 'unknown'}</dd>
        <dt className="text-slate-400">Report</dt>
        <dd>{result.reportType === 'PROFIT_AND_LOSS' ? 'Profit & Loss' : 'Balance Sheet'}</dd>
        <dt className="text-slate-400">{result.asOfDate ? 'As of' : 'Period'}</dt>
        <dd>{result.asOfDate ?? `${result.period.fromDate} to ${result.period.toDate}`}</dd>
      </dl>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-md bg-slate-50 p-3">
          <p className="text-2xl font-semibold text-slate-900">{result.lineCount}</p>
          <p className="text-xs text-slate-500">Top-level report lines stored</p>
        </div>
        <div className="rounded-md bg-slate-50 p-3">
          <p className="text-2xl font-semibold text-slate-900">{result.detailCount}</p>
          <p className="text-xs text-slate-500">Detail lines stored</p>
        </div>
      </div>
      {!result.activityEvidence && (
        <p className="mt-2 flex items-start gap-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          No section total has a non-zero amount — only detail lines (e.g. stock
          valuations) are numeric. This usually means no transactions in the
          requested period.
        </p>
      )}

      <details className="mt-3 group">
        <summary className="flex cursor-pointer items-center gap-1 text-xs font-medium text-slate-500">
          <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
          Technical details
        </summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-slate-500">
          <dt>Numeric top-level lines</dt>
          <dd>{result.numericCount}</dd>
          <dt>Blank top-level lines</dt>
          <dd>{result.blankCount}</dd>
          <dt>Extraction status</dt>
          <dd>{result.status}</dd>
        </dl>
      </details>
    </div>
  )
}

function DrilldownStat({ value, label }: { value: number; label: string }) {
  return (
    <div className="rounded-md bg-white/70 p-2.5">
      <p className="text-xl font-semibold text-slate-900">{value}</p>
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  )
}

function DrilldownChip({ tone, children }: { tone: 'amber' | 'red'; children: React.ReactNode }) {
  const toneClasses = tone === 'amber' ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-700'
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${toneClasses}`}>{children}</span>
}

function DrilldownSummaryCard({ result }: { result: ExtractResponse }) {
  const { drilldown } = result
  const ready = drilldown.status === 'READY'

  return (
    <div className={`rounded-xl border p-4 shadow-sm ${
      ready ? 'border-indigo-100 bg-gradient-to-br from-indigo-50/70 to-white' : 'border-amber-200 bg-gradient-to-br from-amber-50/70 to-white'
    }`}>
      <div className="flex items-center gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg shadow-sm ${
          ready ? 'bg-gradient-to-br from-indigo-500 to-violet-600 shadow-indigo-200' : 'bg-gradient-to-br from-amber-500 to-orange-500 shadow-amber-200'
        }`}>
          <Link2 className="size-4.5 text-white" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">
            {ready ? 'Drill-down ready' : 'Drill-down partial'}
          </p>
          <p className="text-xs text-slate-500">Ledgers and vouchers linked to this snapshot</p>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <DrilldownStat value={drilldown.groupCount} label="Groups" />
        <DrilldownStat value={drilldown.ledgerCount} label="Ledgers" />
        <DrilldownStat value={drilldown.inRangeVoucherCount} label="In-range vouchers" />
        <DrilldownStat value={drilldown.matchedEntryCount} label="Matched entries" />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-500">
        {drilldown.chartIssueCount > 0 && (
          <DrilldownChip tone="amber">{drilldown.chartIssueCount} chart issue{drilldown.chartIssueCount === 1 ? '' : 's'}</DrilldownChip>
        )}
        {drilldown.unmatchedEntryCount > 0 && (
          <DrilldownChip tone="red">{drilldown.unmatchedEntryCount} unmatched</DrilldownChip>
        )}
      </div>

      {result.reportType === 'BALANCE_SHEET' && (
        <p className="mt-3 border-t border-slate-200/70 pt-2 text-xs text-slate-500">
          Balance Sheet values are closing balances as of {result.asOfDate}; vouchers above show
          activity from the financial-year start or the company books start, whichever is later.
        </p>
      )}
      {!ready && (
        <p className="mt-3 border-t border-amber-200/70 pt-2 text-xs text-amber-800">
          Some chart records could not be resolved. Review the chart extraction before treating
          this drill-down as complete.
        </p>
      )}
    </div>
  )
}
