
ALTER TABLE report_detail_lines
  ADD COLUMN chart_group_id INTEGER REFERENCES chart_groups(id);

ALTER TABLE report_detail_lines
  ADD CONSTRAINT chk_detail_match_group_exclusive
  CHECK (NOT (chart_ledger_id IS NOT NULL AND chart_group_id IS NOT NULL));


ALTER TABLE report_detail_lines
  DROP CONSTRAINT chk_detail_match_consistency;

ALTER TABLE report_detail_lines
  ADD CONSTRAINT chk_detail_match_consistency
  CHECK ((chart_ledger_id IS NOT NULL OR chart_group_id IS NOT NULL) = (match_status = 'MATCHED'));


CREATE FUNCTION chart_detail_group_matches_snapshot_extraction() RETURNS TRIGGER AS $$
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
      'report_detail_lines %: chart_group_id set but snapshot % has no chart_extraction_id',
      NEW.id, NEW.snapshot_id;
  END IF;

  SELECT extraction_id INTO group_extraction_id
    FROM chart_groups WHERE id = NEW.chart_group_id;

  IF group_extraction_id IS DISTINCT FROM snap_extraction_id THEN
    RAISE EXCEPTION
      'report_detail_lines %: chart_group_id belongs to extraction %, but snapshot % is linked to extraction %',
      NEW.id, group_extraction_id, NEW.snapshot_id, snap_extraction_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chart_detail_group_matches_extraction
  BEFORE INSERT OR UPDATE OF chart_group_id ON report_detail_lines
  FOR EACH ROW EXECUTE FUNCTION chart_detail_group_matches_snapshot_extraction();
