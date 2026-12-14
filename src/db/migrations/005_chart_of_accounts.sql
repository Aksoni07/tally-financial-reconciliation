CREATE TABLE chart_extractions (
  id                    SERIAL       PRIMARY KEY,
  company_id            INTEGER      NOT NULL REFERENCES companies(id),
  fetched_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  balance_from_date     DATE,
  balance_to_date       DATE,
  status                TEXT         NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING', 'OK', 'PARTIAL', 'ERROR')),
  error_message         TEXT,
  group_request         TEXT,
  group_response        TEXT,
  ledger_request        TEXT,
  ledger_response       TEXT,
  group_count           INTEGER,
  ledger_count          INTEGER,
  integrity_issue_count INTEGER      NOT NULL DEFAULT 0,
  CONSTRAINT chk_chart_balance_dates
    CHECK (
      (balance_from_date IS NULL AND balance_to_date IS NULL)
      OR (balance_from_date IS NOT NULL AND balance_to_date IS NOT NULL
          AND balance_from_date <= balance_to_date)
    ),
  -- Checks ledger_request, not ledger_response, so this holds from the PENDING row onward.
  CONSTRAINT chk_chart_ledger_requires_dates
    CHECK ((ledger_request IS NULL) = (balance_to_date IS NULL))
);

CREATE INDEX idx_chart_extractions_company
  ON chart_extractions(company_id, fetched_at);

CREATE INDEX idx_chart_extractions_balance_lookup
  ON chart_extractions(company_id, balance_to_date, status);


