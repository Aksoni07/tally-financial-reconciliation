-- MANUAL rollback for 007 — run with psql, not `npm run migrate`.
-- A DEFAULT change never rewrites existing rows.

BEGIN;

ALTER TABLE report_detail_lines
  ALTER COLUMN match_note SET DEFAULT 'not attempted: predates chart-of-accounts extraction (migration 005)';

ALTER TABLE report_lines
  ALTER COLUMN match_note SET DEFAULT 'not attempted: predates group matching (migration 006)';

DELETE FROM schema_migrations WHERE name = '007_match_note_default';

COMMIT;
