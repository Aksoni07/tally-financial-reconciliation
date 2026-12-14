ALTER TABLE voucher_ledger_entries
  ADD COLUMN chart_ledger_id INTEGER REFERENCES chart_ledgers(id);

ALTER TABLE voucher_ledger_entries
  ADD COLUMN match_status TEXT NOT NULL DEFAULT 'NOT_ATTEMPTED'
  CHECK (match_status IN ('NOT_ATTEMPTED', 'MATCHED', 'UNMATCHED', 'AMBIGUOUS'));

ALTER TABLE voucher_ledger_entries
  ADD COLUMN match_note TEXT DEFAULT 'not attempted: predates voucher-ledger chart matching (migration 008)';

-- Records which chart extraction was chosen for this match; unlike report lines, a voucher extraction has no single linked chart extraction.
ALTER TABLE voucher_ledger_entries
  ADD COLUMN matched_chart_extraction_id INTEGER REFERENCES chart_extractions(id);

ALTER TABLE voucher_ledger_entries
  ADD CONSTRAINT chk_vle_match_consistency
  CHECK ((chart_ledger_id IS NOT NULL) = (match_status = 'MATCHED'));

ALTER TABLE voucher_ledger_entries
  ADD CONSTRAINT chk_vle_match_note_required
  CHECK (match_status = 'MATCHED' OR match_note IS NOT NULL);

ALTER TABLE voucher_ledger_entries
  ADD CONSTRAINT chk_vle_extraction_requires_match
  CHECK ((matched_chart_extraction_id IS NOT NULL) = (match_status <> 'NOT_ATTEMPTED'));

CREATE FUNCTION chart_ledger_matches_voucher_extraction() RETURNS TRIGGER AS $$
DECLARE
  ledger_extraction_id INTEGER;
BEGIN
  IF NEW.chart_ledger_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.matched_chart_extraction_id IS NULL THEN
    RAISE EXCEPTION
      'voucher_ledger_entries %: chart_ledger_id set but matched_chart_extraction_id is NULL',
      NEW.id;
  END IF;

  SELECT extraction_id INTO ledger_extraction_id
    FROM chart_ledgers WHERE id = NEW.chart_ledger_id;

  IF ledger_extraction_id IS DISTINCT FROM NEW.matched_chart_extraction_id THEN
    RAISE EXCEPTION
      'voucher_ledger_entries %: chart_ledger_id belongs to extraction %, but matched_chart_extraction_id is %',
      NEW.id, ledger_extraction_id, NEW.matched_chart_extraction_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chart_ledger_matches_voucher_extraction
  BEFORE INSERT OR UPDATE OF chart_ledger_id, matched_chart_extraction_id ON voucher_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION chart_ledger_matches_voucher_extraction();
