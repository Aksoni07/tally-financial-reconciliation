-- MANUAL rollback for 011 — run with psql, not `npm run migrate`.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM report_detail_lines WHERE chart_group_id IS NOT NULL) THEN
    RAISE EXCEPTION 'report_detail_lines still has chart_group_id links; back them up before rolling back 011';
  END IF;
END
$$;

DROP TRIGGER trg_chart_detail_group_matches_extraction ON report_detail_lines;
DROP FUNCTION chart_detail_group_matches_snapshot_extraction();

ALTER TABLE report_detail_lines
  DROP CONSTRAINT IF EXISTS chk_detail_match_consistency,
  DROP CONSTRAINT IF EXISTS chk_detail_match_group_exclusive;

-- Restores the exact ledger-only constraint from migration 005.
ALTER TABLE report_detail_lines
  ADD CONSTRAINT chk_detail_match_consistency
  CHECK ((chart_ledger_id IS NOT NULL) = (match_status = 'MATCHED'));

ALTER TABLE report_detail_lines
  DROP COLUMN IF EXISTS chart_group_id;

DELETE FROM schema_migrations WHERE name = '011_report_detail_line_group_match';

COMMIT;
