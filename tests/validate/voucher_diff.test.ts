/**
 * Tests for src/validate/voucher_diff.ts.
 *
 * diffVouchersByGuid and checkLiveConsistency are pure functions — no DB, no Tally — tested
 * directly with hand-built inputs, the same style as reconcileLedgers's own tests.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { diffVouchersByGuid, checkLiveConsistency, checkLiveBsConsistency } from '../../src/validate/voucher_diff';
import type { StoredVoucherLedgerEntry } from '../../src/validate/reconcile';
import type { LiveVoucherLedgerEntry } from '../../src/validate/voucher_live';

const stored = (
  entries: [string, Omit<StoredVoucherLedgerEntry, 'guid'>][],
): Map<string, StoredVoucherLedgerEntry> =>
  new Map(entries.map(([guid, e]) => [guid, { guid, ...e }]));

const live = (entries: Omit<LiveVoucherLedgerEntry, never>[]): LiveVoucherLedgerEntry[] => entries;

const v = (guid: string, amount: string): LiveVoucherLedgerEntry =>
  ({ guid, voucherDate: '2021-01-05', voucherType: 'Payment', voucherNumber: '1', amount });
const s = (amount: string): Omit<StoredVoucherLedgerEntry, 'guid'> =>
  ({ voucherDate: '2021-01-05', voucherType: 'Payment', voucherNumber: '1', amount });

// ── diffVouchersByGuid ────────────────────────────────────────────────────────

test('diffVouchersByGuid: identical stored and live → no added/removed/changed, all unchanged', () => {
  const r = diffVouchersByGuid(
    stored([['g1', s('1000.00')], ['g2', s('2000.00')]]),
    live([v('g1', '1000.00'), v('g2', '2000.00')]),
  );
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.changed, []);
  assert.equal(r.unchangedCount, 2);
  assert.equal(r.liveVoucherSum, '3000.00');
});

test('diffVouchersByGuid: a GUID only in the live fetch is added', () => {
  const r = diffVouchersByGuid(
    stored([['g1', s('1000.00')]]),
    live([v('g1', '1000.00'), v('g2', '500.00')]),
  );
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].guid, 'g2');
  assert.equal(r.added[0].amount, '500.00');
  assert.equal(r.removed.length, 0);
  assert.equal(r.unchangedCount, 1);
  assert.equal(r.liveVoucherSum, '1500.00');
});

test('diffVouchersByGuid: a GUID only in stored (deleted in Tally) is removed', () => {
  const r = diffVouchersByGuid(
    stored([['g1', s('1000.00')], ['g2', s('500.00')]]),
    live([v('g1', '1000.00')]),
  );
  assert.equal(r.removed.length, 1);
  assert.equal(r.removed[0].guid, 'g2');
  assert.equal(r.removed[0].amount, '500.00');
  assert.equal(r.added.length, 0);
  assert.equal(r.unchangedCount, 1);
  // liveVoucherSum only ever reflects the live fetch, never the removed voucher.
  assert.equal(r.liveVoucherSum, '1000.00');
});

test('diffVouchersByGuid: a GUID present on both sides with a different amount is changed, not added+removed', () => {
  const r = diffVouchersByGuid(
    stored([['g1', s('1000.00')]]),
    live([v('g1', '1200.00')]),
  );
  assert.equal(r.added.length, 0);
  assert.equal(r.removed.length, 0);
  assert.equal(r.changed.length, 1);
  assert.equal(r.changed[0].guid, 'g1');
  assert.equal(r.changed[0].storedAmount, '1000.00');
  assert.equal(r.changed[0].liveAmount, '1200.00');
  assert.equal(r.unchangedCount, 0);
});

test('diffVouchersByGuid: added, removed, and changed can all occur together', () => {
  const r = diffVouchersByGuid(
    stored([['g1', s('1000.00')], ['g2', s('500.00')], ['g3', s('300.00')]]),
    live([v('g1', '1000.00'), v('g2', '700.00'), v('g4', '150.00')]),
  );
  assert.deepEqual(r.added.map((e) => e.guid), ['g4']);
  assert.deepEqual(r.removed.map((e) => e.guid), ['g3']);
  assert.deepEqual(r.changed.map((e) => e.guid), ['g2']);
  assert.equal(r.unchangedCount, 1); // g1
  assert.equal(r.liveVoucherSum, '1850.00'); // 1000 + 700 + 150, from the live side only
});

test('diffVouchersByGuid: empty stored and empty live → nothing to report', () => {
  const r = diffVouchersByGuid(stored([]), live([]));
  assert.deepEqual(r, { added: [], removed: [], changed: [], unchangedCount: 0, liveVoucherSum: '0.00' });
});

test('diffVouchersByGuid: negative (debit-side) amounts are compared exactly, never via float', () => {
  const r = diffVouchersByGuid(
    stored([['g1', s('-1000.00')]]),
    live([v('g1', '-1000.00')]),
  );
  assert.equal(r.changed.length, 0);
  assert.equal(r.unchangedCount, 1);
});

// ── checkLiveConsistency ───────────────────────────────────────────────────────

test('checkLiveConsistency: null Tally amount with zero voucher sum → MATCH_EMPTY', () => {
  assert.equal(checkLiveConsistency('0.00', null), 'MATCH_EMPTY');
});

test('checkLiveConsistency: null Tally amount with non-zero voucher sum → MISMATCH', () => {
  assert.equal(checkLiveConsistency('500.00', null), 'MISMATCH');
});

test('checkLiveConsistency: live voucher sum equals Tally\'s live amount → MATCH', () => {
  assert.equal(checkLiveConsistency('50000.00', '50000.00'), 'MATCH');
});

test('checkLiveConsistency: live voucher sum differs from Tally\'s live amount → MISMATCH', () => {
  assert.equal(checkLiveConsistency('47000.00', '50000.00'), 'MISMATCH');
});

// A ledger with an opening balance entered directly on its master folds that balance into Tally's
// own reported figure too — the same either/or reconcileLedgers already applies on the stored side
// (src/validate/reconcile.ts), mirrored here for the live check.

test('checkLiveConsistency: voucher sum alone doesn\'t match, but opening + voucher sum does → MATCH', () => {
  assert.equal(checkLiveConsistency('2326240.60', '9926240.60', '7600000.00'), 'MATCH');
});

test('checkLiveConsistency: voucher sum alone already matches → MATCH even with an unrelated opening balance present', () => {
  assert.equal(checkLiveConsistency('498258.40', '498258.40', '7590910.00'), 'MATCH');
});

test('checkLiveConsistency: neither voucher sum alone nor opening + voucher sum matches → MISMATCH, not silently forced', () => {
  assert.equal(checkLiveConsistency('2326240.60', '9999999.99', '7600000.00'), 'MISMATCH');
});

test('checkLiveConsistency: blank Tally amount, opening and voucher sum cancel to zero → MATCH_EMPTY', () => {
  assert.equal(checkLiveConsistency('-5000.00', null, '5000.00'), 'MATCH_EMPTY');
});

// ── checkLiveBsConsistency ───────────────────────────────────────────────────
// Balance Sheet's rule is strict (opening + vouchers === closing, always), unlike P&L's either/or.

test('checkLiveBsConsistency: opening + live voucher sum equals Tally\'s live closing → MATCH', () => {
  assert.equal(checkLiveBsConsistency('76000.00', '20000.00', '96000.00', 'Bank'), 'MATCH');
});

test('checkLiveBsConsistency: opening + live voucher sum differs from Tally\'s live closing → DISCREPANCY', () => {
  assert.equal(checkLiveBsConsistency('76000.00', '20000.00', '999.00', 'Bank'), 'DISCREPANCY');
});

test('checkLiveBsConsistency: "Profit & Loss A/c" with a gap is RESERVED, not DISCREPANCY', () => {
  assert.equal(checkLiveBsConsistency('0.00', '0.00', '-543448.00', 'Profit & Loss A/c'), 'RESERVED');
});

test('checkLiveBsConsistency: "Profit & Loss A/c" that genuinely matches is still MATCH, not RESERVED', () => {
  assert.equal(checkLiveBsConsistency('100.00', '0.00', '100.00', 'Profit & Loss A/c'), 'MATCH');
});

test('checkLiveBsConsistency: null Tally closing with opening+vouchers at zero → MATCH', () => {
  assert.equal(checkLiveBsConsistency('-5000.00', '5000.00', null, 'Bank'), 'MATCH');
});

test('checkLiveBsConsistency: null Tally closing with a non-zero expected balance → DISCREPANCY, never silently matched', () => {
  assert.equal(checkLiveBsConsistency('1000.00', '0.00', null, 'Bank'), 'DISCREPANCY');
});
