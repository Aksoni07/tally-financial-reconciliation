/**
 * Tests for NO_DATA classification and report metadata in extractReport
 * (src/extract/extract.ts, src/extract/assess.ts).
 *
 * No live Tally or PostgreSQL: the pool is a routing mock and Tally is a
 * canned fetch. Nothing here shows how a real Tally behaves for any period.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { readFileSync } from 'fs';
import { join } from 'path';
import { extractReport } from '../../src/extract/extract';
import { fromExplicitDates, getThisMonth } from '../../src/extract/periods';

const fixture = (n: string): string => readFileSync(join(__dirname, '../fixtures', n), 'utf-8');
const ok      = (body: string): typeof fetch => async () => new Response(body, { status: 200 });

type Rows = Record<string, unknown>[];
interface Rec { text: string; values?: unknown[] }

/** Routes by SQL text so tests do not depend on query order. */
function routingPool(opts: { wider?: Rows; widerLines?: Rows } = {}) {
  const queries: Rec[] = [];
  const query = async (text: string, values?: unknown[]) => {
    queries.push({ text, values });
    let rows: Rows = [];
    if (text.includes('INSERT INTO companies'))             rows = [{ id: 1 }];
    else if (text.includes('INSERT INTO report_snapshots')) rows = [{ id: 50 }];
    else if (text.includes('rs.from_date::text'))           rows = opts.wider ?? [];
    else if (text.includes('FROM report_lines'))            rows = opts.widerLines ?? [];
    return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  return { pool, queries };
}

const DEC_2020 = fromExplicitDates('2020-12-01', '2020-12-31');
const COMPANY  = 'Any Company';

const finalUpdate = (q: Rec[]): unknown[] =>
  q.find((x) => x.text.includes('UPDATE report_snapshots') && x.text.includes('period_status'))!
    .values as unknown[];

// ── NO_DATA vs mixed vs zero ──────────────────────────────────────────────────

test('all-blank report → NO_DATA, not OK; lines kept as NULL; reason recorded', async () => {
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: getThisMonth(new Date(2026, 9, 25)), pool,
    fetchOptions: { fetchFn: ok(fixture('pl_all_blank.xml')) },
  });

  assert.equal(r.status, 'NO_DATA');
  assert.equal(r.numericCount, 0);
  assert.equal(r.blankCount, 3);
  const v = finalUpdate(queries);
  assert.equal(v[2], 'NO_DATA');
  assert.match(v[5] as string, /every amount is blank/);
  const inserts = queries.filter((q) => q.text.includes('INSERT INTO report_lines'));
  assert.equal(inserts.length, 3);
  assert.ok(inserts.every((q) => (q.values as unknown[])[5] === null && (q.values as unknown[])[6] === null));
  // No wider-period lookup is attempted for a report with no figures.
  assert.equal(queries.some((q) => q.text.includes('rs.from_date::text')), false);
});

test('mixed NULL/numeric report stays OK; blanks stay NULL; counts are exact', async () => {
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_mixed_zero.xml')) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.numericCount, 3);
  assert.equal(r.blankCount, 1);
  assert.equal(finalUpdate(queries)[2], 'OK');
  const sales = queries.filter((q) => q.text.includes('INSERT INTO report_lines'))[0].values as unknown[];
  assert.equal(sales[5], null);
  assert.equal(sales[6], null);
});

test('a report whose only numeric amount is a genuine zero is OK, not NO_DATA', async () => {
  const xml = fixture('pl_all_blank.xml').replace(
    '<BSMAINAMT></BSMAINAMT>', '<BSMAINAMT>0.00</BSMAINAMT>');
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, fetchOptions: { fetchFn: ok(xml) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.numericCount, 1);
  const first = queries.filter((q) => q.text.includes('INSERT INTO report_lines'))[0].values as unknown[];
  assert.equal(first[5], '0.00'); // zero is stored as zero, distinct from NULL
  assert.equal(first[6], '0.00');
});

// ── Errors ────────────────────────────────────────────────────────────────────

test('invalid numeric data → ERROR snapshot with raw response, no lines written', async () => {
  const { pool, queries } = routingPool();
  const body = fixture('pl_invalid_amount.xml');
  await assert.rejects(
    () => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: DEC_2020, pool, fetchOptions: { fetchFn: ok(body) },
    }),
    { name: 'TallyParseError' },
  );
  const err = queries.find((q) => q.text.includes("status        = 'ERROR'"))!.values as unknown[];
  assert.match(err[1] as string, /invalid numeric amount/);
  assert.equal(err[2], body);
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO report_lines')), false);
});

