-- MANUAL rollback for 012 — run with psql, not `npm run migrate`.

BEGIN;

DROP TABLE IF EXISTS voucher_inventory_entries;

DELETE FROM schema_migrations WHERE name = '012_voucher_inventory_entries';

COMMIT;