-- Keyed by (extraction_id, guid), not name; parent_guid is resolved at write time since Tally's PARENT field is a name reference, not a GUID.
CREATE TABLE chart_groups (
  id              SERIAL     PRIMARY KEY,
  extraction_id   INTEGER    NOT NULL REFERENCES chart_extractions(id) ON DELETE CASCADE,
  guid            TEXT       NOT NULL,
  master_id       INTEGER    NOT NULL,
  alter_id        INTEGER    NOT NULL,
  name            TEXT       NOT NULL,
  raw_name        TEXT       NOT NULL,
  parent_guid     TEXT,
  raw_parent_name TEXT       NOT NULL,
  is_root         BOOLEAN    NOT NULL,
  depth           INTEGER,
  CONSTRAINT uq_chart_group_guid   UNIQUE (extraction_id, guid),
  CONSTRAINT uq_chart_group_master UNIQUE (extraction_id, master_id),
  -- Deferred to COMMIT so rows inserted in the same batch can reference each other; cycles are flagged in chart_integrity_issues, not rejected.
  CONSTRAINT fk_chart_group_parent
    FOREIGN KEY (extraction_id, parent_guid)
    REFERENCES chart_groups (extraction_id, guid)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX idx_chart_groups_extraction ON chart_groups(extraction_id);
CREATE INDEX idx_chart_groups_name       ON chart_groups(extraction_id, name);


CREATE TABLE chart_ledgers (
  id                 SERIAL     PRIMARY KEY,
  extraction_id      INTEGER    NOT NULL REFERENCES chart_extractions(id) ON DELETE CASCADE,
  guid               TEXT       NOT NULL,
  master_id          INTEGER    NOT NULL,
  alter_id           INTEGER    NOT NULL,
  name               TEXT       NOT NULL,
  raw_name           TEXT       NOT NULL,
  parent_group_guid  TEXT,
  raw_parent_name    TEXT       NOT NULL,
  -- True for a reserved ledger whose own PARENT is the root marker, not a group (e.g. "Profit & Loss A/c").
  is_root            BOOLEAN    NOT NULL DEFAULT FALSE,
  raw_opening        TEXT,
  opening_balance    NUMERIC(20, 2),
  raw_closing        TEXT,
  closing_balance    NUMERIC(20, 2),
  CONSTRAINT uq_chart_ledger_guid   UNIQUE (extraction_id, guid),
  CONSTRAINT uq_chart_ledger_master UNIQUE (extraction_id, master_id),
  CONSTRAINT chk_chart_ledger_opening_null CHECK ((raw_opening IS NULL) = (opening_balance IS NULL)),
  CONSTRAINT chk_chart_ledger_closing_null CHECK ((raw_closing IS NULL) = (closing_balance IS NULL)),
  CONSTRAINT fk_chart_ledger_parent
    FOREIGN KEY (extraction_id, parent_group_guid)
    REFERENCES chart_groups (extraction_id, guid)
);

CREATE INDEX idx_chart_ledgers_extraction ON chart_ledgers(extraction_id);
CREATE INDEX idx_chart_ledgers_name       ON chart_ledgers(extraction_id, name);


-- Diagnostic overlay, not a gate: groups/ledgers are inserted as received regardless; a row here just flags the issue.
CREATE TABLE chart_integrity_issues (
  id             SERIAL    PRIMARY KEY,
  extraction_id  INTEGER   NOT NULL REFERENCES chart_extractions(id) ON DELETE CASCADE,
  issue_type     TEXT      NOT NULL
                   CHECK (issue_type IN (
                     'MISSING_PARENT',
                     'DUPLICATE_NAME',
                     'ORPHAN',
                     'CYCLE'
                   )),
  subject_table  TEXT      NOT NULL CHECK (subject_table IN ('chart_groups', 'chart_ledgers')),
  subject_guid   TEXT      NOT NULL,
  detail         TEXT      NOT NULL
);

CREATE INDEX idx_chart_integrity_extraction ON chart_integrity_issues(extraction_id);


-- Decided once, at extraction time, by an exact balance_to_date match, never "closest before".
ALTER TABLE report_snapshots
  ADD COLUMN chart_extraction_id INTEGER REFERENCES chart_extractions(id);

ALTER TABLE report_snapshots
  ADD COLUMN chart_link_status TEXT NOT NULL DEFAULT 'NOT_REQUESTED'
  CHECK (chart_link_status IN ('NOT_REQUESTED', 'LINKED', 'NO_EXTRACTION_AVAILABLE'));

ALTER TABLE report_snapshots
  ADD CONSTRAINT chk_chart_link_consistency
  CHECK ((chart_link_status = 'LINKED') = (chart_extraction_id IS NOT NULL));

CREATE FUNCTION chart_extraction_link_is_immutable() RETURNS TRIGGER AS $$
BEGIN
  IF OLD.chart_extraction_id IS NOT NULL
     AND NEW.chart_extraction_id IS DISTINCT FROM OLD.chart_extraction_id THEN
    RAISE EXCEPTION 'report_snapshots.chart_extraction_id is write-once (snapshot %)', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chart_extraction_link_immutable
  BEFORE UPDATE OF chart_extraction_id ON report_snapshots
  FOR EACH ROW EXECUTE FUNCTION chart_extraction_link_is_immutable();


-- Must come from the ledger-match algorithm (src/extract/chart_match.ts), never a bare name lookup.
ALTER TABLE report_detail_lines
  ADD COLUMN chart_ledger_id INTEGER REFERENCES chart_ledgers(id);

ALTER TABLE report_detail_lines
  ADD COLUMN match_status TEXT NOT NULL DEFAULT 'NOT_ATTEMPTED'
  CHECK (match_status IN ('NOT_ATTEMPTED', 'MATCHED', 'UNMATCHED', 'AMBIGUOUS'));

-- DEFAULT only back-fills pre-existing rows (which would otherwise violate chk_detail_match_note_required below); match_note itself stays nullable.
ALTER TABLE report_detail_lines
  ADD COLUMN match_note TEXT DEFAULT 'not attempted: predates chart-of-accounts extraction (migration 005)';

ALTER TABLE report_detail_lines
  ADD CONSTRAINT chk_detail_match_consistency
  CHECK ((chart_ledger_id IS NOT NULL) = (match_status = 'MATCHED'));

ALTER TABLE report_detail_lines
  ADD CONSTRAINT chk_detail_match_note_required
  CHECK (match_status = 'MATCHED' OR match_note IS NOT NULL);

CREATE FUNCTION chart_ledger_matches_snapshot_extraction() RETURNS TRIGGER AS $$
DECLARE
snapshot_id INTEGER;
  ledger_extraction_id INTEGER;
BEGIN
  IF NEW.chart_ledger_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT chart_extraction_id INTO snap_extraction_id
    FROM report_snapshots WHERE id = NEW.snapshot_id;

  IF snap_extraction_id IS NULL THEN
    RAISE EXCEPTION
      'report_detail_lines %: chart_ledger_id set but snapshot % has no chart_extraction_id',
      NEW.id, NEW.snapshot_id;
  END IF;

  SELECT extraction_id INTO ledger_extraction_id
    FROM chart_ledgers WHERE id = NEW.chart_ledger_id;

  IF ledger_extraction_id IS DISTINCT FROM snap_extraction_id THEN
    RAISE EXCEPTION
      'report_detail_lines %: chart_ledger_id belongs to extraction %, but snapshot % is linked to extraction %',
      NEW.id, ledger_extraction_id, NEW.snapshot_id, snap_extraction_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chart_ledger_matches_extraction
  BEFORE INSERT OR UPDATE OF chart_ledger_id ON report_detail_lines
  FOR EACH ROW EXECUTE FUNCTION chart_ledger_matches_snapshot_extraction();
