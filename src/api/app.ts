import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { Pool } from 'pg';
import { fetchCompanyList, postRawRequest } from '../tally/client';
import { parseCompanyAccountingDates, parseCompanyList } from '../tally/parser';
import { buildCompanyAccountingDatesRequest } from '../tally/requests';
import { TallyConnectionError, TallyResponseError, TallyParseError } from '../tally/types';
import { extractReport } from '../extract/extract';
import {
  ReportType, SnapshotSummary, findOkSnapshot, listSnapshots, listSnapshotCompanies, getSnapshotById,
} from '../extract/store';
import { Period, getThisMonth, getLastMonth, fromExplicitDates } from '../extract/periods';
import { loadSnapshotLines, loadSnapshotDetails, SnapshotNotFoundError } from '../validate/load';
import { checkParentChildTotals } from '../tally/detail_parser';
import { validateReport } from '../validate/validate';
import {
  listVoucherExtractions, getVoucherExtractionById, listVouchers, getVoucherById,
} from '../extract/voucher_store';
import { extractVouchers } from '../extract/vouchers';
import {
  matchSavedVoucherEntriesForChartExtraction, matchVoucherExtractionLedgerEntries,
  VoucherChartCompanyMismatchError,
} from '../extract/chart_voucher_match';
import { reconcileSnapshot, ReconcileInputError, findCoveringVoucherExtraction, getPnlLedgerVouchers } from '../validate/reconcile';
import { reconcileBalanceSheetSnapshot } from '../validate/reconcile_bs';
import { runLiveVoucherDiff, runLiveBsVoucherDiff, VoucherDiffInputError } from '../validate/voucher_diff';
import { listValidationRuns, getValidationRunDetail, ValidationRunStatus } from '../validate/store';
import { extractChartOfAccounts } from '../extract/chart';
import { extractStockItems } from '../extract/stock';
import { findStockExtraction, getStockExtractionDetail } from '../extract/stock_store';
import { balanceSheetActivityPeriod, FinancialYearRangeError } from '../extract/financial_year';
import {
  getLedgerVouchers, getLedgerVoucherMonths, getSnapshotChartDrilldown, getSnapshotLedgerVouchers,
  getSnapshotLedgerVoucherMonths, getSnapshotLedgerVoucherCounts,
  SnapshotChartDrilldownError, listChartExtractions, getChartExtractionDetail, getChartTree,
} from '../extract/chart_store';

export interface AppDeps {
  pool: Pool;
  tallyFetchFn?: typeof fetch;
  corsOrigin?: string;
  tallyHost?: string;
  tallyPort?: string | number;
}

