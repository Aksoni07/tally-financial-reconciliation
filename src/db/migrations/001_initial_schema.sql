-- ─────────────────────────────────────────────────────────────────────────────
-- Migration: 001_initial_schema
--
-- This file contains ONLY DDL statements. BEGIN/COMMIT and the
-- schema_migrations INSERT are managed by the migration runner (run.ts),
-- which wraps everything in a single transaction. If any statement here
-- fails, the entire transaction rolls back and schema_migrations is not
-- updated, so the next run retries from scratch.
-- ─────────────────────────────────────────────────────────────────────────────


-- ── companies ────────────────────────────────────────────────────────────────
-- One row per Tally company encountered during extraction.
-- tally_name is the exact NAME attribute from the XML COMPANY element.
-- Used to look up or insert the company on every extraction run.
CREATE TABLE companies (
  id         SERIAL       PRIMARY KEY,
  name       TEXT         NOT NULL,
  tally_name TEXT         NOT NULL UNIQUE,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);


-- ── report_snapshots ─────────────────────────────────────────────────────────
-- One row per extraction attempt.
--
-- Lifecycle:
--   PENDING → inserted before Tally is contacted (auto-committed).
--   OK      → set inside the same transaction that writes report_lines.
--   ERROR   → set after a failed attempt — lines are absent or rolled back.
--
-- If the process is killed after PENDING is written but before OK/ERROR,
-- the row stays PENDING. The validator ignores PENDING snapshots.
--
-- Date semantics:
--   from_date and to_date are the exact values sent to Tally as
--   SVFROMDATE and SVTODATE respectively.
--   For PROFIT_AND_LOSS: both dates define the reporting period.
--   For BALANCE_SHEET:   to_date is the "as of" date.
--                        Whether from_date affects the BS response is
--                        unverified — stored as sent until confirmed.
CREATE TABLE report_snapshots (
  id            SERIAL       PRIMARY KEY,
  company_id    INTEGER      NOT NULL REFERENCES companies(id),
  report_type   TEXT         NOT NULL
                  CHECK (report_type IN ('PROFIT_AND_LOSS', 'BALANCE_SHEET')),
  from_date     DATE         NOT NULL,
  to_date       DATE         NOT NULL,
  period_label  TEXT,
  fetched_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  status        TEXT         NOT NULL DEFAULT 'PENDING'
                  CHECK (status IN ('PENDING', 'OK', 'ERROR')),
  error_message TEXT,
  raw_request   TEXT,
  raw_response  TEXT,
  CONSTRAINT chk_dates CHECK (from_date <= to_date)
);


-- ── report_lines ─────────────────────────────────────────────────────────────
-- Individual financial rows from one snapshot.
-- Only present when the parent snapshot has status = 'OK' (lines are written
-- inside the same transaction that flips status to OK).
--
-- raw_amount : verbatim string from the XML element. NULL if the element
--              was empty. Never converted to zero silently.
-- amount     : NUMERIC(20,2). NULL if and only if raw_amount is NULL.
--              Signs are stored exactly as returned by Tally — never negated.
--              pg returns NUMERIC as a string — compare as strings, not floats.
--
-- is_group_total : TRUE  when amount came from BSMAINAMT (group header total).
--                  FALSE when amount came from PLSUBAMT or BSSUBAMT (detail line).
-- amount_field   : the exact XML element name the value was read from.
--                  Preserved for audit and debugging.
CREATE TABLE report_lines (
  id             SERIAL    PRIMARY KEY,
  snapshot_id    INTEGER   NOT NULL
                   REFERENCES report_snapshots(id) ON DELETE CASCADE,
  line_order     INTEGER   NOT NULL,
  line_label     TEXT      NOT NULL,
  is_group_total BOOLEAN   NOT NULL,
  amount_field   TEXT      NOT NULL,
  raw_amount     TEXT,
  amount         NUMERIC(20, 2),
  CONSTRAINT uq_line
    UNIQUE (snapshot_id, line_order),
  CONSTRAINT chk_amount_null_consistency
    CHECK ((raw_amount IS NULL) = (amount IS NULL))
);


-- ── validation_runs ──────────────────────────────────────────────────────────
-- One row per execution of the validate command.
-- detail_json holds the per-line comparison result array so the full
-- history is inspectable without re-running the validator.
--
-- Each element of detail_json has this shape:
--   {
--     "line_order":     number,
--     "line_label":     string,
--     "is_group_total": boolean,
--     "result":         "MATCH" | "MISMATCH" | "ONLY_IN_DB" |
--                       "ONLY_IN_TALLY" | "STRUCTURAL_CHANGE",
--     "stored_amount":  string | null,
--     "live_amount":    string | null
--   }
CREATE TABLE validation_runs (
  id                   SERIAL       PRIMARY KEY,
  snapshot_id          INTEGER      NOT NULL
                         REFERENCES report_snapshots(id),
  run_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  status               TEXT         NOT NULL
                         CHECK (status IN ('PASS', 'FAIL', 'ERROR')),
  error_message        TEXT,
  matched_count        INTEGER      NOT NULL DEFAULT 0,
  mismatch_count       INTEGER      NOT NULL DEFAULT 0,
  only_in_db_count     INTEGER      NOT NULL DEFAULT 0,
  only_in_tally_count  INTEGER      NOT NULL DEFAULT 0,
  detail_json          JSONB        NOT NULL DEFAULT '[]'::jsonb
);


-- ── indexes ──────────────────────────────────────────────────────────────────

-- Used by the validator when selecting the latest OK snapshot for a
-- given company, report type, and date range.
CREATE INDEX idx_snapshots_lookup
  ON report_snapshots(company_id, report_type, from_date, to_date, status);

-- Used when loading all lines for a snapshot, ordered for display and matching.
CREATE INDEX idx_lines_snapshot
  ON report_lines(snapshot_id, line_order);

-- Used when querying validation history for a snapshot.
CREATE INDEX idx_validation_snapshot
  ON validation_runs(snapshot_id);
