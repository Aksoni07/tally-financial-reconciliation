/**
 * Tests for parseArgs() in src/cli/extract.ts.
 *
 * Covers:
 *   - Missing or empty --company
 *   - Valid --period values (this-month, last-month)
 *   - Invalid --period value
 *   - Valid --from/--to pair
 *   - --from without --to and vice versa
 *   - --period combined with --from/--to (mutually exclusive)
 *   - Missing period entirely
 *   - Invalid YYYY-MM-DD format in --from/--to
 *   - fromDate after toDate
 *   - --report values: pl, bs, both, default, invalid
 *   - Flag without a value
 *   - Unknown bare argument
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../../src/cli/extract';

// ── --company ─────────────────────────────────────────────────────────────────

test('parseArgs: missing --company throws', () => {
  assert.throws(
    () => parseArgs(['--period', 'this-month']),
    { message: /--company/ },
  );
});

test('parseArgs: empty --company throws', () => {
  assert.throws(
    () => parseArgs(['--company', '   ', '--period', 'this-month']),
    { message: /--company/ },
  );
});

test('parseArgs: valid --company is returned', () => {
  const result = parseArgs(['--company', 'Acme Ltd', '--period', 'this-month']);
  assert.equal(result.company, 'Acme Ltd');
});

// ── --period ──────────────────────────────────────────────────────────────────

test('parseArgs: --period this-month returns a Period', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month']);
  assert.ok(result.period.fromDate, 'fromDate should be set');
  assert.ok(result.period.toDate,   'toDate should be set');
  assert.ok(result.period.label.toLowerCase().includes('this month'), 'label should mention this month');
});

test('parseArgs: --period last-month returns a Period', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'last-month']);
  assert.ok(result.period.fromDate, 'fromDate should be set');
  assert.ok(result.period.label.toLowerCase().includes('last month'), 'label should mention last month');
});

test('parseArgs: unknown --period value throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'quarterly']),
    { message: /quarterly/ },
  );
});

// ── --from / --to ─────────────────────────────────────────────────────────────

test('parseArgs: --from and --to together return explicit Period', () => {
  const result = parseArgs(['--company', 'Acme', '--from', '2024-04-01', '--to', '2025-03-31']);
  assert.equal(result.period.fromDate, '2024-04-01');
  assert.equal(result.period.toDate,   '2025-03-31');
});

test('parseArgs: --from without --to throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '2024-04-01']),
    { message: /together/ },
  );
});

test('parseArgs: --to without --from throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--to', '2025-03-31']),
    { message: /together/ },
  );
});

// ── mutual exclusivity ────────────────────────────────────────────────────────

test('parseArgs: --period and --from together throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--from', '2024-04-01', '--to', '2025-03-31']),
    { message: /not both/ },
  );
});

test('parseArgs: --period and --to together throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--to', '2025-03-31']),
    { message: /not both/ },
  );
});

// ── no period specified ───────────────────────────────────────────────────────

test('parseArgs: no period flag throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme']),
    { message: /period/ },
  );
});

// ── invalid date format ───────────────────────────────────────────────────────

test('parseArgs: invalid --from date format throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '01-04-2024', '--to', '2025-03-31']),
    /YYYY-MM-DD|Invalid date/,
  );
});

test('parseArgs: invalid --to date format throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '2024-04-01', '--to', '31-03-2025']),
    /YYYY-MM-DD|Invalid date/,
  );
});

test('parseArgs: fromDate after toDate throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '2025-03-31', '--to', '2024-04-01']),
    /before|after|from.*to/i,
  );
});

// ── --report ──────────────────────────────────────────────────────────────────

test('parseArgs: --report pl is accepted', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'pl']);
  assert.equal(result.report, 'pl');
});

test('parseArgs: --report bs is accepted', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'bs']);
  assert.equal(result.report, 'bs');
});

test('parseArgs: --report both is accepted', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'both']);
  assert.equal(result.report, 'both');
});

test('parseArgs: default report is both', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month']);
  assert.equal(result.report, 'both');
});

test('parseArgs: unknown --report value throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'quarterly']),
    { message: /quarterly/ },
  );
});

// ── malformed flags ───────────────────────────────────────────────────────────

test('parseArgs: flag without a value throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period']),
    { message: /requires a value/ },
  );
});

test('parseArgs: bare argument without -- throws', () => {
  assert.throws(
    () => parseArgs(['somevalue']),
    { message: /--/ },
  );
});

// ── --detail ─────────────────────────────────────────────────────────────────

test('parseArgs: --detail defaults to yes (detail extraction on)', () => {
  assert.equal(parseArgs(['--company', 'Acme', '--period', 'this-month']).detail, true);
});

test('parseArgs: --detail no turns detail extraction off; yes keeps it on', () => {
  assert.equal(parseArgs(['--company', 'Acme', '--period', 'this-month', '--detail', 'no']).detail, false);
  assert.equal(parseArgs(['--company', 'Acme', '--period', 'this-month', '--detail', 'yes']).detail, true);
});

test('parseArgs: --detail rejects other values', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--detail', 'maybe']),
    /Unknown --detail "maybe"/,
  );
});