function asyncRoute(
  handler: (req: Request, res: Response) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

export function createApp(deps: AppDeps): Express {
  const app = express();

  app.use(cors({ origin: deps.corsOrigin ?? 'http://localhost:5173' }));
  app.use(express.json());

  // never reports DB credentials or raw driver errors
  app.get('/api/health', asyncRoute(async (_req, res) => {
    const features = { voucherDiff: process.env.ENABLE_VOUCHER_DIFF === 'true' };
    try {
      await deps.pool.query('SELECT 1');
      res.json({ status: 'ok', database: 'connected', features });
    } catch (err) {
      console.error('Health check: database query failed:', err);
      res.status(503).json({
        status: 'error',
        database: 'unreachable',
        message: 'Could not reach the database. Check that PostgreSQL is running.',
        features,
      });
    }
  }));

  app.get('/api/tally/status', asyncRoute(async (_req, res) => {
    const endpoint = tallyEndpoint(deps);
    try {
      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });

      parseCompanyList(rawResponse);
      res.json({ status: 'ok', reachable: true, endpoint });
    } catch (err) {
      const message = tallyErrorMessage(err);
      console.error('Tally status check failed:', err);
      res.json({ status: 'error', reachable: false, message, endpoint });
    }
  }));

  app.get('/api/companies', asyncRoute(async (_req, res) => {
    try {
      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });
      const companies = parseCompanyList(rawResponse);
      res.json({
        companies,
        note: 'Companies currently loaded in TallyPrime.',
      });
    } catch (err) {
      const message = tallyErrorMessage(err);
      console.error('Company discovery failed:', err);
      if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message } });
      } else {
        res.status(502).json({ error: { message } });
      }
    }
  }));

  const extractionsInFlight = new Set<string>();
  const chartExtractionsInFlight = new Set<string>();
  const voucherExtractionsInFlight = new Set<string>();
  const stockExtractionsInFlight = new Set<string>();

  app.post('/api/extract', asyncRoute(async (req, res) => {
    const parsed = parseExtractRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: { message: parsed.message } });
      return;
    }
    const { companyName, reportType, period, confirmDuplicate } = parsed.value;

    const inFlightKey = `${companyName}::${reportType}`;
    if (extractionsInFlight.has(inFlightKey)) {
      res.status(409).json({
        error: { message: `An extraction for "${companyName}" (${reportType}) is already in progress.` },
      });
      return;
    }
    extractionsInFlight.add(inFlightKey);

    // Checked once up front; each stage below re-verifies independently since the loaded company can change mid-request.
    let loadedCompanies: string[];
    try {
      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });
      loadedCompanies = parseCompanyList(rawResponse);
    } catch (err) {
      console.error('Extraction blocked: company check failed:', err);
      extractionsInFlight.delete(inFlightKey);
      res.status(503).json({ error: { message: tallyErrorMessage(err) } });
      return;
    }
    if (loadedCompanies.length !== 1 || loadedCompanies[0] !== companyName) {
      res.status(409).json({
        error: {
          message: `Report drill-down extraction requires "${companyName}" to be the only company ` +
            `loaded in TallyPrime (loaded: ${loadedCompanies.length > 0 ? loadedCompanies.join(', ') : 'none'}). ` +
            'Close other companies and try again to avoid saving data under the wrong company.',
        },
      });
      extractionsInFlight.delete(inFlightKey);
      return;
    }

    if (!confirmDuplicate) {
      try {
        const existing = await findOkSnapshot(deps.pool, {
          companyName, reportType, fromDate: period.fromDate, toDate: period.toDate,
        });
        if (existing) {
          extractionsInFlight.delete(inFlightKey);
          res.json({
            duplicateWarning: true,
            existingSnapshotId: existing.id,
            fetchedAt: existing.fetchedAt,
            period: { fromDate: period.fromDate, toDate: period.toDate, label: period.label },
          });
          return;
        }
      } catch (err) {
        console.error('Duplicate-snapshot check failed (continuing with extraction):', err);
      }
    }

    let chartLockKey: string | null = null;
    let voucherLockKey: string | null = null;
    let chartLockAcquired = false;
    let voucherLockAcquired = false;
    let stage = 'preparing report drill-down';
    let chartResult: Awaited<ReturnType<typeof extractChartOfAccounts>> | null = null;
    let voucherResult: Awaited<ReturnType<typeof extractVouchers>> | null = null;
    try {
      let activityPeriod = period;
      if (reportType === 'BALANCE_SHEET') {
        stage = 'loading Balance Sheet financial-year dates';
        const companyDatesResponse = await postRawRequest(
          buildCompanyAccountingDatesRequest(companyName),
          { fetchFn: deps.tallyFetchFn },
        );
        const companyDates = parseCompanyAccountingDates(
          companyDatesResponse.rawResponse,
          companyName,
        );
        activityPeriod = balanceSheetActivityPeriod(
          period.toDate,
          companyDates.startingFrom,
          companyDates.booksFrom,
        );
      }

      chartLockKey = `${companyName}::${activityPeriod.fromDate}::${activityPeriod.toDate}`;
      voucherLockKey = chartLockKey;
      if (chartExtractionsInFlight.has(chartLockKey) || voucherExtractionsInFlight.has(voucherLockKey)) {
        res.status(409).json({
          error: {
            message: `A chart or voucher extraction for "${companyName}" ` +
              `(${activityPeriod.fromDate} to ${activityPeriod.toDate}) is already in progress. Try again shortly.`,
          },
        });
        return;
      }
      chartExtractionsInFlight.add(chartLockKey);
      chartLockAcquired = true;
      voucherExtractionsInFlight.add(voucherLockKey);
      voucherLockAcquired = true;

      stage = 'extracting the Chart of Accounts';
      chartResult = await extractChartOfAccounts({
        companyName,
        balanceWindow: activityPeriod,
        pool: deps.pool,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });
      const { rawResponse: voucherCompaniesXml } = await fetchCompanyList({
        fetchFn: deps.tallyFetchFn,
      });
      const voucherCompanies = parseCompanyList(voucherCompaniesXml);
      if (voucherCompanies.length !== 1 || voucherCompanies[0] !== companyName) {
        res.status(409).json({
          error: {
            message: `Voucher extraction was stopped because "${companyName}" is no longer ` +
              'the only company loaded in TallyPrime. The chart extraction was saved.',
          },
        });
        return;
      }
      stage = 'extracting vouchers';
      voucherResult = await extractVouchers({
        companyName,
        period: activityPeriod,
        pool: deps.pool,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });
      stage = 'matching voucher entries to the chart';
      const matchingResult = await matchVoucherExtractionLedgerEntries(
        deps.pool,
        voucherResult.extractionId,
        chartResult.extractionId,
      );

      const { rawResponse: reportCompaniesXml } = await fetchCompanyList({
        fetchFn: deps.tallyFetchFn,
      });
      const reportCompanies = parseCompanyList(reportCompaniesXml);
      if (reportCompanies.length !== 1 || reportCompanies[0] !== companyName) {
        res.status(409).json({
          error: {
            message: `Report extraction was stopped because "${companyName}" is no longer ` +
              'the only company loaded in TallyPrime. The chart and voucher extractions were saved.',
          },
        });
        return;
      }

      stage = 'extracting the report';
      const result = await extractReport(reportType, {
        companyName,
        period,
        pool: deps.pool,
        detail: true,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });

      res.json({
        snapshotId: result.snapshotId,
        reportType: result.reportType,
        status: result.status,
        period: { fromDate: period.fromDate, toDate: period.toDate, label: period.label },
        ...(reportType === 'BALANCE_SHEET' ? { asOfDate: period.toDate } : {}),
        lineCount: result.lineCount,
        numericCount: result.numericCount,
        blankCount: result.blankCount,
        detailCount: result.detailCount,
        detailMismatches: result.detailMismatches,
        activityEvidence: result.activityEvidence,
        drilldown: {
          status: chartResult.status === 'OK' ? 'READY' : 'PARTIAL',
          chartExtractionId: chartResult.extractionId,
          chartStatus: chartResult.status,
          groupCount: chartResult.groupCount,
          ledgerCount: chartResult.ledgerCount,
          chartIssueCount: chartResult.issueCount,
          voucherExtractionId: voucherResult.extractionId,
          voucherStatus: voucherResult.status,
          voucherPeriod: {
            fromDate: activityPeriod.fromDate,
            toDate: activityPeriod.toDate,
            label: activityPeriod.label,
          },
          voucherCount: voucherResult.total,
          inRangeVoucherCount: voucherResult.inRange,
          entryCount: voucherResult.entryCount,
          matchedEntryCount: matchingResult.matched,
          ambiguousEntryCount: matchingResult.ambiguous,
          unmatchedEntryCount: matchingResult.unmatched,
        },
      });
    } catch (err) {
      console.error(`Report extraction failed during ${stage}:`, err);
      const savedEvidence = [
        chartResult ? `Chart extraction #${chartResult.extractionId} was saved.` : '',
        voucherResult ? `Voucher extraction #${voucherResult.extractionId} was saved.` : '',
      ].filter(Boolean).join(' ');
      const message = `Report extraction stopped during ${stage}; no successful report snapshot was produced.` +
        (savedEvidence ? ` ${savedEvidence}` : '') +
        ` ${tallyOperationErrorMessage(err)}`;
      if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message } });
      } else if (err instanceof TallyResponseError || err instanceof TallyParseError) {
        res.status(502).json({ error: { message } });
      } else if (err instanceof FinancialYearRangeError) {
        res.status(409).json({ error: { message: err.message } });
      } else {
        res.status(500).json({ error: { message: `${message} An internal error occurred.` } });
      }
    } finally {
      extractionsInFlight.delete(inFlightKey);
      if (chartLockAcquired && chartLockKey !== null) chartExtractionsInFlight.delete(chartLockKey);
      if (voucherLockAcquired && voucherLockKey !== null) voucherExtractionsInFlight.delete(voucherLockKey);
    }
  }));

  app.get('/api/snapshots', asyncRoute(async (req, res) => {
    const { companyName, reportType, status } = req.query;
    if (reportType !== undefined && reportType !== 'PROFIT_AND_LOSS' && reportType !== 'BALANCE_SHEET') {
      res.status(400).json({ error: { message: '"reportType" must be "PROFIT_AND_LOSS" or "BALANCE_SHEET".' } });
      return;
    }
    const VALID_STATUSES = ['PENDING', 'OK', 'NO_DATA', 'ERROR'];
    if (status !== undefined && !VALID_STATUSES.includes(status as string)) {
      res.status(400).json({ error: { message: `"status" must be one of ${VALID_STATUSES.join(', ')}.` } });
      return;
    }
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    try {
      const result = await listSnapshots(
        deps.pool,
        {
          companyName: typeof companyName === 'string' ? companyName : undefined,
          reportType: reportType as ReportType | undefined,
          status: status as SnapshotSummary['status'] | undefined,
        },
        limit,
        offset,
      );
      res.json(result);
    } catch (err) {
      console.error('Listing snapshots failed:', err);
      res.status(500).json({ error: { message: 'Could not list snapshots.' } });
    }
  }));

  // registered before /api/snapshots/:id so "companies" isn't swallowed by the :id param
  app.get('/api/snapshots/companies', asyncRoute(async (_req, res) => {
    try {
      const companies = await listSnapshotCompanies(deps.pool);
      res.json({ companies });
    } catch (err) {
      console.error('Listing snapshot companies failed:', err);
      res.status(500).json({ error: { message: 'Could not list companies.' } });
    }
  }));

  app.get('/api/snapshots/:id', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }

    try {
      const snapshot = await getSnapshotById(deps.pool, id);
      if (!snapshot) {
        res.status(404).json({ error: { message: `No snapshot found with id ${id}.` } });
        return;
      }

      const lines = await loadSnapshotLines(deps.pool, id);
      const detailLines = await loadSnapshotDetails(deps.pool, id);
      const detailMismatches = detailLines.length > 0
        ? checkParentChildTotals({ summary: lines, details: detailLines })
          .filter((c) => c.difference !== null && c.difference !== '0.00')
        : [];

      res.json({
        ...snapshot,
        ...(snapshot.reportType === 'BALANCE_SHEET' ? { asOfDate: snapshot.toDate } : {}),
        lines,
        detailLines,
        detailMismatches,
      });
    } catch (err) {
      console.error('Loading snapshot detail failed:', err);
      res.status(500).json({ error: { message: 'Could not load the snapshot.' } });
    }
  }));

  // only the links already stored for this exact snapshot — never falls back to a "latest" chart or matches names
  app.get('/api/snapshots/:id/chart-drilldown', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const result = await getSnapshotChartDrilldown(deps.pool, id);
      if (!result) {
        res.status(404).json({ error: { message: `No snapshot found with id ${id}.` } });
        return;
      }
      res.json(result);
    } catch (err) {
      if (err instanceof SnapshotChartDrilldownError) {
        const status = err.code === 'SNAPSHOT_NOT_OK' ? 409 : 400;
        res.status(status).json({ error: { message: err.message } });
        return;
      }
      console.error('Loading report chart drill-down failed:', err);
      res.status(500).json({ error: { message: 'Could not load this snapshot\'s chart drill-down.' } });
    }
  }));

  // scoped server-side to the snapshot's immutable chart link, company, report dates, and matched ledger
  app.get('/api/snapshots/:id/chart-ledgers/:ledgerId/vouchers', asyncRoute(async (req, res) => {
    const snapshotId = Number(req.params.id);
    const chartLedgerId = Number(req.params.ledgerId);
    if (!Number.isInteger(snapshotId) || snapshotId <= 0 || !Number.isInteger(chartLedgerId) || chartLedgerId <= 0) {
      res.status(400).json({ error: { message: '"id" and "ledgerId" must be positive integers.' } });
      return;
    }
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const month = parseMonthParam(req.query.month);
    if (month === null) {
      res.status(400).json({ error: { message: '"month" must be a first-of-month date (YYYY-MM-01).' } });
      return;
    }
    try {
      const result = await getSnapshotLedgerVouchers(deps.pool, snapshotId, chartLedgerId, limit, offset, month);
      res.json(result);
    } catch (err) {
      if (err instanceof SnapshotChartDrilldownError) {
        const status = err.code === 'SNAPSHOT_NOT_FOUND' ? 404
          : err.code === 'LEDGER_NOT_IN_LINKED_CHART' || err.code === 'LEDGER_NOT_IN_MATCHED_GROUP' ? 404
            : err.code === 'SNAPSHOT_NOT_OK' || err.code === 'SNAPSHOT_NOT_LINKED' ||
                err.code === 'CHART_PERIOD_UNAVAILABLE' ? 409
              : 400;
        res.status(status).json({ error: { message: err.message } });
        return;
      }
      if (err instanceof Error && err.message.startsWith('chart_ledgers.id=')) {
        res.status(404).json({ error: { message: 'This ledger is not present in the linked chart extraction.' } });
        return;
      }
      console.error('Loading report ledger vouchers failed:', err);
      res.status(500).json({ error: { message: 'Could not load vouchers for this report ledger.' } });
    }
  }));

  app.get('/api/snapshots/:id/chart-ledgers/:ledgerId/voucher-months', asyncRoute(async (req, res) => {
    const snapshotId = Number(req.params.id);
    const chartLedgerId = Number(req.params.ledgerId);
    if (!Number.isInteger(snapshotId) || snapshotId <= 0 || !Number.isInteger(chartLedgerId) || chartLedgerId <= 0) {
      res.status(400).json({ error: { message: '"id" and "ledgerId" must be positive integers.' } });
      return;
    }
    try {
      const result = await getSnapshotLedgerVoucherMonths(deps.pool, snapshotId, chartLedgerId);
      res.json(result);
    } catch (err) {
      if (err instanceof SnapshotChartDrilldownError) {
        const status = err.code === 'SNAPSHOT_NOT_FOUND' ? 404
          : err.code === 'LEDGER_NOT_IN_LINKED_CHART' || err.code === 'LEDGER_NOT_IN_MATCHED_GROUP' ? 404
            : err.code === 'SNAPSHOT_NOT_OK' || err.code === 'SNAPSHOT_NOT_LINKED' ||
                err.code === 'CHART_PERIOD_UNAVAILABLE' ? 409
              : 400;
        res.status(status).json({ error: { message: err.message } });
        return;
      }
      if (err instanceof Error && err.message.startsWith('chart_ledgers.id=')) {
        res.status(404).json({ error: { message: 'This ledger is not present in the linked chart extraction.' } });
        return;
      }
      console.error('Loading report ledger voucher months failed:', err);
      res.status(500).json({ error: { message: 'Could not load monthly voucher summary for this report ledger.' } });
    }
  }));

  app.get('/api/snapshots/:id/chart-ledger-voucher-counts', asyncRoute(async (req, res) => {
    const snapshotId = Number(req.params.id);
    if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const result = await getSnapshotLedgerVoucherCounts(deps.pool, snapshotId);
      res.json(result);
    } catch (err) {
      if (err instanceof SnapshotChartDrilldownError) {
        const status = err.code === 'SNAPSHOT_NOT_FOUND' ? 404
          : err.code === 'SNAPSHOT_NOT_OK' || err.code === 'SNAPSHOT_NOT_LINKED' ||
              err.code === 'CHART_PERIOD_UNAVAILABLE' ? 409
            : 400;
        res.status(status).json({ error: { message: err.message } });
        return;
      }
      console.error('Loading snapshot ledger voucher counts failed:', err);
      res.status(500).json({ error: { message: 'Could not load ledger voucher counts for this snapshot.' } });
    }
  }));

  const validationsInFlight = new Set<number>();

  app.post('/api/validate', asyncRoute(async (req, res) => {
    const requestedSnapshotId = Number((req.body as Record<string, unknown> | null)?.snapshotId);
    if (!Number.isInteger(requestedSnapshotId) || requestedSnapshotId <= 0) {
      res.status(400).json({ error: { message: '"snapshotId" is required and must be a positive integer.' } });
      return;
    }

    if (validationsInFlight.has(requestedSnapshotId)) {
      res.status(409).json({
        error: { message: `A validation for snapshot #${requestedSnapshotId} is already in progress.` },
      });
      return;
    }

    validationsInFlight.add(requestedSnapshotId);
    try {
      const result = await validateReport(undefined, {
        snapshotId: requestedSnapshotId,
        pool: deps.pool,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });

      res.json({ requestedSnapshotId, ...result });
    } catch (err) {
      console.error('Validation failed:', err);
      if (err instanceof SnapshotNotFoundError) {
        // distinguishes "doesn't exist" (404) from "exists but isn't OK" (409) by message text
        const status = err.message.includes('has status') ? 409 : 404;
        res.status(status).json({ error: { message: err.message } });
      } else if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else if (err instanceof TallyResponseError || err instanceof TallyParseError) {
        res.status(502).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else {
        res.status(500).json({ error: { message: 'Validation failed due to an internal error.' } });
      }
    } finally {
      validationsInFlight.delete(requestedSnapshotId);
    }
  }));

  // voucher requests aren't company-targeted, so require exactly one company loaded before sending to Tally
  app.post('/api/voucher-extractions', asyncRoute(async (req, res) => {
    const parsed = parseVoucherExtractionRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: { message: parsed.message } });
      return;
    }

    const { companyName, period } = parsed.value;
    const inFlightKey = `${companyName}::${period.fromDate}::${period.toDate}`;
    if (voucherExtractionsInFlight.has(inFlightKey)) {
      res.status(409).json({
        error: {
          message: `A voucher extraction for "${companyName}" (${period.fromDate} to ${period.toDate}) is already in progress.`,
        },
      });
      return;
    }
    voucherExtractionsInFlight.add(inFlightKey);

    try {
      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });
      const loadedCompanies = parseCompanyList(rawResponse);
      if (loadedCompanies.length !== 1 || loadedCompanies[0] !== companyName) {
        res.status(409).json({
          error: {
            message: `Voucher extraction requires "${companyName}" to be the only company loaded in TallyPrime ` +
              `(loaded: ${loadedCompanies.length > 0 ? loadedCompanies.join(', ') : 'none'}). ` +
              'Close other companies and try again to avoid saving data under the wrong company.',
          },
        });
        return;
      }

      const result = await extractVouchers({
        companyName,
        period,
        pool: deps.pool,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });
      res.json(result);
    } catch (err) {
      console.error('Voucher extraction failed:', err);
      if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else if (err instanceof TallyResponseError || err instanceof TallyParseError) {
        res.status(502).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else {
        res.status(500).json({ error: { message: 'Voucher extraction failed due to an internal error.' } });
      }
    } finally {
      voucherExtractionsInFlight.delete(inFlightKey);
    }
  }));

  const voucherMatchingInFlight = new Set<number>();

  app.post('/api/voucher-extractions/:id/match', asyncRoute(async (req, res) => {
    const voucherExtractionId = Number(req.params.id);
    const chartExtractionId = Number(
      (req.body as Record<string, unknown> | null)?.chartExtractionId,
    );
    if (!Number.isInteger(voucherExtractionId) || voucherExtractionId <= 0 ||
        !Number.isInteger(chartExtractionId) || chartExtractionId <= 0) {
      res.status(400).json({
        error: {
          message: '"id" and "chartExtractionId" must be positive integers; both extraction IDs are required.',
        },
      });
      return;
    }

    if (voucherMatchingInFlight.has(voucherExtractionId)) {
      res.status(409).json({
        error: { message: `Voucher extraction #${voucherExtractionId} is already being matched.` },
      });
      return;
    }
    voucherMatchingInFlight.add(voucherExtractionId);

    try {
      const result = await matchVoucherExtractionLedgerEntries(
        deps.pool, voucherExtractionId, chartExtractionId,
      );
      res.json({
        voucherExtractionId,
        chartExtractionId,
        totalEntries: result.attempted,
        matched: result.matched,
        ambiguous: result.ambiguous,
        unmatched: result.unmatched,
      });
    } catch (err) {
      if (err instanceof VoucherChartCompanyMismatchError) {
        res.status(409).json({ error: { message: err.message } });
      } else if (err instanceof Error &&
          (err.message.startsWith('voucher_extractions.id=') ||
           err.message.startsWith('chart_extractions.id='))) {
        res.status(404).json({ error: { message: err.message } });
      } else {
        console.error('Matching voucher extraction to Chart of Accounts failed:', err);
        res.status(500).json({ error: { message: 'Could not match this voucher extraction.' } });
      }
    } finally {
      voucherMatchingInFlight.delete(voucherExtractionId);
    }
  }));

  app.get('/api/voucher-extractions', asyncRoute(async (req, res) => {
    const { companyName } = req.query;
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    try {
      const result = await listVoucherExtractions(
        deps.pool,
        { companyName: typeof companyName === 'string' ? companyName : undefined },
        limit,
        offset,
      );
      res.json(result);
    } catch (err) {
      console.error('Listing voucher extractions failed:', err);
      res.status(500).json({ error: { message: 'Could not list voucher extractions.' } });
    }
  }));

  app.get('/api/voucher-extractions/:id', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const extraction = await getVoucherExtractionById(deps.pool, id);
      if (!extraction) {
        res.status(404).json({ error: { message: `No voucher extraction found with id ${id}.` } });
        return;
      }
      res.json(extraction);
    } catch (err) {
      console.error('Loading voucher extraction failed:', err);
      res.status(500).json({ error: { message: 'Could not load the voucher extraction.' } });
    }
  }));

  // browsed per extraction, never as one flat "all vouchers for this company" list — guids can repeat across extractions
  app.get('/api/voucher-extractions/:id/vouchers', asyncRoute(async (req, res) => {
    const extractionId = Number(req.params.id);
    if (!Number.isInteger(extractionId) || extractionId <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    const { voucherType, search } = req.query;
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    try {
      const result = await listVouchers(
        deps.pool,
        extractionId,
        {
          voucherType: typeof voucherType === 'string' ? voucherType : undefined,
          search: typeof search === 'string' ? search : undefined,
        },
        limit,
        offset,
      );
      res.json(result);
    } catch (err) {
      console.error('Listing vouchers failed:', err);
      res.status(500).json({ error: { message: 'Could not list vouchers.' } });
    }
  }));

  app.get('/api/voucher-extractions/:id/vouchers/:voucherId', asyncRoute(async (req, res) => {
    const extractionId = Number(req.params.id);
    const voucherId = Number(req.params.voucherId);
    if (!Number.isInteger(extractionId) || extractionId <= 0 || !Number.isInteger(voucherId) || voucherId <= 0) {
      res.status(400).json({ error: { message: '"id" and "voucherId" must be positive integers.' } });
      return;
    }
    try {
      const voucher = await getVoucherById(deps.pool, extractionId, voucherId);
      if (!voucher) {
        res.status(404).json({
          error: { message: `No voucher found with id ${voucherId} in extraction #${extractionId}.` },
        });
        return;
      }
      res.json(voucher);
    } catch (err) {
      console.error('Loading voucher failed:', err);
      res.status(500).json({ error: { message: 'Could not load the voucher.' } });
    }
  }));

  const reconciliationsInFlight = new Set<number>();

  app.post('/api/reconcile', asyncRoute(async (req, res) => {
    const requestedSnapshotId = Number((req.body as Record<string, unknown> | null)?.snapshotId);
    if (!Number.isInteger(requestedSnapshotId) || requestedSnapshotId <= 0) {
      res.status(400).json({ error: { message: '"snapshotId" is required and must be a positive integer.' } });
      return;
    }

    if (reconciliationsInFlight.has(requestedSnapshotId)) {
      res.status(409).json({
        error: { message: `A reconciliation for snapshot #${requestedSnapshotId} is already in progress.` },
      });
      return;
    }

    reconciliationsInFlight.add(requestedSnapshotId);
    try {
      const snapshot = await getSnapshotById(deps.pool, requestedSnapshotId);
      if (!snapshot) {
        res.status(404).json({ error: { message: `No snapshot found with id ${requestedSnapshotId}.` } });
        return;
      }
      if (snapshot.reportType !== 'PROFIT_AND_LOSS' && snapshot.reportType !== 'BALANCE_SHEET') {
        res.status(400).json({
          error: { message: 'Reconciliation supports Profit & Loss and Balance Sheet snapshots only.' },
        });
        return;
      }
      if (snapshot.status !== 'OK') {
        res.status(409).json({
          error: { message: `Snapshot #${requestedSnapshotId} has status ${snapshot.status}; only OK snapshots can be reconciled.` },
        });
        return;
      }

      const identity = {
        id: snapshot.id,
        companyName: snapshot.companyName,
        fromDate: snapshot.fromDate,
        toDate: snapshot.toDate,
      };
      if (snapshot.reportType === 'BALANCE_SHEET') {
        const result = await reconcileBalanceSheetSnapshot(deps.pool, identity);
        res.json({ requestedSnapshotId, ...result });
        return;
      }
      const result = await reconcileSnapshot(deps.pool, identity);
      res.json({ requestedSnapshotId, reportType: 'PROFIT_AND_LOSS', ...result });
    } catch (err) {
      console.error('Reconciliation failed:', err);
      if (err instanceof ReconcileInputError) {
        res.status(409).json({ error: { message: err.message } });
      } else {
        res.status(500).json({ error: { message: 'Reconciliation failed due to an internal error.' } });
      }
    } finally {
      reconciliationsInFlight.delete(requestedSnapshotId);
    }
  }));

  app.get('/api/snapshots/:id/pnl-ledger-vouchers', asyncRoute(async (req, res) => {
    const snapshotId = Number(req.params.id);
    if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    const ledgerName = req.query.ledgerName;
    if (typeof ledgerName !== 'string' || ledgerName.length === 0) {
      res.status(400).json({ error: { message: '"ledgerName" is required.' } });
      return;
    }
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    try {
      const snapshot = await getSnapshotById(deps.pool, snapshotId);
      if (!snapshot) {
        res.status(404).json({ error: { message: `No snapshot found with id ${snapshotId}.` } });
        return;
      }
      if (snapshot.reportType !== 'PROFIT_AND_LOSS') {
        res.status(400).json({ error: { message: 'Ledger drill-down is available for Profit & Loss snapshots only.' } });
        return;
      }
      if (snapshot.status !== 'OK') {
        res.status(409).json({ error: { message: `Snapshot #${snapshotId} has status ${snapshot.status}; only OK snapshots can be drilled into.` } });
        return;
      }
      const vx = await findCoveringVoucherExtraction(deps.pool, snapshot.companyName, snapshot.fromDate, snapshot.toDate);
      if (vx === null) {
        res.status(409).json({ error: { message: `No OK voucher extraction covering ${snapshot.fromDate} to ${snapshot.toDate} for "${snapshot.companyName}".` } });
        return;
      }
      const result = await getPnlLedgerVouchers(
        deps.pool, vx.id, ledgerName, snapshot.fromDate, snapshot.toDate, limit, offset,
      );
      res.json({ snapshotId, ...result });
    } catch (err) {
      console.error('Loading P&L ledger vouchers failed:', err);
      res.status(500).json({ error: { message: 'Could not load vouchers for this ledger.' } });
    }
  }));

  const voucherDiffInFlight = new Set<string>();


  app.post('/api/snapshots/:id/voucher-diff', asyncRoute(async (req, res) => {
    if (process.env.ENABLE_VOUCHER_DIFF !== 'true') {
      res.status(404).json({ error: { message: 'Voucher diff is not enabled.' } });
      return;
    }
    const snapshotId = Number(req.params.id);
    if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    const body = req.body as Record<string, unknown> | null;
    const ledgerName = body?.ledgerName;
    if (typeof ledgerName !== 'string' || ledgerName.length === 0) {
      res.status(400).json({ error: { message: '"ledgerName" is required.' } });
      return;
    }
    const tallyLiveAmount = body?.tallyLiveAmount ?? null;
    if (tallyLiveAmount !== null && typeof tallyLiveAmount !== 'string') {
      res.status(400).json({ error: { message: '"tallyLiveAmount" must be a string or null.' } });
      return;
    }

    const lockKey = `${snapshotId}::${ledgerName}`;
    if (voucherDiffInFlight.has(lockKey)) {
      res.status(409).json({
        error: { message: `A voucher diff for snapshot #${snapshotId}, ledger "${ledgerName}" is already in progress.` },
      });
      return;
    }
    voucherDiffInFlight.add(lockKey);

    try {
      const snapshot = await getSnapshotById(deps.pool, snapshotId);
      if (!snapshot) {
        res.status(404).json({ error: { message: `No snapshot found with id ${snapshotId}.` } });
        return;
      }
      if (snapshot.reportType !== 'PROFIT_AND_LOSS' && snapshot.reportType !== 'BALANCE_SHEET') {
        res.status(400).json({ error: { message: 'Voucher diff is available for Profit & Loss and Balance Sheet snapshots only.' } });
        return;
      }
      if (snapshot.status !== 'OK') {
        res.status(409).json({
          error: { message: `Snapshot #${snapshotId} has status ${snapshot.status}; only OK snapshots can be drilled into.` },
        });
        return;
      }

      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });
      const loadedCompanies = parseCompanyList(rawResponse);
      if (loadedCompanies.length !== 1 || loadedCompanies[0] !== snapshot.companyName) {
        res.status(409).json({
          error: {
            message: `Voucher diff requires "${snapshot.companyName}" to be the only company loaded in TallyPrime ` +
              `(loaded: ${loadedCompanies.length > 0 ? loadedCompanies.join(', ') : 'none'}). ` +
              'Close other companies and try again to avoid diffing against the wrong company\'s vouchers.',
          },
        });
        return;
      }

      const result = snapshot.reportType === 'BALANCE_SHEET'
        ? await runLiveBsVoucherDiff(
            deps.pool,
            {
              companyName: snapshot.companyName,
              fromDate: snapshot.fromDate,
              toDate: snapshot.toDate,
              ledgerName,
              tallyLiveAmount,
            },
            { fetchFn: deps.tallyFetchFn },
          )
        : await runLiveVoucherDiff(
            deps.pool,
            {
              snapshotId,
              companyName: snapshot.companyName,
              fromDate: snapshot.fromDate,
              toDate: snapshot.toDate,
              ledgerName,
              tallyLiveAmount,
            },
            { fetchFn: deps.tallyFetchFn },
          );
      res.json({ snapshotId, reportType: snapshot.reportType, ...result });
    } catch (err) {
      console.error('Voucher diff failed:', err);
      if (err instanceof VoucherDiffInputError) {
        res.status(409).json({ error: { message: err.message } });
      } else if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else if (err instanceof TallyResponseError || err instanceof TallyParseError) {
        res.status(502).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else {
        res.status(500).json({ error: { message: 'Voucher diff failed due to an internal error.' } });
      }
    } finally {
      voucherDiffInFlight.delete(lockKey);
    }
  }));

  app.get('/api/validation-runs', asyncRoute(async (req, res) => {
    const { companyName, reportType, status } = req.query;
    if (reportType !== undefined && reportType !== 'PROFIT_AND_LOSS' && reportType !== 'BALANCE_SHEET') {
      res.status(400).json({ error: { message: '"reportType" must be "PROFIT_AND_LOSS" or "BALANCE_SHEET".' } });
      return;
    }
    const VALID_STATUSES = ['PASS', 'FAIL', 'INCONCLUSIVE', 'ERROR'];
    if (status !== undefined && !VALID_STATUSES.includes(status as string)) {
      res.status(400).json({ error: { message: `"status" must be one of ${VALID_STATUSES.join(', ')}.` } });
      return;
    }
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    try {
      const result = await listValidationRuns(
        deps.pool,
        {
          companyName: typeof companyName === 'string' ? companyName : undefined,
          reportType: reportType as ReportType | undefined,
          status: status as ValidationRunStatus | undefined,
        },
        limit,
        offset,
      );
      res.json(result);
    } catch (err) {
      console.error('Listing validation runs failed:', err);
      res.status(500).json({ error: { message: 'Could not list validation runs.' } });
    }
  }));

  // reads the stored detail_json verbatim — never re-runs validation or calls Tally
  app.get('/api/validation-runs/:id', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }

    try {
      const detail = await getValidationRunDetail(deps.pool, id);
      if (!detail) {
        res.status(404).json({ error: { message: `No validation run found with id ${id}.` } });
        return;
      }
      res.json(detail);
    } catch (err) {
      console.error('Loading validation run detail failed:', err);
      res.status(500).json({ error: { message: 'Could not load validation run detail.' } });
    }
  }));

  app.get('/api/chart-ledgers/:id/vouchers', asyncRoute(async (req, res) => {
    const chartLedgerId = Number(req.params.id);
    if (!Number.isInteger(chartLedgerId) || chartLedgerId <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const month = parseMonthParam(req.query.month);
    if (month === null) {
      res.status(400).json({ error: { message: '"month" must be a first-of-month date (YYYY-MM-01).' } });
      return;
    }
    try {
      const result = await getLedgerVouchers(deps.pool, chartLedgerId, limit, offset, undefined, month);
      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith(`chart_ledgers.id=${chartLedgerId} does not exist`)) {
        res.status(404).json({ error: { message: `No chart ledger found with id ${chartLedgerId}.` } });
        return;
      }
      console.error('Listing ledger vouchers failed:', err);
      res.status(500).json({ error: { message: 'Could not list vouchers for this chart ledger.' } });
    }
  }));

  app.get('/api/chart-ledgers/:id/voucher-months', asyncRoute(async (req, res) => {
    const chartLedgerId = Number(req.params.id);
    if (!Number.isInteger(chartLedgerId) || chartLedgerId <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const result = await getLedgerVoucherMonths(deps.pool, chartLedgerId);
      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith(`chart_ledgers.id=${chartLedgerId} does not exist`)) {
        res.status(404).json({ error: { message: `No chart ledger found with id ${chartLedgerId}.` } });
        return;
      }
      console.error('Listing ledger voucher months failed:', err);
      res.status(500).json({ error: { message: 'Could not list monthly voucher summary for this chart ledger.' } });
    }
  }));

  app.post('/api/chart-extractions', asyncRoute(async (req, res) => {
    const parsed = parseChartExtractionRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: { message: parsed.message } });
      return;
    }
    const { companyName, balanceWindow } = parsed.value;
    const inFlightKey = `${companyName}::${balanceWindow.fromDate}::${balanceWindow.toDate}`;
    if (chartExtractionsInFlight.has(inFlightKey)) {
      res.status(409).json({
        error: {
          message: `A chart extraction for "${companyName}" (${balanceWindow.fromDate} to ${balanceWindow.toDate}) is already in progress.`,
        },
      });
      return;
    }

    chartExtractionsInFlight.add(inFlightKey);
    try {
      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });
      const loadedCompanies = parseCompanyList(rawResponse);
      if (loadedCompanies.length !== 1 || loadedCompanies[0] !== companyName) {
        res.status(409).json({
          error: {
            message: `Chart extraction requires "${companyName}" to be the only company loaded in TallyPrime ` +
              `(loaded: ${loadedCompanies.length > 0 ? loadedCompanies.join(', ') : 'none'}). ` +
              'Close other companies and try again to avoid saving data under the wrong company.',
          },
        });
        return;
      }

      const result = await extractChartOfAccounts({
        companyName,
        balanceWindow,
        pool: deps.pool,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });
      if (result.status !== 'OK') {
        res.json({
          ...result,
          voucherMatching: {
            status: 'SKIPPED',
            voucherExtractionId: null,
            totalEntries: 0,
            matched: 0,
            ambiguous: 0,
            unmatched: 0,
            message: 'Voucher extraction and matching were skipped because the chart extraction is incomplete.',
          },
        });
        return;
      }

      try {
        const { rawResponse: currentCompaniesXml } = await fetchCompanyList({
          fetchFn: deps.tallyFetchFn,
        });
        const currentCompanies = parseCompanyList(currentCompaniesXml);
        if (currentCompanies.length !== 1 || currentCompanies[0] !== companyName) {
          res.json({
            ...result,
            voucherMatching: {
              status: 'FAILED',
              voucherExtractionId: null,
              totalEntries: 0,
              matched: 0,
              ambiguous: 0,
              unmatched: 0,
              message: `Chart extraction succeeded, but voucher extraction was stopped because "${companyName}" is no longer the only company loaded in TallyPrime.`,
            },
          });
          return;
        }

        const voucherLockKey = inFlightKey;
        if (voucherExtractionsInFlight.has(voucherLockKey)) {
          res.json({
            ...result,
            voucherMatching: {
              status: 'FAILED',
              voucherExtractionId: null,
              totalEntries: 0,
              matched: 0,
              ambiguous: 0,
              unmatched: 0,
              message: 'A voucher extraction for this company and date range is already in progress.',
            },
          });
          return;
        }
        voucherExtractionsInFlight.add(voucherLockKey);
        try {
          const voucherResult = await extractVouchers({
            companyName,
            period: balanceWindow,
            pool: deps.pool,
            fetchOptions: { fetchFn: deps.tallyFetchFn },
          });
          const matchingResult = await matchSavedVoucherEntriesForChartExtraction(
            deps.pool, result.extractionId,
          );
          res.json({
            ...result,
            voucherMatching: {
              status: 'COMPLETED',
              voucherExtractionId: voucherResult.extractionId,
              totalEntries: matchingResult.attempted,
              matched: matchingResult.matched,
              ambiguous: matchingResult.ambiguous,
              unmatched: matchingResult.unmatched,
              periodCheck: voucherResult.periodCheck,
              periodNote: voucherResult.periodNote,
            },
          });
        } finally {
          voucherExtractionsInFlight.delete(voucherLockKey);
        }
      } catch (err) {
        console.error('Automatic voucher extraction/matching after chart extraction failed:', err);
        res.json({
          ...result,
          voucherMatching: {
            status: 'FAILED',
            voucherExtractionId: null,
            totalEntries: 0,
            matched: 0,
            ambiguous: 0,
            unmatched: 0,
            message: tallyOperationErrorMessage(err),
          },
        });
      }
    } catch (err) {
      console.error('Chart extraction failed:', err);
      if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else if (err instanceof TallyResponseError || err instanceof TallyParseError) {
        res.status(502).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else {
        res.status(500).json({ error: { message: 'Chart extraction failed due to an internal error.' } });
      }
    } finally {
      chartExtractionsInFlight.delete(inFlightKey);
    }
  }));

  app.get('/api/chart-extractions', asyncRoute(async (req, res) => {
    const { companyName } = req.query;
    const limit = clampInt(req.query.limit, 20, 1, 100);
    const offset = clampInt(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    try {
      const result = await listChartExtractions(
        deps.pool,
        { companyName: typeof companyName === 'string' ? companyName : undefined },
        limit,
        offset,
      );
      res.json(result);
    } catch (err) {
      console.error('Listing chart extractions failed:', err);
      res.status(500).json({ error: { message: 'Could not list chart extractions.' } });
    }
  }));

  app.get('/api/chart-extractions/:id', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const detail = await getChartExtractionDetail(deps.pool, id);
      if (!detail) {
        res.status(404).json({ error: { message: `No chart extraction found with id ${id}.` } });
        return;
      }
      res.json(detail);
    } catch (err) {
      console.error('Loading chart extraction detail failed:', err);
      res.status(500).json({ error: { message: 'Could not load the chart extraction.' } });
    }
  }));

  app.get('/api/chart-extractions/:id/tree', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const detail = await getChartExtractionDetail(deps.pool, id);
      if (!detail) {
        res.status(404).json({ error: { message: `No chart extraction found with id ${id}.` } });
        return;
      }
      const tree = await getChartTree(deps.pool, id);
      res.json(tree);
    } catch (err) {
      console.error('Loading chart tree failed:', err);
      res.status(500).json({ error: { message: 'Could not load the chart tree.' } });
    }
  }));

  // Standalone leaf dataset — unlike chart extraction, this never triggers voucher extraction or matching.
  app.post('/api/stock-extractions', asyncRoute(async (req, res) => {
    const parsed = parseStockExtractionRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: { message: parsed.message } });
      return;
    }
    const { companyName, balanceWindow } = parsed.value;
    const inFlightKey = `${companyName}::${balanceWindow.fromDate}::${balanceWindow.toDate}`;
    if (stockExtractionsInFlight.has(inFlightKey)) {
      res.status(409).json({
        error: {
          message: `A stock item extraction for "${companyName}" (${balanceWindow.fromDate} to ${balanceWindow.toDate}) is already in progress.`,
        },
      });
      return;
    }

    stockExtractionsInFlight.add(inFlightKey);
    try {
      const { rawResponse } = await fetchCompanyList({ fetchFn: deps.tallyFetchFn });
      const loadedCompanies = parseCompanyList(rawResponse);
      if (loadedCompanies.length !== 1 || loadedCompanies[0] !== companyName) {
        res.status(409).json({
          error: {
            message: `Stock item extraction requires "${companyName}" to be the only company loaded in TallyPrime ` +
              `(loaded: ${loadedCompanies.length > 0 ? loadedCompanies.join(', ') : 'none'}). ` +
              'Close other companies and try again to avoid saving data under the wrong company.',
          },
        });
        return;
      }

      const result = await extractStockItems({
        companyName,
        balanceWindow,
        pool: deps.pool,
        fetchOptions: { fetchFn: deps.tallyFetchFn },
      });
      res.json(result);
    } catch (err) {
      console.error('Stock item extraction failed:', err);
      if (err instanceof TallyConnectionError) {
        res.status(503).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else if (err instanceof TallyResponseError || err instanceof TallyParseError) {
        res.status(502).json({ error: { message: tallyOperationErrorMessage(err) } });
      } else {
        res.status(500).json({ error: { message: 'Stock item extraction failed due to an internal error.' } });
      }
    } finally {
      stockExtractionsInFlight.delete(inFlightKey);
    }
  }));

  app.get('/api/stock-extractions/:id', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const detail = await getStockExtractionDetail(deps.pool, id);
      if (!detail) {
        res.status(404).json({ error: { message: `No stock extraction found with id ${id}.` } });
        return;
      }
      res.json(detail);
    } catch (err) {
      console.error('Loading stock extraction failed:', err);
      res.status(500).json({ error: { message: 'Could not load the stock extraction.' } });
    }
  }));

  // Requires an exact company/date match to a stock extraction — returns null rather than guessing the nearest one.
  app.get('/api/snapshots/:id/stock', asyncRoute(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { message: '"id" must be a positive integer.' } });
      return;
    }
    try {
      const metadata = await getSnapshotChartDrilldown(deps.pool, id);
      if (!metadata) {
        res.status(404).json({ error: { message: `No snapshot found with id ${id}.` } });
        return;
      }
      const found = await findStockExtraction(deps.pool, {
        companyName: metadata.companyName,
        fromDate: metadata.fromDate,
        toDate: metadata.toDate,
      });
      if (!found) {
        res.json({
          companyName: metadata.companyName,
          fromDate: metadata.fromDate,
          toDate: metadata.toDate,
          stockExtractionId: null,
          items: null,
        });
        return;
      }
      const detail = await getStockExtractionDetail(deps.pool, found.id);
      res.json({
        companyName: metadata.companyName,
        fromDate: metadata.fromDate,
        toDate: metadata.toDate,
        stockExtractionId: found.id,
        items: detail?.items ?? [],
      });
    } catch (err) {
      if (err instanceof SnapshotChartDrilldownError) {
        const status = err.code === 'SNAPSHOT_NOT_OK' ? 409 : 400;
        res.status(status).json({ error: { message: err.message } });
        return;
      }
      console.error('Loading snapshot stock drill-down failed:', err);
      res.status(500).json({ error: { message: 'Could not load this snapshot\'s stock drill-down.' } });
    }
  }));

  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: { message: `Not found: ${req.method} ${req.path}` } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: { message: 'Internal server error' } });
  });

  return app;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'string' ? parseInt(value, 10) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** "?month=YYYY-MM-01" query param: undefined if absent, null if present but invalid. */
