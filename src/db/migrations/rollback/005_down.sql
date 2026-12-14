-- MANUAL rollback for 005 — run with psql, not `npm run migrate`.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM chart_extractions)
     OR EXISTS (SELECT 1 FROM chart_groups)
     OR EXISTS (SELECT 1 FROM chart_ledgers)
     OR EXISTS (SELECT 1 FROM chart_integrity_issues) THEN
    RAISE EXCEPTION 'chart-of-accounts tables still contain rows; back them up before rolling back 005';
  END IF;

  IF EXISTS (SELECT 1 FROM report_detail_lines WHERE chart_ledger_id IS NOT NULL) THEN
    RAISE EXCEPTION 'report_detail_lines still has chart_ledger_id links; back them up before rolling back 005';
  END IF;

  IF EXISTS (SELECT 1 FROM report_snapshots WHERE chart_extraction_id IS NOT NULL) THEN
    RAISE EXCEPTION 'report_snapshots still has chart_extraction_id links; back them up before rolling back 005';
  END IF;
END
$$;

DROP TRIGGER trg_chart_ledger_matches_extraction ON report_detail_lines;
DROP FUNCTION chart_ledger_matches_snapshot_extraction();

DROP TRIGGER trg_chart_extraction_link_immutable ON report_snapshots;
DROP FUNCTION chart_extraction_link_is_immutable();

ALTER TABLE report_detail_lines
  DROP CONSTRAINT IF EXISTS chk_detail_match_note_required,
  DROP CONSTRAINT IF EXISTS chk_detail_match_consistency,
  DROP COLUMN IF EXISTS match_note,
  DROP COLUMN IF EXISTS match_status,
  DROP COLUMN IF EXISTS chart_ledger_id;

ALTER TABLE report_snapshots
  DROP CONSTRAINT IF EXISTS chk_chart_link_consistency,
  DROP COLUMN IF EXISTS chart_link_status,
  DROP COLUMN IF EXISTS chart_extraction_id;

DROP TABLE chart_integrity_issues;
DROP TABLE chart_ledgers;
DROP TABLE chart_groups;
DROP TABLE chart_extractions;

DELETE FROM schema_migrations WHERE name = '005_chart_of_accounts';

COMMIT;
