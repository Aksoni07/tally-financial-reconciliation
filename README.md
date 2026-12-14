# Tally Financial Reconciliation

Extracts Profit & Loss and Balance Sheet reports from **TallyPrime** over its
HTTP/XML interface, stores them in **PostgreSQL** as point-in-time snapshots,
and validates those stored figures against live Tally data whenever you need
to prove nothing has drifted. On top of that it builds a full audit trail:
Chart of Accounts history, recursive Groups → Subgroups → Ledgers
exploration, voucher-level drill-down and matching, P&L reconciliation
against posting vouchers, and read-only group-level assessments — all served
through a CLI and a web UI.

## Why this is useful

Anyone who pulls financial statements out of Tally for reporting, audit or
integration purposes runs into the same problem: Tally is the single source
of truth, but nothing proves the numbers you copied out five minutes ago
still match what Tally would tell you right now. This project turns that
into a repeatable, auditable process:

- **Snapshot everything.** Every extraction is stored verbatim (raw request,
  raw response, parsed amounts) — nothing is overwritten, so you always have
  a history of what Tally reported and when.
- **Re-check against live data.** Validation re-sends the exact stored
  request and classifies every line as a match, mismatch, or structural
  change, so drift is caught instead of assumed away.
- **Trace a number back to its vouchers.** Chart of Accounts and voucher
  extraction let you walk from a P&L line down to the ledgers and individual
  vouchers behind it, with matching confidence (`MATCHED` / `UNMATCHED` /
  `AMBIGUOUS`) made explicit rather than hidden.
