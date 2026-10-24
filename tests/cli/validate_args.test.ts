/**
 * Tests for parseArgs() in src/cli/validate.ts.
 *
 * Covers the same flag combinations as tests/cli/args.test.ts (extract CLI),
 * since the two CLIs share the same argument-parsing contract.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../../src/cli/validate';

// ── --company ─────────────────────────────────────────────────────────────────

test('validate parseArgs: missing --company throws', () => {
  assert.throws(
    () => parseArgs(['--period', 'this-month']),
    { message: /--company/ },
  );
});

test('validate parseArgs: empty --company throws', () => {
  assert.throws(
    () => parseArgs(['--company', '   ', '--period', 'this-month']),
    { message: /--company/ },
  );
});

test('validate parseArgs: valid --company is returned', () => {
  const result = parseArgs(['--company', 'Acme Ltd', '--period', 'this-month']);
  assert.equal(result.company, 'Acme Ltd');
});

// ── --period ──────────────────────────────────────────────────────────────────

test('validate parseArgs: --period this-month returns a Period', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month']);
  assert.ok(result.period.fromDate);
  assert.ok(result.period.toDate);
  assert.ok(result.period.label.toLowerCase().includes('this month'));
});

test('validate parseArgs: --period last-month returns a Period', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'last-month']);
  assert.ok(result.period.label.toLowerCase().includes('last month'));
});

test('validate parseArgs: unknown --period value throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'quarterly']),
    { message: /quarterly/ },
  );
});

// ── --from / --to ─────────────────────────────────────────────────────────────

test('validate parseArgs: --from and --to together return explicit Period', () => {
  const result = parseArgs(['--company', 'Acme', '--from', '2024-04-01', '--to', '2025-03-31']);
  assert.equal(result.period.fromDate, '2024-04-01');
  assert.equal(result.period.toDate,   '2025-03-31');
});

test('validate parseArgs: --from without --to throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '2024-04-01']),
    { message: /together/ },
  );
});

test('validate parseArgs: --to without --from throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--to', '2025-03-31']),
    { message: /together/ },
  );
});

// ── mutual exclusivity ────────────────────────────────────────────────────────

test('validate parseArgs: --period and --from together throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--from', '2024-04-01', '--to', '2025-03-31']),
    { message: /not both/ },
  );
});

test('validate parseArgs: --period and --to together throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--to', '2025-03-31']),
    { message: /not both/ },
  );
});

// ── no period ─────────────────────────────────────────────────────────────────

test('validate parseArgs: no period flag throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme']),
    { message: /period/ },
  );
});

// ── invalid dates ─────────────────────────────────────────────────────────────

test('validate parseArgs: invalid --from date format throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '01-04-2024', '--to', '2025-03-31']),
    /YYYY-MM-DD|Invalid date/,
  );
});

test('validate parseArgs: fromDate after toDate throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--from', '2025-03-31', '--to', '2024-04-01']),
    /before|after|from.*to/i,
  );
});

// ── --report ──────────────────────────────────────────────────────────────────

test('validate parseArgs: --report pl is accepted', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'pl']);
  assert.equal(result.report, 'pl');
});

test('validate parseArgs: --report bs is accepted', () => {
  // Accepted at the parsing level; rejection is at the business-logic level.
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'bs']);
  assert.equal(result.report, 'bs');
});

test('validate parseArgs: --report both is accepted', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'both']);
  assert.equal(result.report, 'both');
});

test('validate parseArgs: default report is both', () => {
  const result = parseArgs(['--company', 'Acme', '--period', 'this-month']);
  assert.equal(result.report, 'both');
});

test('validate parseArgs: unknown --report value throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period', 'this-month', '--report', 'quarterly']),
    { message: /quarterly/ },
  );
});

// ── malformed flags ───────────────────────────────────────────────────────────

test('validate parseArgs: flag without a value throws', () => {
  assert.throws(
    () => parseArgs(['--company', 'Acme', '--period']),
    { message: /requires a value/ },
  );
});

test('validate parseArgs: bare argument without -- throws', () => {
  assert.throws(
    () => parseArgs(['somevalue']),
    { message: /--/ },
  );
});
