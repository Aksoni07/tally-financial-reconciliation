-- MANUAL rollback for 003 — run with psql, not `npm run migrate`.
-- validation_runs.detail_* columns are left in place; old code ignores them.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM report_detail_lines) THEN
    RAISE EXCEPTION 'report_detail_lines still contains rows; back them up before rolling back 003';
  END IF;
END
$$;

DROP TABLE report_detail_lines;

DELETE FROM schema_migrations WHERE name = '003_report_detail_lines';

COMMIT;
