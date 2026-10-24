/**
 * Reporting period helpers.
 *
 * Converts human-friendly period names (this-month, last-month) and explicit
 * date strings into the date formats needed by both the database and Tally.
 *
 * Date format rules
 * ─────────────────
 *   DB / display : YYYY-MM-DD  (ISO 8601 — accepted by PostgreSQL DATE)
 *   Tally        : YYYYMMDD    (no separators — required by SVFROMDATE/SVTODATE)
 *
 * All date arithmetic uses the local clock. For financial reporting the local
 * timezone is what matters — do not convert to UTC.
 */

export interface Period {
  /** Start of the period as YYYY-MM-DD (stored in from_date column). */
  fromDate: string;
  /** End of the period as YYYY-MM-DD (stored in to_date column). */
  toDate: string;
  /** fromDate without dashes — sent as Tally SVFROMDATE. */
  fromDateTally: string;
  /** toDate without dashes — sent as Tally SVTODATE. */
  toDateTally: string;
  /** Human-readable label stored in the period_label column. */
  label: string;
}

// ── Internal utilities ────────────────────────────────────────────────────────

/** Format a Date object as YYYY-MM-DD. */
function fmtDb(d: Date): string {
  const y   = d.getFullYear();
  const m   = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Convert a YYYY-MM-DD string to YYYYMMDD by stripping dashes. */
export function toTallyDate(dbDate: string): string {
  return dbDate.replace(/-/g, '');
}

/** Return a new Date set to the first day of the month containing `d`. */
function firstOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

/**
 * Return a new Date set to the last day of the month containing `d`.
 * Uses the "day 0 of next month" trick, which handles all month lengths.
 */
function lastOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

/** Build a YYYY-MM label (e.g. "2024-10") from a Date. */
function monthLabel(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Assemble a Period from two Date objects. */
function makePeriod(from: Date, to: Date, label: string): Period {
  const fromDate = fmtDb(from);
  const toDate   = fmtDb(to);
  return {
    fromDate,
    toDate,
    fromDateTally: toTallyDate(fromDate),
    toDateTally:   toTallyDate(toDate),
    label,
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Return the period for the full calendar month that contains `now`.
 *
 * Example (now = 2024-10-23):
 *   fromDate = '2024-10-01', toDate = '2024-10-31', label = 'This Month (2024-10)'
 */
export function getThisMonth(now: Date = new Date()): Period {
  const from = firstOfMonth(now);
  const to   = lastOfMonth(now);
  return makePeriod(from, to, `This Month (${monthLabel(from)})`);
}

/**
 * Return the period for the full calendar month immediately before the month
 * that contains `now`.
 *
 * Example (now = 2024-10-23):
 *   fromDate = '2024-09-01', toDate = '2024-09-30', label = 'Last Month (2024-09)'
 *
 * Correctly wraps across year boundaries (Jan → Dec of previous year).
 */
export function getLastMonth(now: Date = new Date()): Period {
  // Move to any day of the previous month, then apply first/last of month.
  const prevMonthAny = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const from = firstOfMonth(prevMonthAny);
  const to   = lastOfMonth(prevMonthAny);
  return makePeriod(from, to, `Last Month (${monthLabel(from)})`);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Return a YYYY-MM-DD string reconstructed from the UTC components of the
 * Date that Date.parse produced for `s`.
 *
 * Date.parse() of an ISO 8601 date-only string uses UTC midnight.  V8 does
 * NOT return NaN for out-of-range days — instead it overflows them:
 *   '2024-02-30' → March 1 2024,  '2024-09-31' → October 1 2024
 * Comparing the round-trip back to the original string detects such overflow.
 */
function utcRoundtrip(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Build a Period from explicit YYYY-MM-DD date strings supplied by the user.
 *
 * @throws Error  if either date is malformed, represents an invalid calendar
 *                date, or if fromDate is later than toDate.
 */
export function fromExplicitDates(fromDate: string, toDate: string): Period {
  if (!DATE_RE.test(fromDate)) {
    throw new Error(
      `Invalid from-date "${fromDate}": expected YYYY-MM-DD (e.g. 2024-04-01)`,
    );
  }
  if (!DATE_RE.test(toDate)) {
    throw new Error(
      `Invalid to-date "${toDate}": expected YYYY-MM-DD (e.g. 2025-03-31)`,
    );
  }

  const fromMs = Date.parse(fromDate);
  const toMs   = Date.parse(toDate);

  if (Number.isNaN(fromMs)) throw new Error(`"${fromDate}" is not a valid date`);
  if (Number.isNaN(toMs))   throw new Error(`"${toDate}" is not a valid date`);

  // V8 overflows out-of-range days instead of returning NaN (e.g. Feb 30 →
  // March 1).  Round-trip through UTC to catch dates whose day does not exist
  // in the given month, including Feb 29 in non-leap years.
  if (utcRoundtrip(fromMs) !== fromDate) throw new Error(`"${fromDate}" is not a valid date`);
  if (utcRoundtrip(toMs)   !== toDate)   throw new Error(`"${toDate}" is not a valid date`);

  if (fromMs > toMs) {
    throw new Error(
      `from-date "${fromDate}" is after to-date "${toDate}"`,
    );
  }

  return {
    fromDate,
    toDate,
    fromDateTally: toTallyDate(fromDate),
    toDateTally:   toTallyDate(toDate),
    label: `${fromDate} to ${toDate}`,
  };
}
