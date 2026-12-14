# Demonstration guide

This guide demonstrates existing stored data only. It does not require a new
extraction, validation, matching, reconciliation, or database write.

## Prerequisites

- Node.js 24 or later and PostgreSQL 16 or later.
- A database already initialized with migrations `001` through `008` and the
  historical data containing snapshots #143 and #174.
- A `.env` file based on `.env.example`. Supply real local PostgreSQL values;
  this guide does not prescribe credentials.
- TallyPrime is only needed for live connection/extraction demonstrations. It
  must have its HTTP server enabled and the intended company open. Historical
  browsing below remains useful when Tally is unavailable.

## Start the application

```bash
npm install
npm run api
```

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open the Vite address printed by the frontend (normally
`http://localhost:5173`). Confirm the Dashboard connection cards, then use
Tally Connection to select the company whose persisted records you intend to
browse. This UI selection does not change the company open in TallyPrime.

## 10–15 minute walkthrough

1. **Dashboard and Tally Connection (1 minute).** Explain that Tally's active
   company cannot be proved from a report response; the correct company must
   be open in Tally before a live extraction or validation.
2. **Extraction Snapshots (1 minute).** Open Extraction Snapshots and filter
   to the selected company. Open an existing P&L or Balance Sheet snapshot to
   show preserved raw/parsed report values and period status. Do not press
   Extract for this read-only walkthrough.
3. **Chart of Accounts (2 minutes).** Explicitly select a chart extraction.
   Expand groups and subgroups, open a ledger, and follow a matched voucher
   link. The tree uses stored GUID identity; unplaced records remain visible
   rather than being re-parented.
4. **Voucher Viewer and Voucher Detail (2 minutes).** Select an existing
   voucher extraction, then a voucher. Point out raw names/amounts, signed
   debit/credit direction, matching notes, and the distinction among MATCHED,
   UNMATCHED, AMBIGUOUS, and NOT_ATTEMPTED. The 13 ambiguous Rent entries are
   deliberately not resolved.
5. **Validation History and Reconciliation (2 minutes).** Browse existing
   validation history. In Reconciliation, explicitly choose an existing P&L
   snapshot; the API uses that exact id, including when duplicate-period
   snapshots exist. Avoid running live validation if you do not want to add a
   validation-history record.
6. **Group Assessments (3 minutes).** Select snapshot **#143** and run the
   read-only assessment. Show Sales Accounts as `DISCREPANCY`, Indirect
   Incomes as `UNAVAILABLE`, and Indirect Expenses as `UNAVAILABLE` because a
   duplicate ledger name cannot be safely attributed. Then select Balance
   Sheet snapshot **#174**: Loans (Liability), Fixed Assets, and Investments
   are `PASS`; Capital Account, Current Liabilities, and Current Assets are
   `UNAVAILABLE` because stored closing balances are missing. These are not
   partial totals.

## Important financial caveats

- `NULL` means Tally supplied no value; it is never displayed or calculated as
  zero.
- A successful extraction or validation does not prove Tally honored a
  requested P&L date range. The stored `UNVERIFIED`/`SUSPECT` period status
  must remain visible. Balance Sheets use their as-of (`to_date`) semantics.
- P&L reconciliation is corroborating evidence based on stored vouchers, not
  Balance Sheet voucher reconciliation. The known Sales Accounts residual is
  deliberately reported, not corrected.
- Group assessments are read-only. `UNAVAILABLE` means the required linked
  data, unique identity, exact balance date, or voucher coverage was absent.
- Inventory, batches, bill allocations, and cost-centre features are outside
  this delivery scope.

## Verification commands

```bash
npm test
npm run typecheck
cd frontend
npm test
npm run build
```

`npm run migrate`, extraction commands, validation, and reconciliation are
intentionally omitted from this guide because they are not needed to browse
the existing demonstration data.
