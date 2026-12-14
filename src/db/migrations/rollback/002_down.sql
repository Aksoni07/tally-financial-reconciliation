-- MANUAL rollback for 002 — run with psql, not `npm run migrate`.
-- Added columns are left in place; dropping them would destroy data.

BEGIN;

ALTER TABLE report_snapshots DROP CONSTRAINT IF EXISTS report_snapshots_status_check;
ALTER TABLE report_snapshots ADD CONSTRAINT report_snapshots_status_check
  CHECK (status IN ('PENDING', 'OK', 'ERROR'));

ALTER TABLE validation_runs DROP CONSTRAINT IF EXISTS validation_runs_status_check;
ALTER TABLE validation_runs ADD CONSTRAINT validation_runs_status_check
  CHECK (status IN ('PASS', 'FAIL', 'ERROR'));

DELETE FROM schema_migrations WHERE name = '002_no_data_and_period_status';

COMMIT;
