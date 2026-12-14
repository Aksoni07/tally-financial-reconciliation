export interface Period {
  fromDate: string;
  toDate: string;
  fromDateTally: string;
  toDateTally: string;
  label: string;
}

function fmtDb(d: Date): string {
  const y   = d.getFullYear();
  const m   = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toTallyDate(dbDate: string): string {
  return dbDate.replace(/-/g, '');
}

export function dayBefore(dbDate: string): string {
  const ms = Date.parse(dbDate);
  if (Number.isNaN(ms)) throw new Error(`"${dbDate}" is not a valid date`);
  return utcRoundtrip(ms - 86_400_000);
}

function firstOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function lastOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

function monthLabel(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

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

export function getThisMonth(now: Date = new Date()): Period {
  const from = firstOfMonth(now);
  const to   = lastOfMonth(now);
  return makePeriod(from, to, `This Month (${monthLabel(from)})`);
}

/** Wraps correctly across year boundaries. */
export function getLastMonth(now: Date = new Date()): Period {
  const prevMonthAny = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const from = firstOfMonth(prevMonthAny);
  const to   = lastOfMonth(prevMonthAny);
  return makePeriod(from, to, `Last Month (${monthLabel(from)})`);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// V8 rolls an invalid day like Feb 30 into the next month instead of returning NaN — round-tripping catches that.
function utcRoundtrip(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Throws if either date is malformed, an invalid calendar date, or fromDate is after toDate.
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
