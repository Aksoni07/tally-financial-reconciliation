# Tally Financial Reconciliation

Extracts Profit & Loss and Balance Sheet reports from TallyPrime via HTTP/XML,
stores them in PostgreSQL as historical snapshots, and validates stored values
against live Tally data.

## Prerequisites

- Node.js v24+
- PostgreSQL 16+ running on localhost:5432
- TallyPrime running with HTTP server enabled on port 9000

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

Edit `.env` and set `DB_PASSWORD` to your PostgreSQL password.
All other defaults match a standard local installation.

### 3. Create the database

Run once in psql or pgAdmin:

```sql
CREATE DATABASE tally_reconciliation;
```

### 4. Apply migrations

```bash
npm run migrate
```

Expected output (first run):

```
Migration "001_initial_schema" applied successfully.
```

Safe to re-run — subsequent runs print:

```
Migration "001_initial_schema" already applied. Nothing to do.
```

### 5. Verify types

```bash
npm run typecheck
```

Expected: exits with no output and no errors.

---

## Extracting reports

### Important — company selection

TallyPrime does not return the active company name inside report XML responses.
The `--company` value is stored as provided and **cannot be verified against
what Tally actually returned**. Always ensure the correct company is open in
TallyPrime before running an extraction.

### Commands

```bash
# Extract both P&L and Balance Sheet for the current calendar month
npm run extract -- --company "My Company" --period this-month

# Extract both reports for the previous calendar month
npm run extract -- --company "My Company" --period last-month

# Extract both reports for an explicit date range (financial year)
npm run extract -- --company "My Company" --from 2024-04-01 --to 2025-03-31

# Extract only P&L
npm run extract -- --company "My Company" --period this-month --report pl

# Extract only Balance Sheet
npm run extract -- --company "My Company" --period this-month --report bs
```

### Flags

| Flag            | Required | Description                                               |
|-----------------|----------|-----------------------------------------------------------|
| `--company`     | Yes      | TallyPrime company name (must be open in Tally right now) |
| `--period`      | *        | `this-month` or `last-month`                              |
| `--from` `--to` | *        | Explicit `YYYY-MM-DD` dates (use together)                |
| `--report`      | No       | `pl`, `bs`, or `both` (default: `both`)                   |

*Either `--period` or both `--from` and `--to` must be provided.

### Example output

```
Company : My Company
Period  : This Month (2024-10) (2024-10-01 to 2024-10-31)
Reports : P&L and Balance Sheet

NOTE: TallyPrime does not return the active company name in report responses.
Ensure the correct company is currently open in TallyPrime.

  Extracting P&L... OK — 42 lines stored (snapshot #7)
  Extracting Balance Sheet... OK — 38 lines stored (snapshot #8)
```

### What is stored in PostgreSQL

Each run stores:

- **`companies`** — one row per unique company name (upserted on every run).
- **`report_snapshots`** — one row per extraction attempt, with:
  - `status`: `PENDING` → `OK` or `ERROR`
  - `from_date`, `to_date`: dates sent to Tally
  - `period_label`: human-readable label (e.g. `"This Month (2024-10)"`)
  - `raw_request`, `raw_response`: verbatim XML for audit and debugging
  - `error_message`: populated on failure
- **`report_lines`** — one row per financial line, only when status = `OK`:
  - `line_order`, `line_label`, `is_group_total`, `amount_field`
  - `raw_amount`: verbatim string from Tally XML (NULL if element was empty)
  - `amount`: `NUMERIC(20,2)` — exact decimal, never a floating-point number

Repeated extractions for the same company and period create separate snapshots;
no existing data is overwritten.

### Balance Sheet date semantics

`to_date` is the operative "as of" date for a Balance Sheet.
Whether `from_date` affects the TallyPrime Balance Sheet response is
**unverified** — both dates are stored and sent to Tally as-is until this is
confirmed with a live instance.

---

## Reporting periods

Three period modes are supported for both extraction and validation.

