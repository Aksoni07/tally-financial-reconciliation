-- MANUAL rollback for 008 — run with psql, not `npm run migrate`.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM voucher_ledger_entries WHERE chart_ledger_id IS NOT NULL) THEN
    RAISE EXCEPTION 'voucher_ledger_entries still has chart_ledger_id links; back them up before rolling back 008';
  END IF;
END
$$;

DROP TRIGGER trg_chart_ledger_matches_voucher_extraction ON voucher_ledger_entries;
DROP FUNCTION chart_ledger_matches_voucher_extraction();

ALTER TABLE voucher_ledger_entries
  DROP CONSTRAINT IF EXISTS chk_vle_extraction_requires_match,
  DROP CONSTRAINT IF EXISTS chk_vle_match_note_required,
  DROP CONSTRAINT IF EXISTS chk_vle_match_consistency,
  DROP COLUMN IF EXISTS matched_chart_extraction_id,
  DROP COLUMN IF EXISTS match_note,
  DROP COLUMN IF EXISTS match_status,
  DROP COLUMN IF EXISTS chart_ledger_id;

DELETE FROM schema_migrations WHERE name = '008_voucher_chart_match';

COMMIT;
