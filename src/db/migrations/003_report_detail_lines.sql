-- Kept separate from report_lines: a summary line already includes its children, so combining them would double-count any SUM.
CREATE TABLE IF NOT EXISTS report_detail_lines (
  id                SERIAL    PRIMARY KEY,
  snapshot_id       INTEGER   NOT NULL
                      REFERENCES report_snapshots(id) ON DELETE CASCADE,
  detail_order      INTEGER   NOT NULL,
  parent_line_order INTEGER   NOT NULL,
  parent_label      TEXT      NOT NULL,
  line_label        TEXT      NOT NULL, -- not unique: two ledgers under different parents can share a name (e.g. both "Rent")
  raw_label         TEXT      NOT NULL,
  amount_field      TEXT      NOT NULL,
  raw_amount        TEXT,
  amount            NUMERIC(20, 2),
  CONSTRAINT uq_detail
    UNIQUE (snapshot_id, detail_order),
  CONSTRAINT fk_detail_parent
    FOREIGN KEY (snapshot_id, parent_line_order)
    REFERENCES report_lines (snapshot_id, line_order) ON DELETE CASCADE,
  CONSTRAINT chk_detail_amount_null_consistency
    CHECK ((raw_amount IS NULL) = (amount IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_detail_snapshot
  ON report_detail_lines(snapshot_id, detail_order);

ALTER TABLE validation_runs
  ADD COLUMN IF NOT EXISTS detail_matched_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE validation_runs
  ADD COLUMN IF NOT EXISTS detail_mismatch_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE validation_runs
  ADD COLUMN IF NOT EXISTS detail_only_in_db_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE validation_runs
  ADD COLUMN IF NOT EXISTS detail_only_in_tally_count INTEGER NOT NULL DEFAULT 0;