test('malformed XML and HTTP failure → ERROR', async () => {
  for (const fetchFn of [
    ok('<ENVELOPE><BODY><X/></BODY></ENVELOPE>'),
    (async () => new Response('boom', { status: 500, statusText: 'Server Error' })) as typeof fetch,
  ]) {
    const { pool, queries } = routingPool();
    await assert.rejects(() => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: DEC_2020, pool, fetchOptions: { fetchFn },
    }));
    assert.ok(queries.some((q) => q.text.includes("status        = 'ERROR'")));
  }
});

// ── Period handling ───────────────────────────────────────────────────────────

test('requested dates are preserved on the snapshot and in the request', async () => {
  const { pool, queries } = routingPool();
  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_mixed_zero.xml')) },
  });
  const ins = queries.find((q) => q.text.includes('INSERT INTO report_snapshots'))!.values as unknown[];
  assert.equal(ins[2], '2020-12-01');
  assert.equal(ins[3], '2020-12-31');
  assert.match(ins[5] as string, /<SVFROMDATE type="Date">20201201<\/SVFROMDATE><SVTODATE type="Date">20201231<\/SVTODATE>/);
});

test('report extraction does not emit a period warning by default', async () => {
  const { pool } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_mixed_zero.xml')) },
  });
  assert.equal(r.periodStatus, 'UNVERIFIED');
  assert.equal(r.periodNote, '');
});

test('February month-end is extracted without a date-boundary warning', async () => {
  const feb = fromExplicitDates('2021-02-01', '2021-02-28');
  const { pool } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: feb, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_mixed_zero.xml')) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.periodNote, '');
});

// ── Comma amounts, request fidelity, and the known stock-only scenario ────────

import { getLastMonth } from '../../src/extract/periods';

test('comma-formatted amount: raw_amount verbatim, numeric amount without separators', async () => {
  const { pool, queries } = routingPool();
  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_comma_amount.xml')) },
  });
  const ins = queries.filter((q) => q.text.includes('INSERT INTO report_lines')).map((q) => q.values as unknown[]);
  assert.deepEqual([ins[0][5], ins[0][6]], ['1,234.00', '1234.00']);
  assert.deepEqual([ins[1][5], ins[1][6]], ['-12,34,567.50', '-1234567.50']);
  assert.deepEqual([ins[2][5], ins[2][6]], ['0.00', '0.00']);
  assert.deepEqual([ins[3][5], ins[3][6]], [null, null]);
});

test('stored raw_request is exactly the body sent to Tally (Oct and Sep 2026)', async () => {
  const now = new Date(2026, 9, 25);
  for (const period of [getThisMonth(now), getLastMonth(now)]) {
    const { pool, queries } = routingPool();
    let sent = '';
    const spy: typeof fetch = async (_url, init) => {
      sent = String(init?.body);
      return new Response(fixture('pl_oct2026_stock_only_response.xml'), { status: 200 });
    };
    await extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period, pool, fetchOptions: { fetchFn: spy },
    });
    const stored = (queries.find((q) => q.text.includes('INSERT INTO report_snapshots'))!.values as unknown[])[5];
    assert.equal(stored, sent);
    assert.ok(sent.includes(`<SVFROMDATE type="Date">${period.fromDateTally}</SVFROMDATE>`));
    assert.ok(sent.includes(`<SVTODATE type="Date">${period.toDateTally}</SVTODATE>`));
  }
});

test('stock-only P&L (captured Oct 2026 response): OK, flagged as no activity, period UNVERIFIED', async () => {
  // fixture = raw_response of stored snapshot #5: 2 numeric stock lines, 6 blank.
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: getThisMonth(new Date(2026, 9, 25)), pool,
    fetchOptions: { fetchFn: ok(fixture('pl_oct2026_stock_only_response.xml')) },
  });
  assert.equal(r.status, 'OK');           // figures are preserved, not discarded
  assert.equal(r.numericCount, 2);
  assert.equal(r.blankCount, 6);
  assert.equal(r.activityEvidence, false);
  assert.equal(r.periodStatus, 'UNVERIFIED');
  assert.match(r.periodNote, /No section total has a non-zero amount/);
  assert.match(r.periodNote, /INCONCLUSIVE/);
  assert.match(finalUpdate(queries)[4] as string, /No section total/);
});

test('Dec 2020 real response: has section-total activity', async () => {
  const { pool } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_dec2020_stored_response.xml')) },
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.activityEvidence, true);
  assert.equal(r.periodStatus, 'UNVERIFIED'); // legacy database default
});

// ── Amounts that cannot be stored exactly are an ERROR, never a rounded OK ────

