ALTER TABLE report_snapshots
  DROP CONSTRAINT IF EXISTS report_snapshots_status_check;

ALTER TABLE report_snapshots
  ADD CONSTRAINT report_snapshots_status_check
  CHECK (status IN ('PENDING', 'OK', 'NO_DATA', 'ERROR')); -- NO_DATA: Tally returned lines but every amount was blank

ALTER TABLE report_snapshots
  ADD COLUMN IF NOT EXISTS period_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
  CHECK (period_status IN ('UNVERIFIED', 'SUSPECT')); -- no VERIFIED: Tally's response carries no period info

ALTER TABLE report_snapshots
  ADD COLUMN IF NOT EXISTS period_note TEXT;

ALTER TABLE validation_runs
  DROP CONSTRAINT IF EXISTS validation_runs_status_check;

ALTER TABLE validation_runs
  ADD CONSTRAINT validation_runs_status_check
  CHECK (status IN ('PASS', 'FAIL', 'INCONCLUSIVE', 'ERROR'));

ALTER TABLE validation_runs
  ADD COLUMN IF NOT EXISTS null_match_count INTEGER NOT NULL DEFAULT 0; -- rows before this migration still count blank-to-blank lines in matched_count