### Period modes

| Mode | Flags | Description |
|------|-------|-------------|
| This month | `--period this-month` | Full calendar month containing today |
| Last month | `--period last-month` | Full calendar month immediately before this month |
| Custom range | `--from YYYY-MM-DD --to YYYY-MM-DD` | Any explicit date range |

`--period` and `--from`/`--to` are mutually exclusive. `--from` and `--to` must always be supplied together.

### Date semantics

**`this-month`** always returns the full calendar month — first day to last day inclusive — regardless of which day of the month the command is run. Running on `2026-10-23` produces `2026-10-01` to `2026-10-31`, not `2026-10-01` to `2026-10-23`.

**`last-month`** returns the full calendar month immediately before the current one. January wraps correctly to December of the previous year (e.g. running in January 2024 yields `2023-12-01` to `2023-12-31`). February's last day is determined by the Date API and correctly reflects leap years.

**Custom range** (`--from`/`--to`): dates must be in `YYYY-MM-DD` format. `from-date` must not be later than `to-date`. Out-of-range calendar dates (e.g. `2024-02-30`, `2024-09-31`, `2023-02-29`) are rejected with an error before any Tally or database call is made. V8's `Date.parse` overflows these dates to the next month rather than returning NaN, so a UTC round-trip check is applied to detect them.

Dates are stored in the database as `YYYY-MM-DD` (ISO 8601, compatible with PostgreSQL `DATE`). Dates sent to Tally use `YYYYMMDD` (dashes stripped), as required by the `SVFROMDATE`/`SVTODATE` variables.

### Automated test coverage

22 tests in `tests/extract/periods.test.ts` verify:

- `getThisMonth` returns the correct first and last day from any day in the month, including the first day, last day, and mid-month
- `getLastMonth` wraps correctly across year boundaries (January → December of previous year)
- Leap-year February has 29 days (2024-02-29 is valid); non-leap-year February has 28 days (2023-02-29 is rejected)
- `fromExplicitDates` accepts well-formed ranges, rejects malformed date strings, rejects `from > to`, and rejects calendar-impossible dates (Feb 30, Sep 31, non-leap Feb 29) via the UTC round-trip check

### Live extraction results

All three period modes have been successfully tested against a live TallyPrime instance:

| Snapshot | Period | Period mode | Lines stored |
|----------|--------|-------------|--------------|
| #5 | 2026-10-01 to 2026-10-31 | `--period this-month` | 8 P&L lines |
| #7 | 2026-09-01 to 2026-09-30 | `--period last-month` | 8 P&L lines |
| #9 | 2020-04-01 to 2021-03-31 | `--from 2020-04-01 --to 2021-03-31` | 8 P&L lines |

The request XML for each live extraction was verified to contain the correct `REPORTNAME`, `SVFROMDATE`, and `SVTODATE` values. These three snapshots cover all three period modes but represent one company and one report type (P&L). `last-month` date arithmetic (previous calendar month and correct last-day calculation) is additionally covered by 7 automated tests.

### Observed: date range inside the financial year does not change the response

