CREATE TABLE voucher_entry_chart_matches (
  voucher_ledger_entry_id INTEGER NOT NULL
    REFERENCES voucher_ledger_entries(id) ON DELETE CASCADE,
  chart_extraction_id INTEGER NOT NULL
    REFERENCES chart_extractions(id) ON DELETE CASCADE,
  chart_ledger_id INTEGER REFERENCES chart_ledgers(id),
  match_status TEXT NOT NULL
    CHECK (match_status IN ('MATCHED', 'UNMATCHED', 'AMBIGUOUS')),
  match_note TEXT NOT NULL,
  matched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (voucher_ledger_entry_id, chart_extraction_id),
  CHECK ((chart_ledger_id IS NOT NULL) = (match_status = 'MATCHED'))
);

INSERT INTO voucher_entry_chart_matches
  (voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id, match_status, match_note)
SELECT id, matched_chart_extraction_id, chart_ledger_id, match_status, match_note
  FROM voucher_ledger_entries
 WHERE matched_chart_extraction_id IS NOT NULL;

CREATE INDEX idx_voucher_entry_chart_matches_ledger
  ON voucher_entry_chart_matches(chart_ledger_id, chart_extraction_id)
  WHERE match_status = 'MATCHED';

CREATE FUNCTION voucher_chart_match_company_and_ledger() RETURNS TRIGGER AS $$
DECLARE
  voucher_company_id INTEGER;
  chart_company_id INTEGER;
  ledger_extraction_id INTEGER;
BEGIN
  SELECT vx.company_id INTO voucher_company_id
    FROM voucher_ledger_entries e
    JOIN vouchers v ON v.id = e.voucher_id
    JOIN voucher_extractions vx ON vx.id = v.extraction_id
   WHERE e.id = NEW.voucher_ledger_entry_id;

  SELECT company_id INTO chart_company_id
    FROM chart_extractions
   WHERE id = NEW.chart_extraction_id;

  IF voucher_company_id IS DISTINCT FROM chart_company_id THEN
    RAISE EXCEPTION
      'voucher entry % and chart extraction % belong to different companies',
      NEW.voucher_ledger_entry_id, NEW.chart_extraction_id;
  END IF;

  IF NEW.chart_ledger_id IS NOT NULL THEN
    SELECT extraction_id INTO ledger_extraction_id
      FROM chart_ledgers WHERE id = NEW.chart_ledger_id;

    IF ledger_extraction_id IS DISTINCT FROM NEW.chart_extraction_id THEN
      RAISE EXCEPTION
        'chart ledger % belongs to extraction %, not chart extraction %',
        NEW.chart_ledger_id, ledger_extraction_id, NEW.chart_extraction_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_voucher_chart_match_company_and_ledger
  BEFORE INSERT OR UPDATE OF voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id
  ON voucher_entry_chart_matches
  FOR EACH ROW EXECUTE FUNCTION voucher_chart_match_company_and_ledger();
