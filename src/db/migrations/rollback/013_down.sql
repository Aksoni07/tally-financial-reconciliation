-- MANUAL rollback for 013 — run with psql, not `npm run migrate`.

BEGIN;

ALTER TABLE voucher_inventory_entries
  DROP COLUMN IF EXISTS discount_percent;

DELETE FROM schema_migrations WHERE name = '013_voucher_inventory_discount';

COMMIT;