test('amount with a third significant decimal → ERROR snapshot, nothing stored as OK', async () => {
  const xml = fixture('pl_mixed_zero.xml').replace('626347.73', '626347.735');
  const { pool, queries } = routingPool();
  await assert.rejects(
    () => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: DEC_2020, pool, fetchOptions: { fetchFn: ok(xml) },
    }),
    (err: Error) => err.name === 'TallyParseError' && /decimal places/.test(err.message),
  );
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO report_lines')), false);
  assert.equal(queries.some((q) => q.text.includes('period_status')), false); // no OK/NO_DATA update
  assert.ok(queries.some((q) => q.text.includes("status        = 'ERROR'")));
});

test('snapshot is never OK if writing lines fails: ROLLBACK then ERROR', async () => {
  const queries: { text: string }[] = [];
  const query = async (text: string) => {
    queries.push({ text });
    if (text.includes('INSERT INTO companies') || text.includes('INSERT INTO report_snapshots')) {
      return { rows: [{ id: 1 }], rowCount: 1 };
    }
    if (text.includes('INSERT INTO report_lines')) throw new Error('numeric field overflow');
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  await assert.rejects(() => extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool,
    fetchOptions: { fetchFn: ok(fixture('pl_mixed_zero.xml')) },
  }), /numeric field overflow/);
  const texts = queries.map((q) => q.text);
  assert.ok(texts.includes('ROLLBACK'));
  assert.ok(!texts.includes('COMMIT'));
  assert.ok(!texts.some((t) => t.includes('period_status')));       // never reached the OK update
  assert.ok(texts.some((t) => t.includes("status        = 'ERROR'")));
});

// ── Detail (EXPLODEFLAG) extraction ──────────────────────────────────────────
// pl_explode_dec2020.xml / bs_explode_dec2020.xml are real exploded responses.

import { buildReportRequest } from '../../src/tally/requests';

test('buildReportRequest: explode adds EXPLODEFLAG, default does not', () => {
  const plain = buildReportRequest('Profit and Loss', '20201201', '20201231');
  const exploded = buildReportRequest('Profit and Loss', '20201201', '20201231', true);
  assert.ok(!plain.includes('EXPLODEFLAG'));
  assert.ok(exploded.includes('<SVTODATE type="Date">20201231</SVTODATE><EXPLODEFLAG>Yes</EXPLODEFLAG></STATICVARIABLES>'));
  assert.equal(exploded.replace('<EXPLODEFLAG>Yes</EXPLODEFLAG>', ''), plain);
});

test('extractReport with detail: sends the explode request, stores summary and detail lines', async () => {
  let sent = '';
  const spy: typeof fetch = async (_u, init) => {
    sent = String(init?.body);
    return new Response(fixture('pl_explode_dec2020.xml'), { status: 200 });
  };
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true, fetchOptions: { fetchFn: spy },
  });

  // Exactly the stored request was sent, and it carries the explode flag.
  const stored = (queries.find((q) => q.text.includes('INSERT INTO report_snapshots'))!.values as unknown[])[5];
  assert.equal(stored, sent);
  assert.ok(sent.includes('<EXPLODEFLAG>Yes</EXPLODEFLAG>'));

  assert.equal(r.status, 'OK');
  assert.equal(r.lineCount, 8);       // summary lines only
  assert.equal(r.detailCount, 26);
  assert.equal(queries.filter((q) => q.text.includes('INSERT INTO report_lines')).length, 8);
  assert.equal(queries.filter((q) => q.text.includes('INSERT INTO report_detail_lines')).length, 26);
});

test('extractReport with detail: detail lines are written after the summary lines, before the status UPDATE', async () => {
  const { pool, queries } = routingPool();
  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: ok(fixture('pl_explode_dec2020.xml')) },
  });
  const texts = queries.map((q) => q.text);
  const lastLine   = texts.map((t, i) => (t.includes('INSERT INTO report_lines') ? i : -1)).filter((i) => i >= 0).pop()!;
  const firstDet   = texts.findIndex((t) => t.includes('INSERT INTO report_detail_lines'));
  const lastDet    = texts.map((t, i) => (t.includes('INSERT INTO report_detail_lines') ? i : -1)).filter((i) => i >= 0).pop()!;
  const update     = texts.findIndex((t) => t.includes('UPDATE report_snapshots') && t.includes('period_status'));
  assert.ok(firstDet > lastLine && update > lastDet, `order: lines<=${lastLine} details ${firstDet}..${lastDet} update ${update}`);
  assert.equal(texts.filter((t) => t === 'COMMIT').length, 1);
});

