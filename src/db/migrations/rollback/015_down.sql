-- MANUAL rollback for 015 — run with psql, not `npm run migrate`.
BEGIN;

ALTER TABLE chart_ledgers
  DROP CONSTRAINT IF EXISTS chk_chart_ledger_fy_closing_null,
  DROP CONSTRAINT IF EXISTS chk_chart_ledger_fy_opening_null,
  DROP COLUMN IF EXISTS fy_closing_balance,
  DROP COLUMN IF EXISTS raw_fy_closing,
  DROP COLUMN IF EXISTS fy_opening_balance,
  DROP COLUMN IF EXISTS raw_fy_opening;

ALTER TABLE chart_extractions
  DROP CONSTRAINT IF EXISTS chk_chart_fy_request_requires_anchor,
  DROP COLUMN IF EXISTS fy_ledger_response,
  DROP COLUMN IF EXISTS fy_ledger_request,
  DROP COLUMN IF EXISTS fy_anchor_date;

DELETE FROM schema_migrations WHERE name = '015_chart_fy_anchor_correction';
COMMIT;
