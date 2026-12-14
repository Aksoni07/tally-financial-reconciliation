import { Pool } from 'pg';
import { postRawRequest, FetchReportOptions } from '../tally/client';
import { buildVoucherCollectionRequest, buildVoucherTypesRequest } from '../tally/requests';
import { parseVouchers, parseVoucherTypes } from '../tally/voucher_parser';
import { Period } from './periods';
import {
  createPendingVoucherExtraction,
  finalizeVoucherExtraction,
  failVoucherExtraction,
  ClassifiedVoucher,
} from './voucher_store';
import {
  affectsAccounts,
  entriesBalance,
  assessVoucherPeriod,
  PeriodCheck,
} from './voucher_classify';

export interface ExtractVouchersOptions {
  companyName:   string;
  period:        Period;
  pool:          Pool;
  fetchOptions?: FetchReportOptions;
}

export interface VoucherExtractionResult {
  extractionId:  number;
  status:        'OK' | 'NO_DATA';
  total:         number;
  inRange:       number;
  outside:       number;
  posting:       number;
  nonPosting:    number;
  unknownType:   number;
  unbalanced:    number;
  entryCount:    number;
  observedFrom:  string | null;
  observedTo:    string | null;
  periodCheck:   PeriodCheck;
  periodNote:    string;
}

export async function extractVouchers(
  opts: ExtractVouchersOptions,
): Promise<VoucherExtractionResult> {
  const { companyName, period, pool, fetchOptions } = opts;

  const rawRequest = buildVoucherCollectionRequest(period.fromDateTally, period.toDateTally);
  const voucherTypesRequest = buildVoucherTypesRequest();

  const extractionId = await createPendingVoucherExtraction(pool, {
    companyName,
    fromDate: period.fromDate,
    toDate:   period.toDate,
    rawRequest,
    voucherTypesRequest,
  });

  let rawResponse: string | null = null;
  let voucherTypesResponse: string | null = null;

  try {
    // The same strings that were stored are the ones sent.
    rawResponse          = (await postRawRequest(rawRequest, fetchOptions ?? {})).rawResponse;
    voucherTypesResponse = (await postRawRequest(voucherTypesRequest, fetchOptions ?? {})).rawResponse;

    const raw     = parseVouchers(rawResponse);
    const parents = parseVoucherTypes(voucherTypesResponse);

    const vouchers: ClassifiedVoucher[] = raw.map((v) => {
      const parentType = parents.get(v.voucherType) ?? null;
      return {
        ...v,
        parentType,
        affectsAccounts:  affectsAccounts(parentType, v.isCancelled, v.isOptional),
        inRequestedRange: v.date >= period.fromDate && v.date <= period.toDate,
        entriesBalance:   entriesBalance(v),
      };
    });

    const evidence = assessVoucherPeriod(raw, period.fromDate, period.toDate);
    const status = vouchers.length === 0 ? 'NO_DATA' : 'OK';

    await finalizeVoucherExtraction(pool, extractionId, {
      status, vouchers, rawResponse, voucherTypesResponse, evidence,
    });

    return {
      extractionId,
      status,
      total:        evidence.total,
      inRange:      evidence.inRange,
      outside:      evidence.outside,
      posting:      vouchers.filter((v) => v.affectsAccounts === true).length,
      nonPosting:   vouchers.filter((v) => v.affectsAccounts === false).length,
      unknownType:  vouchers.filter((v) => v.affectsAccounts === null).length,
      unbalanced:   vouchers.filter((v) => !v.entriesBalance).length,
      entryCount:   vouchers.reduce((n, v) => n + v.entries.length, 0),
      observedFrom: evidence.observedFrom,
      observedTo:   evidence.observedTo,
      periodCheck:  evidence.periodCheck,
      periodNote:   evidence.periodNote,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failVoucherExtraction(pool, extractionId, message, rawResponse, voucherTypesResponse);
    throw err;
  }
}