test('extractReport with detail: detail row values — parent link, raw label, sign, blank stays NULL', async () => {
  const { pool, queries } = routingPool();
  await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: ok(fixture('pl_explode_dec2020.xml')) },
  });
  const rows = queries.filter((q) => q.text.includes('INSERT INTO report_detail_lines')).map((q) => q.values as unknown[]);
  // [snapshot_id, detail_order, parent_line_order, parent_label, line_label, raw_label, amount_field, raw_amount, amount]
  const sales = rows.find((v) => v[4] === 'Sales' && v[3] === 'Sales Accounts')!;
  assert.deepEqual([sales[0], sales[2], sales[6], sales[7], sales[8]], [50, 1, 'BSSUBAMT', '77709.40', '77709.40']);
  const rent = rows.find((v) => v[4] === 'Rent' && v[3] === 'Direct Expenses')!;
  assert.deepEqual([rent[7], rent[8]], ['-50000.00', '-50000.00']);
  const blank = rows.find((v) => v[4] === 'GST Sales')!;
  assert.deepEqual([blank[7], blank[8]], [null, null]);
  const indirectRent = rows.find((v) => v[4] === 'Rent' && v[3] === 'Indirect Expenses')!;
  assert.ok((indirectRent[5] as string).includes('\n')); // verbatim name kept
});

test('extractReport with detail: Tally\'s own parent/child difference is reported, not hidden or corrected', async () => {
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: ok(fixture('pl_explode_dec2020.xml')) },
  });
  assert.equal(r.detailMismatches.length, 1);
  assert.equal(r.detailMismatches[0].parentLabel, 'Sales Accounts');
  assert.equal(r.detailMismatches[0].difference, '700.00');
  // The parent is stored exactly as Tally sent it.
  const parent = queries.filter((q) => q.text.includes('INSERT INTO report_lines'))[0].values as unknown[];
  assert.equal(parent[5], '687109.40');
});

test('extractReport with detail: Balance Sheet children add up to their parents', async () => {
  const { pool, queries } = routingPool();
  const reportXml = fixture('bs_explode_dec2020.xml');
  const groupXml = fixture('chart_groups_live.xml');
  const r = await extractReport('BALANCE_SHEET', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: {
      fetchFn: async (_url, init) => new Response(
        String(init?.body).includes('TallyReconGroups') ? groupXml : reportXml,
        { status: 200 },
      ),
    },
  });
  assert.equal(r.lineCount, 7);
  assert.equal(r.detailCount, 22);
  assert.deepEqual(r.detailMismatches, []);
  assert.equal(queries.filter((q) => q.text.includes('INSERT INTO report_lines')).length, 7);
});

test('extractReport without detail: no explode flag, no detail inserts (existing behaviour)', async () => {
  let sent = '';
  const spy: typeof fetch = async (_u, init) => { sent = String(init?.body); return new Response(fixture('pl_dec2020_stored_response.xml'), { status: 200 }); };
  const { pool, queries } = routingPool();
  const r = await extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, fetchOptions: { fetchFn: spy },
  });
  assert.ok(!sent.includes('EXPLODEFLAG'));
  assert.equal(r.detailCount, 0);
  assert.equal(queries.some((q) => q.text.includes('report_detail_lines')), false);
});

test('extractReport with detail: a malformed detail amount → ERROR, nothing written as OK', async () => {
  const bad = fixture('pl_explode_dec2020.xml').replace('<BSSUBAMT>77709.40</BSSUBAMT>', '<BSSUBAMT>77,7x9.40</BSSUBAMT>');
  const { pool, queries } = routingPool();
  await assert.rejects(
    () => extractReport('PROFIT_AND_LOSS', {
      companyName: COMPANY, period: DEC_2020, pool, detail: true, fetchOptions: { fetchFn: ok(bad) },
    }),
    { name: 'TallyParseError' },
  );
  assert.equal(queries.some((q) => q.text.includes('INSERT INTO report_detail_lines')), false);
  assert.ok(queries.some((q) => q.text.includes("status        = 'ERROR'")));
});

test('extractReport with detail: a failing detail insert rolls back the whole snapshot, which ends as ERROR', async () => {
  const queries: { text: string }[] = [];
  const query = async (text: string) => {
    queries.push({ text });
    if (text.includes('INSERT INTO companies') || text.includes('INSERT INTO report_snapshots')) return { rows: [{ id: 1 }], rowCount: 1 };
    if (text.includes('INSERT INTO report_detail_lines')) throw new Error('foreign key violation');
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as Pool;
  await assert.rejects(() => extractReport('PROFIT_AND_LOSS', {
    companyName: COMPANY, period: DEC_2020, pool, detail: true,
    fetchOptions: { fetchFn: ok(fixture('pl_explode_dec2020.xml')) },
  }), /foreign key violation/);
  const texts = queries.map((q) => q.text);
  assert.ok(texts.includes('ROLLBACK'));
  assert.ok(!texts.includes('COMMIT'));
  assert.ok(!texts.some((t) => t.includes('period_status')));
  assert.ok(texts.some((t) => t.includes("status        = 'ERROR'")));
});