function parseMonthParam(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && /^\d{4}-\d{2}-01$/.test(value)) return value;
  return null;
}

/** The configured Tally host:port. Not a secret — safe to show in the UI. */
function tallyEndpoint(deps: AppDeps): string {
  const host = deps.tallyHost ?? process.env.TALLY_HOST ?? 'localhost';
  const port = deps.tallyPort ?? process.env.TALLY_PORT ?? '9000';
  return `${host}:${port}`;
}

function tallyErrorMessage(err: unknown): string {
  if (err instanceof TallyConnectionError) {
    return 'Could not reach TallyPrime. Check that it is running with the HTTP server enabled.';
  }
  if (err instanceof TallyResponseError) {
    return 'TallyPrime responded with an error.';
  }
  if (err instanceof TallyParseError) {
    return 'TallyPrime returned a response this application could not parse.';
  }
  return 'Unexpected error while contacting TallyPrime.';
}

function tallyOperationErrorMessage(err: unknown): string {
  if (err instanceof TallyConnectionError) {
    return 'Could not reach TallyPrime. Check that it is running with the HTTP server enabled.';
  }
  if (err instanceof TallyResponseError || err instanceof TallyParseError) {
    return err.message;
  }
  return 'Extraction failed due to an unexpected error.';
}

type ParsedExtractRequest =
  | { ok: true; value: { companyName: string; reportType: ReportType; period: Period; confirmDuplicate: boolean } }
  | { ok: false; message: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type ParsedChartExtractionRequest =
  | { ok: true; value: { companyName: string; balanceWindow: ReturnType<typeof fromExplicitDates> } }
  | { ok: false; message: string };

type ParsedVoucherExtractionRequest =
  | { ok: true; value: { companyName: string; period: Period } }
  | { ok: false; message: string };

function parseVoucherExtractionRequest(body: unknown): ParsedVoucherExtractionRequest {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.companyName !== 'string' || b.companyName.trim() === '') {
    return { ok: false, message: '"companyName" is required and must be a non-empty string.' };
  }
  if (typeof b.fromDate !== 'string' || !DATE_RE.test(b.fromDate)) {
    return { ok: false, message: '"fromDate" is required and must be YYYY-MM-DD.' };
  }
  if (typeof b.toDate !== 'string' || !DATE_RE.test(b.toDate)) {
    return { ok: false, message: '"toDate" is required and must be YYYY-MM-DD.' };
  }
  try {
    return {
      ok: true,
      value: {
        companyName: b.companyName.trim(),
        period: fromExplicitDates(b.fromDate, b.toDate),
      },
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid date range.' };
  }
}

function parseChartExtractionRequest(body: unknown): ParsedChartExtractionRequest {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.companyName !== 'string' || b.companyName.trim() === '') {
    return { ok: false, message: '"companyName" is required and must be a non-empty string.' };
  }
  if (typeof b.fromDate !== 'string' || !DATE_RE.test(b.fromDate)) {
    return { ok: false, message: '"fromDate" is required and must be YYYY-MM-DD.' };
  }
  if (typeof b.toDate !== 'string' || !DATE_RE.test(b.toDate)) {
    return { ok: false, message: '"toDate" is required and must be YYYY-MM-DD.' };
  }
  try {
    return {
      ok: true,
      value: {
        companyName: b.companyName.trim(),
        balanceWindow: fromExplicitDates(b.fromDate, b.toDate),
      },
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid date range.' };
  }
}

type ParsedStockExtractionRequest =
  | { ok: true; value: { companyName: string; balanceWindow: ReturnType<typeof fromExplicitDates> } }
  | { ok: false; message: string };

function parseStockExtractionRequest(body: unknown): ParsedStockExtractionRequest {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.companyName !== 'string' || b.companyName.trim() === '') {
    return { ok: false, message: '"companyName" is required and must be a non-empty string.' };
  }
  if (typeof b.fromDate !== 'string' || !DATE_RE.test(b.fromDate)) {
    return { ok: false, message: '"fromDate" is required and must be YYYY-MM-DD.' };
  }
  if (typeof b.toDate !== 'string' || !DATE_RE.test(b.toDate)) {
    return { ok: false, message: '"toDate" is required and must be YYYY-MM-DD.' };
  }
  try {
    return {
      ok: true,
      value: {
        companyName: b.companyName.trim(),
        balanceWindow: fromExplicitDates(b.fromDate, b.toDate),
      },
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid date range.' };
  }
}

/** First day of the month containing `isoDate` (which must already be YYYY-MM-DD). */
function firstOfMonthOf(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`;
}

/** Never throws — returns a structured ok/message result instead. */
function parseExtractRequest(body: unknown): ParsedExtractRequest {
  if (typeof body !== 'object' || body === null) {
    return { ok: false, message: 'Request body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;

  const companyName = b.companyName;
  if (typeof companyName !== 'string' || companyName.trim() === '') {
    return { ok: false, message: '"companyName" is required and must be a non-empty string.' };
  }

  const reportType = b.reportType;
  if (reportType !== 'PROFIT_AND_LOSS' && reportType !== 'BALANCE_SHEET') {
    return { ok: false, message: '"reportType" must be "PROFIT_AND_LOSS" or "BALANCE_SHEET".' };
  }

  const periodInput = b.period;
  if (typeof periodInput !== 'object' || periodInput === null) {
    return { ok: false, message: '"period" is required.' };
  }
  const p = periodInput as Record<string, unknown>;

  try {
    let period: Period;
    if (p.preset === 'this-month') {
      period = getThisMonth();
    } else if (p.preset === 'last-month') {
      period = getLastMonth();
    } else if (p.preset === 'custom') {
      if (reportType === 'BALANCE_SHEET') {
        const asOfDate = p.asOfDate;
        if (typeof asOfDate !== 'string' || !DATE_RE.test(asOfDate)) {
          return { ok: false, message: '"period.asOfDate" is required and must be YYYY-MM-DD.' };
        }
        period = fromExplicitDates(firstOfMonthOf(asOfDate), asOfDate);
      } else {
        const { fromDate, toDate } = p;
        if (typeof fromDate !== 'string' || !DATE_RE.test(fromDate)) {
          return { ok: false, message: '"period.fromDate" is required and must be YYYY-MM-DD.' };
        }
        if (typeof toDate !== 'string' || !DATE_RE.test(toDate)) {
          return { ok: false, message: '"period.toDate" is required and must be YYYY-MM-DD.' };
        }
        period = fromExplicitDates(fromDate, toDate);
      }
    } else {
      return { ok: false, message: '"period.preset" must be "this-month", "last-month", or "custom".' };
    }
    const confirmDuplicate = b.confirmDuplicate === true;
    return { ok: true, value: { companyName: companyName.trim(), reportType, period, confirmDuplicate } };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid period.' };
  }
}
