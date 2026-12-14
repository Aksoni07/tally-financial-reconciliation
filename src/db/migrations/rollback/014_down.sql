-- MANUAL rollback for 014 — run with psql, not `npm run migrate`.

BEGIN;

DROP TABLE IF EXISTS stock_items;
DROP TABLE IF EXISTS stock_extractions;

DELETE FROM schema_migrations WHERE name = '014_stock_items';

COMMIT;
