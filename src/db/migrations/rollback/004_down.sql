-- MANUAL rollback for 004 — run with psql, not `npm run migrate`.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM voucher_extractions)
     OR EXISTS (SELECT 1 FROM vouchers)
     OR EXISTS (SELECT 1 FROM voucher_ledger_entries) THEN
    RAISE EXCEPTION 'voucher tables still contain rows; back them up before rolling back 004';
  END IF;
END
$$;

DROP TABLE voucher_ledger_entries;
DROP TABLE vouchers;
DROP TABLE voucher_extractions;

DELETE FROM schema_migrations WHERE name = '004_vouchers';

COMMIT;
