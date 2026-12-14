ALTER TABLE report_lines
  ADD COLUMN chart_group_id INTEGER REFERENCES chart_groups(id);

ALTER TABLE report_lines
  ADD COLUMN match_status TEXT NOT NULL DEFAULT 'NOT_ATTEMPTED'
  CHECK (match_status IN ('NOT_ATTEMPTED', 'MATCHED', 'UNMATCHED', 'AMBIGUOUS'));

-- DEFAULT only back-fills existing rows so they satisfy chk_report_line_match_note_required below; match_note stays nullable otherwise.
ALTER TABLE report_lines
  ADD COLUMN match_note TEXT DEFAULT 'not attempted: predates group matching (migration 006)';

ALTER TABLE report_lines
  ADD CONSTRAINT chk_report_line_match_consistency
  CHECK ((chart_group_id IS NOT NULL) = (match_status = 'MATCHED'));

ALTER TABLE report_lines
  ADD CONSTRAINT chk_report_line_match_note_required
  CHECK (match_status = 'MATCHED' OR match_note IS NOT NULL);

CREATE FUNCTION chart_group_matches_snapshot_extraction() RETURNS TRIGGER AS $$
DECLARE
  snap_extraction_id INTEGER;
  group_extraction_id INTEGER;
BEGIN
  IF NEW.chart_group_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT chart_extraction_id INTO snap_extraction_id
    FROM report_snapshots WHERE id = NEW.snapshot_id;

  IF snap_extraction_id IS NULL THEN
    RAISE EXCEPTION
      'report_lines %: chart_group_id set but snapshot % has no chart_extraction_id',
      NEW.id, NEW.snapshot_id;
  END IF;

  SELECT extraction_id INTO group_extraction_id
    FROM chart_groups WHERE id = NEW.chart_group_id;

  IF group_extraction_id IS DISTINCT FROM snap_extraction_id THEN
    RAISE EXCEPTION
      'report_lines %: chart_group_id belongs to extraction %, but snapshot % is linked to extraction %',
      NEW.id, group_extraction_id, NEW.snapshot_id, snap_extraction_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chart_group_matches_extraction
  BEFORE INSERT OR UPDATE OF chart_group_id ON report_lines
  FOR EACH ROW EXECUTE FUNCTION chart_group_matches_snapshot_extraction();
