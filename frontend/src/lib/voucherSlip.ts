export interface VoucherSlipTotals {
  /** Sum of |each item amount| — never signed cancellation, so a mixed-sign voucher (e.g. a return
   *  mixed with a sale) never hides an item behind a smaller-looking total. '0.00' when there are no items. */
  itemsTotal: string
  /** Unsigned sum of the negative (debit) ledger entries. '0.00' when there are none. */
  debitTotal: string
  /** Unsigned sum of the positive (credit) ledger entries. '0.00' when there are none. */
  creditTotal: string
  /** Sum of every item's Actual/Billed quantity, e.g. "400 Pcs" (matching Tally's own Quantity total
   *  row) — only when every item shares the exact same unit and none is blank; null otherwise, since
   *  adding "200 Pcs" to "5 Kg" would be a meaningless, misleading number, never guessed into one. */
  actualQtyTotal: string | null
  billedQtyTotal: string | null
}

/** Exact decimal-to-cents conversion (never Number()/parseFloat), same approach as groupSummary.ts. */
function toCents(amount: string): bigint {
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  const [intPart, decPart = ''] = unsigned.split('.')
  const cents = BigInt(intPart || '0') * 100n + BigInt((decPart + '00').slice(0, 2))
  return negative ? -cents : cents
}

function fromCents(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`
}

/** Splits a Tally quantity string like "200 Pcs" or " 20.5 Kg" into its numeric value and unit. */
function parseQty(raw: string): { value: string; unit: string } | null {
  const m = /^(-?\d+(?:\.\d+)?)\s+(.+)$/.exec(raw.trim())
  return m ? { value: m[1], unit: m[2] } : null
}

/** Exact decimal sum (never Number()/parseFloat) — scaled to the largest number of decimal places
 *  seen across the values, so nothing is rounded away regardless of each item's own precision. */
export function sumDecimalStrings(values: string[]): string {
  const decimalPlaces = Math.max(0, ...values.map((v) => (v.split('.')[1] ?? '').length))
  const scale = 10n ** BigInt(decimalPlaces)
  const total = values.reduce((sum, v) => {
    const negative = v.startsWith('-')
    const unsigned = negative ? v.slice(1) : v
    const [intPart, decPart = ''] = unsigned.split('.')
    const scaled = BigInt(intPart || '0') * scale + BigInt(decPart.padEnd(decimalPlaces, '0') || '0')
    return sum + (negative ? -scaled : scaled)
  }, 0n)
  const negative = total < 0n
  const abs = negative ? -total : total
  const intPart = abs / scale
  const decPart = decimalPlaces > 0 ? `.${(abs % scale).toString().padStart(decimalPlaces, '0')}` : ''
  return `${negative ? '-' : ''}${intPart}${decPart}`
}

/** Sums a voucher's item quantities (Actual or Billed), e.g. ["200 Pcs", "200 Pcs"] -> "400 Pcs".
 *  Returns null — never a guess — when there are none, any is blank, or units aren't all identical. */
export function sumQuantities(raw: (string | null)[]): string | null {
  if (raw.length === 0 || raw.some((r) => r === null)) return null
  const parsed = raw.map((r) => parseQty(r as string))
  if (parsed.some((p) => p === null)) return null
  const units = new Set(parsed.map((p) => p!.unit))
  if (units.size !== 1) return null
  return `${sumDecimalStrings(parsed.map((p) => p!.value))} ${[...units][0]}`
}

/** Totals for the Items and Ledger entries sections of a voucher's slip — purely additive display
 *  figures, never asserted to equal one another (see VoucherDetail.tsx's own note on why). */
export function buildVoucherSlipTotals(
  entries: { amount: string | null }[],
  inventoryEntries: { amount: string | null; actualQty: string | null; billedQty: string | null }[],
): VoucherSlipTotals {
  const itemsCents = inventoryEntries.reduce((sum, e) => {
    if (e.amount === null) return sum
    const c = toCents(e.amount)
    return sum + (c < 0n ? -c : c)
  }, 0n)

  const { debitCents, creditCents } = entries.reduce(
    (acc, e) => {
      if (e.amount === null) return acc
      const c = toCents(e.amount)
      return c < 0n
        ? { ...acc, debitCents: acc.debitCents - c }
        : { ...acc, creditCents: acc.creditCents + c }
    },
    { debitCents: 0n, creditCents: 0n },
  )

  return {
    itemsTotal: fromCents(itemsCents),
    debitTotal: fromCents(debitCents),
    creditTotal: fromCents(creditCents),
    actualQtyTotal: sumQuantities(inventoryEntries.map((e) => e.actualQty)),
    billedQtyTotal: sumQuantities(inventoryEntries.map((e) => e.billedQty)),
  }
}
