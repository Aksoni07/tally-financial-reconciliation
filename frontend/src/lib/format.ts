/** Strips TallyPrime's own "Add: "/"Less: " Trading-Account prefix (e.g. "Add: Purchase Accounts",
 *  "Less: Closing Stock") for display. These mark which side of the Trading Account a line affects —
 *  already shown on screen by which column (Dr/Cr) the line sits in — so the prefix is redundant
 *  clutter once displayed. Display-only: never applied before storing/matching a label, so nothing
 *  that compares against the raw Tally text (e.g. stockDrilldownDirection's substring match) is
 *  affected either way. */
export function stripAddLessPrefix(label: string): string {
  return label.replace(/^(add|less)\s*:\s*/i, '')
}

/** Adds thousands separators via string manipulation (never Number()/parseFloat) so the stored decimal value is untouched. */
export function formatAmount(amount: string | null): string {
  if (amount === null) return 'Blank'
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  const [intPart, decPart] = unsigned.split('.')
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${decPart ? `.${decPart}` : ''}`
}

/** Same string-manipulation approach as formatAmount, but Indian digit grouping (comma every 2 digits after
 *  the last 3) to match how TallyPrime's own screen displays amounts, e.g. "15828135.60" -> "1,58,28,135.60". */
export function formatIndianAmount(amount: string | null): string {
  if (amount === null) return 'Blank'
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  const [intPart, decPart] = unsigned.split('.')
  const lastThree = intPart.slice(-3)
  const rest = intPart.slice(0, -3)
  const grouped = rest === '' ? lastThree : `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${lastThree}`
  return `${negative ? '-' : ''}${grouped}${decPart ? `.${decPart}` : ''}`
}

/** For a single inline amount that is NOT already split into Debit/Credit columns: unsigned magnitude
 *  plus a trailing "Dr"/"Cr" suffix, TallyPrime's own convention for a standalone figure (e.g. "30,00,000.00
 *  Cr" on its Ledger Monthly Summary screen) — negative = Dr, non-negative = Cr, the same sign rule used
 *  throughout this app (see entryDirection.ts). A signed "-1,23.00" is never shown; the side label carries
 *  the sign instead. */
export function formatIndianAmountWithSide(amount: string | null): string {
  if (amount === null) return 'Blank'
  const negative = amount.startsWith('-')
  const unsigned = negative ? amount.slice(1) : amount
  return `${formatIndianAmount(unsigned)} ${negative ? 'Dr' : 'Cr'}`
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Formats an ISO date (YYYY-MM-DD) as TallyPrime's own screen does, e.g. "2020-10-02" -> "2-Oct-20"
 *  (no leading zero on the day, 3-letter month, 2-digit year). Plain string split, no Date parsing,
 *  so there's no timezone shift risk. */
export function formatTallyDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-')
  return `${Number(day)}-${SHORT_MONTHS[Number(month) - 1]}-${year.slice(-2)}`
}

/** Formats a month's first-of-month date (YYYY-MM-01) as TallyPrime's own Ledger Monthly Summary
 *  screen does, e.g. "2024-04-01" -> "Apr-24". Plain string split, same no-Date-parsing approach as
 *  formatTallyDate. */
export function formatTallyMonth(monthStart: string): string {
  const [year, month] = monthStart.split('-')
  return `${SHORT_MONTHS[Number(month) - 1]}-${year.slice(-2)}`
}

/** Drops sub-second precision and the UTC offset from a DB timestamp string (plain string trim, no Date parsing). */
export function formatTimestamp(timestamp: string): string {
  return timestamp.replace(/\.\d+/, '').replace(/[+-]\d{2}:\d{2}$/, '').trim()
}

/** Short form of a DB timestamp for compact UI (dropdowns, lists) — just the date, Tally-style, dropping
 *  time/sub-second/offset entirely. A timestamp always starts "YYYY-MM-DD...", so the first 10 characters
 *  are the date regardless of the space/"T" separator or precision that follows. */
export function formatFetchedDate(timestamp: string): string {
  return formatTallyDate(timestamp.slice(0, 10))
}