For `Venkateshwara Traders` (FY 2020-04-01 to 2021-03-31), a request for April 2020 only (`--from 2020-04-01 --to 2020-04-30`, snapshots #13 P&L and #14 Balance Sheet) returned exactly the same amounts as the full-year request (snapshots #11 and #12), e.g. Sales Accounts `15828135.60`. The request XML did carry `SVFROMDATE=20200401` / `SVTODATE=20200430`. So, for these requests, narrowing the range within the financial year did not narrow Tally's figures. The cause has **not** been established (it may be how the report is invoked, or how the sample data is dated); do not assume the stored values are month-scoped. Requests for periods outside the company's financial year (Sep/Oct 2026) return mostly blank lines.

### Observed blank P&L values

Six of the eight P&L lines in snapshots #5 (Oct 2026) and #7 (Sep 2026) have NULL amounts. The affected lines are: Sales Accounts, Cost of Sales, Add: Purchase Accounts, Direct Expenses, Indirect Incomes, and Indirect Expenses. Opening Stock and Less: Closing Stock each carry `626347.73`.

The raw request and response XML for both snapshots was inspected:

- The request XML used correct values: `REPORTNAME=Profit and Loss`, `SVFROMDATE=20261001`/`20260901`, `SVTODATE=20261031`/`20260930`
- Tally returned dual-tag `<PLAMT>` elements with both `<PLSUBAMT>` and `<BSMAINAMT>` empty for all six lines — identical XML structure to the populated historical snapshot
- Opening Stock and Less: Closing Stock both carry `626347.73` in both snapshots — equal values; no other lines carry amounts
- Indirect Incomes is also NULL in snapshot #9 (FY 2020-21), which has populated amounts for its other seven lines — the same blank behavior is observed across all three snapshots for this line

**The blank values are genuine Tally output, not a parser or request defect** (XML inspected; the reason Tally returns blanks is not independently confirmed). NULL amounts are stored as `NULL` in the database (never coerced to zero) and classified as `NULL_MATCH` during validation. See the validation section below for what that means.

---

## Validating reports

Validation fetches a fresh live P&L from TallyPrime and compares it line-by-line against an existing stored snapshot. It requires a snapshot with `status = OK` for the given company, report type, and date range.

### Commands

```bash
# Validate P&L for the current calendar month
npm run validate -- --company "My Company" --period this-month

# Validate for the previous calendar month
npm run validate -- --company "My Company" --period last-month

# Validate for an explicit date range
npm run validate -- --company "My Company" --from 2020-04-01 --to 2021-03-31

# Validate P&L only
npm run validate -- --company "My Company" --period this-month --report pl
```

The same `--company`, `--period`, `--from`/`--to`, and `--report` flags apply as for extraction. Balance Sheet validation is not yet supported (`--report bs` exits with a skip notice; `--report both` validates P&L only).

### Important — company verification

TallyPrime does not return the active company name in report XML responses. The tool cannot verify which company is currently open. Always ensure the correct company is open in TallyPrime before running a validation.

### Validation result classification

Each stored line is compared against its live counterpart matched by `line_order` and `line_label`.

| Result | Meaning |
|--------|---------|
| `MATCH` | Both stored and live amounts are non-null and equal |
| `NULL_MATCH` | Both stored and live amounts are null — consistent absence, not a numerical check |
| `MISMATCH` | Amounts differ, including one-null/one-non-null |
| `ONLY_IN_DB` | Line exists in the stored snapshot but not in the live response |
| `ONLY_IN_TALLY` | Line exists in the live response but not in the stored snapshot |
| `STRUCTURAL_CHANGE` | Line order or label differs between stored and live |

`PASS` means only that no inconsistency was detected between the stored snapshot and a fresh Tally response. It is not proof the figures are correct in Tally's books, and `NULL_MATCH` (blank vs blank) is **not** a numeric verification.

Overall status is `PASS` when there are zero mismatches, zero only-in-DB, and zero only-in-Tally lines. `NULL_MATCH` lines do not cause failure — they reflect account groups that were inactive in both the stored snapshot and the live fetch, with no amount to verify numerically.

The CLI output line reports `matched` (numeric `MATCH`) and `null-to-null` (`NULL_MATCH`) separately:

```
Lines: 2 matched, 6 null-to-null, 0 mismatches, 0 only-in-DB, 0 only-in-Tally
Result: PASS
```

This matches the observed output for Oct 2026 and Sep 2026 snapshots, where 6 lines are consistently blank in both the stored snapshot and a live re-fetch for the same period.

### What is stored per validation run

Each run inserts one row into `validation_runs`:

- `snapshot_id`: the snapshot being validated
- `status`: `PASS`, `FAIL`, or `ERROR`
- `matched_count`: numeric `MATCH` lines plus `NULL_MATCH` lines (both are consistent)
- `mismatch_count`, `only_in_db_count`, `only_in_tally_count`
- `detail_json`: per-line array including `result` (`MATCH` or `NULL_MATCH`), amounts, and labels — allows post-hoc inspection of which lines were numerically verified vs. consistently absent

### Unresolved limitations

- Balance Sheet **extraction** is implemented; Balance Sheet **validation** is not, and is outside the assignment (which asks for P&L validation only). `--report bs` and `--report both` skip it with a notice.
- Mismatch detection was additionally demonstrated live: inside a rolled-back transaction, the stored Sales Accounts amount of snapshot #11 was changed by 0.01 (`15828135.60` → `15828135.61`); the comparison against live Tally returned `FAIL` with one `MISMATCH`, and the original value was unchanged after rollback.
- No automated tests run against a live Tally instance. All validation tests use mock HTTP responses derived from real captured XML fixtures.
- `NULL_MATCH` confirms consistent absence but does not verify that the amount *should* be absent. A line that is incorrectly zero in both stored and live data will not be detected.

---

## Running tests

```bash
npm test
```

194 tests pass (zero failures). Coverage includes:

- **Period calculation** (`tests/extract/periods.test.ts`): 22 tests for `getThisMonth`, `getLastMonth`, `fromExplicitDates`, and `toTallyDate` — including leap-year boundaries, year-wrap, invalid calendar dates, and the UTC round-trip guard for V8 date overflow
- **Parser** (`tests/tally/parser.test.ts`): P&L and Balance Sheet parsing, dual-tag XML field selection, empty-amount handling, and error cases
- **Database persistence** (`tests/extract/store.test.ts`, `tests/validate/store.test.ts`): mock pool — no live PostgreSQL required
- **Extraction orchestration** (`tests/extract/extract.test.ts`): mock HTTP and mock pool — no live Tally or PostgreSQL required
- **Validation comparison** (`tests/validate/compare.test.ts`): `MATCH`, `NULL_MATCH`, `MISMATCH`, `ONLY_IN_DB`, `ONLY_IN_TALLY` classification
- **Validation orchestration** (`tests/validate/validate.test.ts`): `PASS`/`FAIL`/`ERROR` flows, correct DB query sequence and parameter values

---

## Scripts

| Script              | Purpose                                               |
|---------------------|-------------------------------------------------------|
| `npm run typecheck` | Check TypeScript types (no output files)              |
| `npm run migrate`   | Apply pending database migrations                     |
| `npm run extract`   | Extract reports from TallyPrime (see flags above)     |
| `npm run validate`  | Validate stored snapshots against live Tally data     |
| `npm test`          | Run all automated tests                               |

---

## Open questions (pending live Tally verification)

- Whether `from_date` affects Balance Sheet output from Tally. **Not resolved.**
  One observation: April 2020 and the full FY 2020-21 gave identical Balance Sheet
  amounts for this company (see above), but that does not establish the rule.
  Both dates are stored verbatim as sent.
- Why "Difference in opening balances" appears on the TallyPrime Balance Sheet
  screen but not in the XML response.
- Whether `SVCURRENTCOMPANY` is needed in the request XML to target a specific
  company when multiple companies are loaded in TallyPrime.
- The exact XML response nesting path (`ENVELOPE > BODY > DATA > COLLECTION`
  assumed; the recursive collection finder tolerates variations).

**Investigated:** Empty `PLSUBAMT`/`BSMAINAMT` fields are not a parser or
request defect. Raw XML inspection of snapshots #5 and #7 confirmed correct
request parameters (`REPORTNAME`, `SVFROMDATE`, `SVTODATE`) and showed Tally
returning empty strings for six of eight P&L lines — same dual-tag structure
as the populated FY 2020-21 snapshot. The reason Tally returns empty strings
for those lines in those periods is not independently confirmed against Tally
documentation. Empty strings are stored as NULL; classified as `NULL_MATCH`
during validation.