- **No silent approximations.** Blank Tally fields are stored as `NULL`,
  never coerced to zero; amounts are exact `NUMERIC` values, never floats;
  and the validation logic is conservative by design (see
  [Validation result classification](#validation-result-classification)).

It is equally useful as a working reconciliation tool against a real Tally
installation, or as a reference implementation for anyone building their own
TallyPrime HTTP/XML integration.

## Features

| Area | What it does |
|------|---------------|
| **Extraction** | Pulls P&L and Balance Sheet reports for a calendar month or a custom date range, with optional ledger/sub-group detail lines |
| **Validation** | Re-fetches a stored snapshot's exact request from Tally and classifies every line (match, mismatch, structural change, etc.) |
| **Chart of Accounts** | Extracts the full Groups → Subgroups → Ledgers hierarchy and links it to report lines and vouchers |
| **Vouchers** | Extracts every voucher and ledger entry for a period, classifies which ones actually post to the books, and matches them to the Chart of Accounts |
| **Reconciliation** | Compares stored P&L ledger figures against the posting-voucher sum for the same period, with no live Tally call |
| **Group assessments** | Read-only PASS / DISCREPANCY / UNAVAILABLE evaluation of report groups against their linked ledger data |
| **Web UI** | React app covering extraction, validation history, Chart of Accounts exploration, voucher viewer, and reconciliation |

## Tech stack

- **Backend:** Node.js 24+, TypeScript, Express, PostgreSQL (`pg`), `fast-xml-parser`, run via `tsx`
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, TanStack Query
- **Tests:** Node's built-in test runner (backend, mocked HTTP/DB) and Vitest (frontend)

## Prerequisites

- Node.js v24+
- PostgreSQL 16+
- TallyPrime, running locally with its HTTP server enabled (default port `9000`) — only needed for live extraction/validation; browsing previously stored data does not require it

## Getting started (fork & run)

### 1. Fork and clone

```bash
git clone https://github.com/<your-username>/tally-financial-reconciliation.git
cd tally-financial-reconciliation
```

### 2. Install dependencies

```bash
npm install
cd frontend && npm install && cd ..
```

### 3. Configure environment

```bash
cp .env.example .env
cp frontend/.env.example frontend/.env
```

Edit `.env` and set `DB_PASSWORD` to your local PostgreSQL password (and
`TALLY_HOST`/`TALLY_PORT` if Tally isn't on `localhost:9000`). The frontend's
`.env` only needs `VITE_API_BASE_URL`, which already defaults to the backend
API below.

### 4. Create the database

Run once in `psql` or pgAdmin:

```sql
CREATE DATABASE tally_reconciliation;
```

### 5. Apply migrations

```bash
npm run migrate
```

Applies every pending `NNN_*.sql` file under `src/db/migrations/` in order,
each in its own transaction, skipping anything already recorded in
`schema_migrations`. Safe to re-run. Take a `pg_dump` backup before applying
migrations against data you care about — manual rollback scripts, where
present under `src/db/migrations/rollback/`, are never run automatically.

### 6. Verify the setup

```bash
npm run typecheck   # expect no output, no errors
npm test            # full backend test suite, fully mocked
```

### 7. Run it

In one terminal, start the API server:

```bash
npm run api
```

In a second terminal, start the frontend:

```bash
cd frontend
npm run dev
```

Open `http://localhost:5173`. Before any live extraction or validation,
make sure the correct company is open in TallyPrime — Tally's HTTP interface
never confirms which company answered a request.

For a guided, read-only walkthrough of an already-populated database (no
live Tally call required), see [docs/DEMO_GUIDE.md](docs/DEMO_GUIDE.md).

## Usage (CLI)

All commands accept `--company "<name>"` plus either `--period this-month` /
`--period last-month`, or an explicit `--from YYYY-MM-DD --to YYYY-MM-DD`
range.

```bash
# Extract P&L and Balance Sheet
npm run extract -- --company "My Company" --period this-month
npm run extract -- --company "My Company" --from 2024-04-01 --to 2025-03-31
npm run extract -- --company "My Company" --period this-month --report pl   # pl | bs | both

# Extract the Chart of Accounts (Groups → Subgroups → Ledgers) for a period
npm run extract-chart -- --company "My Company" --period this-month

# Extract stock items (Opening/Closing Stock drill-down)
npm run extract-stock-items -- --company "My Company" --period this-month

# Extract vouchers and their ledger entries
npm run extract-vouchers -- --company "My Company" --from 2020-04-01 --to 2021-03-31

# Validate a stored snapshot against live Tally
npm run validate -- --company "My Company" --period this-month

# Compare stored P&L ledger lines against stored vouchers (no Tally call)
npm run reconcile -- --company "My Company" --from 2021-01-01 --to 2021-01-31
```

Each extraction flag, and the reporting-period rules (`this-month` /
`last-month` / custom range, leap years, year-wrap), are enforced the same
way across every command and covered by `tests/extract/periods.test.ts`.

## What gets stored

- **`companies`** — one row per company name, upserted on every run.
- **`report_snapshots`** — one row per extraction attempt: status
  (`PENDING`/`OK`/`NO_DATA`/`ERROR`), requested dates, and the verbatim raw
  request/response XML for audit.
- **`report_lines`** / **`report_detail_lines`** — one row per summary line
  and, when `--detail yes` (the default), per ledger/sub-group line beneath
  it. Amounts are stored as `NUMERIC(20,2)`, exactly as Tally sent them;
  blank fields are `NULL`, never zero.
- **Chart of Accounts, vouchers and ledger entries** — the full Group →
  Ledger hierarchy and every voucher Tally returns for a period, with
  voucher-to-ledger matching confidence recorded explicitly.
- **`validation_runs`** — one row per validation, with per-line results.

Repeated extractions for the same company/period never overwrite existing
data — each run creates a new snapshot.

## Validation result classification

| Result | Meaning |
|--------|---------|
| `MATCH` | Stored and live amounts are both non-null and equal |
| `NULL_MATCH` | Both stored and live amounts are null — consistent absence, not a numeric check |
| `MISMATCH` | Amounts differ, including one-null/one-non-null |
| `ONLY_IN_DB` | Line exists in the stored snapshot but not in the live response |
| `ONLY_IN_TALLY` | Line exists in the live response but not in the stored snapshot |
| `STRUCTURAL_CHANGE` | Line order or label differs between stored and live |

Overall run status:

| Status | When |
|--------|------|
| `PASS` | No failures, and at least one non-zero section total matched on both sides |
| `FAIL` | Any mismatch, structural change, only-in-DB or only-in-Tally line |
| `INCONCLUSIVE` | No failures, but not enough numeric evidence (e.g. every matching line is blank, or all matched totals are zero) |
| `ERROR` | The live fetch or parse failed |

`NULL_MATCH` lines never count toward `PASS` — a genuine `0.00` is treated as
real evidence, blank is not, and the two are never confused.

## Testing

```bash
npm test                 # backend — mocked HTTP and PostgreSQL, no live Tally needed
npm run test:db-live      # one suite that does need a live PostgreSQL connection
cd frontend && npm test   # frontend component tests (Vitest)
```

The backend suite covers period calculation, XML parsing (P&L, Balance
Sheet, Chart of Accounts, vouchers, stock items), amount parsing, database
persistence, extraction/validation orchestration, voucher classification and
matching, and the reconciliation rules — using real captured Tally XML as
fixtures (`tests/fixtures/`).

## Scripts reference

| Script | Purpose |
|--------|---------|
| `npm run typecheck` | Type-check the backend (no emitted files) |
| `npm run migrate` | Apply pending database migrations |
| `npm run extract` | Extract P&L / Balance Sheet reports |
| `npm run extract-chart` | Extract the Chart of Accounts for a period |
| `npm run extract-stock-items` | Extract stock items (stock drill-down) |
| `npm run extract-vouchers` | Extract vouchers and their ledger entries |
| `npm run validate` | Validate stored snapshots against live Tally |
| `npm run reconcile` | Compare stored P&L ledgers against stored vouchers |
| `npm run api` | Start the backend API server |
| `npm run api:dev` | Start the API server with auto-restart on change |
| `npm test` | Run all backend tests (mocked) |
| `npm run test:db-live` | Run the one test suite that needs a live PostgreSQL connection |

Frontend (`cd frontend`): `npm run dev`, `npm run build`, `npm test`, `npm run lint`.

## Known limitations

- TallyPrime never returns the active company's name in a report response —
  the tool cannot verify which company answered a request. Always confirm
  the correct company is open in Tally before extracting or validating.
- Reconciliation covers P&L ledger lines against posting vouchers only; it
  does not cover Balance Sheet figures (which also depend on opening
  balances that vouchers don't contain), and a voucher missing from both
  sides would go unnoticed.
- Inventory, batch, cost-centre and bill-by-bill detail are not extracted.
- On the sample dataset used during development, one P&L section total
  (Sales Accounts) was found to include stock-only vouchers and
  not-yet-invoiced delivery notes that posting-voucher reconciliation
  doesn't account for — a small residual stayed unexplained. The
  discrepancy is always surfaced, never silently corrected.
- Everything above was exercised against one TallyPrime instance and one
  sample company; the automated test suite proves the logic matches its
  captured fixtures, not that every Tally installation behaves identically.

## Project structure

```
src/
  api/          Express API server
  cli/          CLI entry points (extract, validate, reconcile, ...)
  db/           Connection pool and SQL migrations
  extract/      Extraction orchestration (reports, chart, vouchers, stock)
  tally/        Tally HTTP client, XML request builders and parsers
  validate/     Validation, reconciliation and comparison logic
tests/          Mirrors src/, plus tests/fixtures/ (captured Tally XML)
frontend/       React + Vite web UI
docs/           DEMO_GUIDE.md — a read-only walkthrough of stored data
```
