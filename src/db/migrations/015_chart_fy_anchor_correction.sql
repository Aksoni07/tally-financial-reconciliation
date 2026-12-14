ALTER TABLE chart_extractions
  ADD COLUMN fy_anchor_date     DATE,
  ADD COLUMN fy_ledger_request  TEXT,
  ADD COLUMN fy_ledger_response TEXT;

ALTER TABLE chart_extractions
  ADD CONSTRAINT chk_chart_fy_request_requires_anchor
  CHECK ((fy_ledger_request IS NULL) = (fy_anchor_date IS NULL));

ALTER TABLE chart_ledgers
  ADD COLUMN raw_fy_opening     TEXT,
  ADD COLUMN fy_opening_balance NUMERIC(20, 2),
  ADD COLUMN raw_fy_closing     TEXT,
  ADD COLUMN fy_closing_balance NUMERIC(20, 2);

ALTER TABLE chart_ledgers
  ADD CONSTRAINT chk_chart_ledger_fy_opening_null CHECK ((raw_fy_opening IS NULL) = (fy_opening_balance IS NULL)),
  ADD CONSTRAINT chk_chart_ledger_fy_closing_null CHECK ((raw_fy_closing IS NULL) = (fy_closing_balance IS NULL));
