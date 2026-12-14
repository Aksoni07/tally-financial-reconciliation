CREATE TABLE companies (
  id         SERIAL       PRIMARY KEY,
  name       TEXT         NOT NULL,
  tally_name TEXT         NOT NULL UNIQUE, -- exact NAME attribute from the XML COMPANY element
  created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);


CREATE TABLE report_snapshots (
  id            SERIAL       PRIMARY KEY,
  company_id    INTEGER      NOT NULL REFERENCES companies(id),
  report_type   TEXT         NOT NULL
                  CHECK (report_type IN ('PROFIT_AND_LOSS', 'BALANCE_SHEET')),
  from_date     DATE         NOT NULL,
  to_date       DATE         NOT NULL, -- for BALANCE_SHEET, the "as of" date; from_date is sent but not meaningful
  period_label  TEXT,
  fetched_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  status        TEXT         NOT NULL DEFAULT 'PENDING'
                  CHECK (status IN ('PENDING', 'OK', 'ERROR')),
  error_message TEXT,
  raw_request   TEXT,
  raw_response  TEXT,
  CONSTRAINT chk_dates CHECK (from_date <= to_date)
);


CREATE TABLE report_lines (
  id             SERIAL    PRIMARY KEY,
  snapshot_id    INTEGER   NOT NULL
                   REFERENCES report_snapshots(id) ON DELETE CASCADE,
  line_order     INTEGER   NOT NULL,
  line_label     TEXT      NOT NULL,
  is_group_total BOOLEAN   NOT NULL, -- TRUE = BSMAINAMT (group total), FALSE = PLSUBAMT/BSSUBAMT (detail line)
  amount_field   TEXT      NOT NULL,
  raw_amount     TEXT, -- NULL, never 0, if blank
  amount         NUMERIC(20, 2),
  CONSTRAINT uq_line
    UNIQUE (snapshot_id, line_order),
  CONSTRAINT chk_amount_null_consistency
    CHECK ((raw_amount IS NULL) = (amount IS NULL))
);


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


CREATE INDEX idx_snapshots_lookup
  ON report_snapshots(company_id, report_type, from_date, to_date, status);

CREATE INDEX idx_lines_snapshot
  ON report_lines(snapshot_id, line_order);

CREATE INDEX idx_validation_snapshot
  ON validation_runs(snapshot_id);
