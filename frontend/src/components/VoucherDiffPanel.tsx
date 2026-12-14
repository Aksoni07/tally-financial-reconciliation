import { useEffect } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { postVoucherDiff, type VoucherDiffEntry, type VoucherDiffChangedEntry } from '../lib/api'
import { formatIndianAmountWithSide, formatTallyDate } from '../lib/format'
import { StatusBadge, toneForStatus } from './StatusBadge'

/**
 * Drill-down for one mismatched ledger row in Validation. Only ever mounted while that row is
 * expanded (see DetailLineRow in ValidationDetailTable.tsx), so mounting is what triggers the
 * live Tally fetch — collapsing unmounts it, and re-expanding later mounts a fresh one, fetching
 * again rather than showing a stale cached result.
 */
export function VoucherDiffPanel({
  snapshotId,
  ledgerName,
  tallyLiveAmount,
}: {
  snapshotId: number
  ledgerName: string
  tallyLiveAmount: string | null
}) {
  const mutation = useMutation({
    mutationFn: () => postVoucherDiff({ snapshotId, ledgerName, tallyLiveAmount }),
  })
  const { mutate } = mutation
  useEffect(() => { mutate() }, [mutate])

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      {mutation.isPending && (
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="size-4 animate-spin" />
          Fetching this ledger's vouchers from Tally right now...
        </p>
      )}
      {mutation.isError && (
        <p className="flex items-start gap-2 text-sm text-red-700">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {mutation.error instanceof Error ? mutation.error.message : 'Voucher diff failed.'}
        </p>
      )}
      {mutation.isSuccess && <VoucherDiffBody data={mutation.data} />}
    </div>
  )
}

/** P&L's vocabulary (MATCH/MATCH_EMPTY/MISMATCH) and Balance Sheet's (MATCH/DISCREPANCY/RESERVED)
 *  share this one panel — the badge above already colors each correctly via toneForStatus. */
function consistencyExplanation(consistency: 'MATCH' | 'MATCH_EMPTY' | 'MISMATCH' | 'DISCREPANCY' | 'RESERVED'): string {
  switch (consistency) {
    case 'MATCH':
    case 'MATCH_EMPTY':
      return "matches Tally's live figure for this ledger"
    case 'RESERVED':
      return 'is a computed line, not directly backed by vouchers — see this ledger\'s note in Reconciliation'
    default:
      return "doesn't match Tally's live figure for this ledger"
  }
}

function VoucherDiffBody({
  data,
}: {
  data: {
    ledgerName: string
    resolvedFromGroup?: string
    added: VoucherDiffEntry[]
    removed: VoucherDiffEntry[]
    changed: VoucherDiffChangedEntry[]
    unchangedCount: number
    liveVoucherSum: string
    openingBalanceUsed: string
    consistency: 'MATCH' | 'MATCH_EMPTY' | 'MISMATCH' | 'DISCREPANCY' | 'RESERVED'
  }
}) {
  const { ledgerName, resolvedFromGroup, added, removed, changed, unchangedCount, liveVoucherSum, openingBalanceUsed, consistency } = data
  const total = added.length + removed.length + changed.length
  const hasOpeningBalance = openingBalanceUsed !== '0.00'

  const groupNote = resolvedFromGroup && (
    <p className="text-xs text-slate-500">
      &quot;{resolvedFromGroup}&quot; is a group containing just one ledger — showing vouchers for <b>{ledgerName}</b>.
    </p>
  )

  if (total === 0) {
    return (
      <div className="space-y-1.5">
        {groupNote}
        <p className="text-sm text-slate-600">
          No voucher changes since this ledger was extracted ({unchangedCount} unchanged). The live
          voucher sum is still <b>{formatIndianAmountWithSide(liveVoucherSum)}</b>
          {hasOpeningBalance && <> (plus an opening balance of <b>{formatIndianAmountWithSide(openingBalanceUsed)}</b>)</>}.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2.5">
      {groupNote}
      <p className="text-sm font-medium text-slate-800">
        {[
          added.length > 0 && `${added.length} added`,
          removed.length > 0 && `${removed.length} removed`,
          changed.length > 0 && `${changed.length} edited`,
        ].filter(Boolean).join(', ')}
        {unchangedCount > 0 && <span className="text-slate-400"> ({unchangedCount} unchanged)</span>}
      </p>

      {added.length > 0 && <VoucherList title="Added" tone="text-emerald-700" entries={added} />}
      {removed.length > 0 && <VoucherList title="Removed" tone="text-red-700" entries={removed} />}
      {changed.length > 0 && <ChangedVoucherList entries={changed} />}

      <p className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2 text-sm text-slate-700">
        Live voucher sum: <b>{formatIndianAmountWithSide(liveVoucherSum)}</b>
        {hasOpeningBalance && (
          <span className="text-slate-500">(+ opening {formatIndianAmountWithSide(openingBalanceUsed)})</span>
        )}
        <StatusBadge label={consistency.replace(/_/g, ' ').toLowerCase()} tone={toneForStatus(consistency)} />
        {consistencyExplanation(consistency)}
      </p>
    </div>
  )
}

function VoucherList({ title, tone, entries }: { title: string; tone: string; entries: VoucherDiffEntry[] }) {
  return (
    <div>
      <p className={`mb-1 text-xs font-semibold uppercase tracking-wide ${tone}`}>{title}</p>
      <ul className="space-y-0.5 text-sm text-slate-700">
        {entries.map((e) => (
          <li key={e.guid} className="flex items-center justify-between gap-3 rounded bg-white px-2 py-1">
            <span>
              {formatTallyDate(e.voucherDate)} · {e.voucherType} {e.voucherNumber ? `#${e.voucherNumber}` : ''}
            </span>
            <span className="tabular-nums font-medium">{formatIndianAmountWithSide(e.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ChangedVoucherList({ entries }: { entries: VoucherDiffChangedEntry[] }) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700">Edited</p>
      <ul className="space-y-0.5 text-sm text-slate-700">
        {entries.map((e) => (
          <li key={e.guid} className="flex items-center justify-between gap-3 rounded bg-white px-2 py-1">
            <span>
              {formatTallyDate(e.voucherDate)} · {e.voucherType} {e.voucherNumber ? `#${e.voucherNumber}` : ''}
            </span>
            <span className="tabular-nums">
              {formatIndianAmountWithSide(e.storedAmount)} <span className="text-slate-400">→</span>{' '}
              <b>{formatIndianAmountWithSide(e.liveAmount)}</b>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
