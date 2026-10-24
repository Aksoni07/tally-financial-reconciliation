/**
 * Tally report IDs and XML request builder.
 *
 * Report IDs are the exact REPORTNAME values accepted by TallyPrime's HTTP
 * server.  "Profit & Loss A/c" (with ampersand) fails; these IDs are verified
 * working values.
 */

export const REPORT_ID_PROFIT_AND_LOSS = 'Profit and Loss';
export const REPORT_ID_BALANCE_SHEET   = 'Balance Sheet';

/**
 * Build a TallyPrime Export Data request envelope.
 *
 * @param reportId  One of the REPORT_ID_* constants above.
 * @param fromDate  YYYYMMDD string, e.g. '20200401'.
 * @param toDate    YYYYMMDD string, e.g. '20210331'.
 * @returns         XML string to POST to Tally's HTTP server.
 */
export function buildReportRequest(
  reportId: string,
  fromDate: string,
  toDate: string,
): string {
  return (
    `<ENVELOPE>` +
    `<HEADER>` +
    `<TALLYREQUEST>Export Data</TALLYREQUEST>` +
    `</HEADER>` +
    `<BODY>` +
    `<EXPORTDATA>` +
    `<REQUESTDESC>` +
    `<REPORTNAME>${reportId}</REPORTNAME>` +
    `<STATICVARIABLES>` +
    `<SVFROMDATE>${fromDate}</SVFROMDATE>` +
    `<SVTODATE>${toDate}</SVTODATE>` +
    `</STATICVARIABLES>` +
    `</REQUESTDESC>` +
    `</EXPORTDATA>` +
    `</BODY>` +
    `</ENVELOPE>`
  );
}
