CREATE TABLE IF NOT EXISTS stock_extractions (
  id                     SERIAL       PRIMARY KEY,
  company_id             INTEGER      NOT NULL REFERENCES companies(id),
  balance_from_date      DATE         NOT NULL,
  balance_to_date        DATE         NOT NULL,
  fetched_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  status                 TEXT         NOT NULL DEFAULT 'PENDING'
                           CHECK (status IN ('PENDING', 'OK', 'ERROR')),
  error_message          TEXT,
  stock_item_request     TEXT,
  stock_item_response    TEXT,
  item_count             INTEGER,
  CONSTRAINT chk_stock_ext_dates CHECK (balance_from_date <= balance_to_date)
);


CREATE TABLE IF NOT EXISTS stock_items (
  id                       SERIAL     PRIMARY KEY,
  extraction_id            INTEGER    NOT NULL
                             REFERENCES stock_extractions(id) ON DELETE CASCADE,
  guid                     TEXT       NOT NULL,
  master_id                INTEGER    NOT NULL,
  alter_id                 INTEGER    NOT NULL,
  name                     TEXT       NOT NULL,
  raw_name                 TEXT       NOT NULL,
  
  parent_stock_group_name  TEXT       NOT NULL,
  base_units               TEXT,
  raw_opening_qty          TEXT,
  raw_opening_value        TEXT,
  opening_value            NUMERIC(20, 2),
  raw_closing_qty          TEXT,
  raw_closing_value        TEXT,
  closing_value            NUMERIC(20, 2),
  CONSTRAINT uq_stock_item_guid   UNIQUE (extraction_id, guid),
  CONSTRAINT uq_stock_item_master UNIQUE (extraction_id, master_id),
  CONSTRAINT chk_stock_item_opening_null
    CHECK ((raw_opening_value IS NULL) = (opening_value IS NULL)),
  CONSTRAINT chk_stock_item_closing_null
    CHECK ((raw_closing_value IS NULL) = (closing_value IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_stock_items_extraction ON stock_items(extraction_id);
