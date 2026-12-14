import { fromExplicitDates, Period } from './periods';

export class FinancialYearRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FinancialYearRangeError';
  }
}

/** FY-to-date window: fiscal year start (day/month from startingFrom) through asOfDate, capped by booksFrom. */
export function balanceSheetActivityPeriod(
  asOfDate: string,
  startingFrom: string,
  booksFrom: string,
): Period {
  const asOf = fromExplicitDates(asOfDate, asOfDate);
  const fiscalStart = fromExplicitDates(startingFrom, startingFrom).fromDate;
  const booksStart = fromExplicitDates(booksFrom, booksFrom).fromDate;
  const monthDay = fiscalStart.slice(5);
  let fromDate = `${asOfDate.slice(0, 4)}-${monthDay}`;
  if (fromDate > asOf.toDate) {
    fromDate = `${Number(asOfDate.slice(0, 4)) - 1}-${monthDay}`;
  }
  if (booksStart > fromDate) fromDate = booksStart;
  if (fromDate > asOfDate) {
    throw new FinancialYearRangeError(
      `The company books begin on ${booksStart}, after the Balance Sheet date ${asOfDate}.`,
    );
  }
  return fromExplicitDates(fromDate, asOfDate);
}
