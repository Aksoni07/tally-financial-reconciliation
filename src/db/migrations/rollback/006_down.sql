-- MANUAL rollback for 006 — run with psql, not `npm run migrate`.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM report_lines WHERE chart_group_id IS NOT NULL) THEN
    RAISE EXCEPTION 'report_lines still has chart_group_id links; back them up before rolling back 006';
  END IF;
END
$$;

DROP TRIGGER trg_chart_group_matches_extraction ON report_lines;
DROP FUNCTION chart_group_matches_snapshot_extraction();

ALTER TABLE report_lines
  DROP CONSTRAINT IF EXISTS chk_report_line_match_note_required,
  DROP CONSTRAINT IF EXISTS chk_report_line_match_consistency,
  DROP COLUMN IF EXISTS match_note,
  DROP COLUMN IF EXISTS match_status,
  DROP COLUMN IF EXISTS chart_group_id;

DELETE FROM schema_migrations WHERE name = '006_report_group_match';

COMMIT;
