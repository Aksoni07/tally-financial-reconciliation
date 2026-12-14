export const REPORT_ID_PROFIT_AND_LOSS = 'Profit and Loss';
export const REPORT_ID_BALANCE_SHEET   = 'Balance Sheet';


export const COLLECTION_VOUCHERS      = 'TallyReconVouchers';
export const COLLECTION_VOUCHER_TYPES = 'TallyReconVoucherTypes';
export const COLLECTION_COMPANIES     = 'List of Companies';
export const COLLECTION_CHART_GROUPS  = 'TallyReconGroups';
export const COLLECTION_CHART_LEDGERS = 'TallyReconLedgers';
export const COLLECTION_STOCK_ITEMS   = 'TallyReconStockItems';

export function buildVoucherCollectionRequest(fromDate: string, toDate: string): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>${COLLECTION_VOUCHERS}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>` +
    `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    `<SVFROMDATE type="Date">${fromDate}</SVFROMDATE>` +
    `<SVTODATE type="Date">${toDate}</SVTODATE>` +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="${COLLECTION_VOUCHERS}" ISMODIFY="No"><TYPE>Voucher</TYPE>` +
    `<FETCH>Date, VoucherTypeName, VoucherNumber, GUID, MasterID, Narration, ` +
    `IsCancelled, IsOptional, IsDeleted, AllLedgerEntries.LedgerName, ` +
    `AllLedgerEntries.Amount, AllLedgerEntries.IsDeemedPositive, ` +
    `AllInventoryEntries.StockItemName, AllInventoryEntries.Rate, AllInventoryEntries.Amount, ` +
    `AllInventoryEntries.ActualQty, AllInventoryEntries.BilledQty, AllInventoryEntries.Discount, ` +
    `AllInventoryEntries.IsDeemedPositive</FETCH>` +
    `</COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}


export function buildVoucherTypesRequest(): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>${COLLECTION_VOUCHER_TYPES}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>` +
    `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="${COLLECTION_VOUCHER_TYPES}" ISMODIFY="No"><TYPE>VoucherType</TYPE>` +
    `<FETCH>Name, Parent</FETCH>` +
    `</COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}


export function buildCompanyListRequest(): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>${COLLECTION_COMPANIES}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>` +
    `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="${COLLECTION_COMPANIES}" ISMODIFY="No"><TYPE>Company</TYPE>` +
    `<FETCH>Name</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}

export function buildCompanyAccountingDatesRequest(companyName: string): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>TallyReconCompanyAccountingDates</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    `<SVCURRENTCOMPANY>${escapeXmlText(companyName)}</SVCURRENTCOMPANY>` +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="TallyReconCompanyAccountingDates" ISMODIFY="No">` +
    `<TYPE>Company</TYPE><FETCH>Name, StartingFrom, BooksFrom</FETCH></COLLECTION>` +
    `</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}


export function buildGroupCollectionRequest(companyName?: string): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>${COLLECTION_CHART_GROUPS}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>` +
    `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    (companyName ? `<SVCURRENTCOMPANY>${escapeXmlText(companyName)}</SVCURRENTCOMPANY>` : '') +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="${COLLECTION_CHART_GROUPS}" ISMODIFY="No"><TYPE>Group</TYPE>` +
    `<FETCH>Name, Parent, GUID, MasterID, AlterID</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}


export function buildLedgerCollectionRequest(fromDate: string, toDate: string): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>${COLLECTION_CHART_LEDGERS}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>` +
    `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    `<SVFROMDATE type="Date">${fromDate}</SVFROMDATE>` +
    `<SVTODATE type="Date">${toDate}</SVTODATE>` +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="${COLLECTION_CHART_LEDGERS}" ISMODIFY="No"><TYPE>Ledger</TYPE>` +
    `<FETCH>Name, Parent, GUID, MasterID, AlterID, OpeningBalance, ClosingBalance</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}

/** Includes BaseUnits since a stock item's quantity is meaningless without its unit. */
export function buildStockItemCollectionRequest(fromDate: string, toDate: string, companyName?: string): string {
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>` +
    `<TYPE>Collection</TYPE><ID>${COLLECTION_STOCK_ITEMS}</ID></HEADER>` +
    `<BODY><DESC><STATICVARIABLES>` +
    `<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>` +
    `<SVFROMDATE type="Date">${fromDate}</SVFROMDATE>` +
    `<SVTODATE type="Date">${toDate}</SVTODATE>` +
    (companyName ? `<SVCURRENTCOMPANY>${escapeXmlText(companyName)}</SVCURRENTCOMPANY>` : '') +
    `</STATICVARIABLES><TDL><TDLMESSAGE>` +
    `<COLLECTION NAME="${COLLECTION_STOCK_ITEMS}" ISMODIFY="No"><TYPE>StockItem</TYPE>` +
    `<FETCH>Name, Parent, GUID, MasterID, AlterID, BaseUnits, OpeningBalance, OpeningValue, ClosingBalance, ClosingValue</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function ensureTallyDateParameterTypes(request: string): string {
  return request.replace(
    /<(SVFROMDATE|SVTODATE)\b([^>]*)>/gi,
    (_tag, name: string, attributes: string) => {
      const otherAttributes = attributes.replace(/\s+type\s*=\s*("[^"]*"|'[^']*')/i, '');
      return `<${name}${otherAttributes} type="Date">`;
    },
  );
}


export function buildReportRequest(
  reportId: string,
  fromDate: string,
  toDate: string,
  explode = false,
  companyName?: string,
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
    `<SVFROMDATE type="Date">${fromDate}</SVFROMDATE>` +
    `<SVTODATE type="Date">${toDate}</SVTODATE>` +
    (companyName ? `<SVCURRENTCOMPANY>${escapeXmlText(companyName)}</SVCURRENTCOMPANY>` : '') +
    (explode ? `<EXPLODEFLAG>Yes</EXPLODEFLAG>` : '') +
    `</STATICVARIABLES>` +
    `</REQUESTDESC>` +
    `</EXPORTDATA>` +
    `</BODY>` +
    `</ENVELOPE>`
  );
}
