CREATE TABLE IF NOT EXISTS voucher_extractions (
  id                      SERIAL       PRIMARY KEY,
  company_id              INTEGER      NOT NULL REFERENCES companies(id),
  from_date               DATE         NOT NULL,
  to_date                 DATE         NOT NULL,
  fetched_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  status                  TEXT         NOT NULL DEFAULT 'PENDING'
                            CHECK (status IN ('PENDING', 'OK', 'NO_DATA', 'ERROR')),
  error_message           TEXT,
  raw_request             TEXT,
  raw_response            TEXT,
  voucher_types_request   TEXT,
  voucher_types_response  TEXT,
  voucher_count           INTEGER,
  in_range_count          INTEGER,
  observed_from_date      DATE,
  observed_to_date        DATE,
  period_check            TEXT -- WIDER_THAN_REQUESTED proves Tally ignored the request; ALL_WITHIN_REQUESTED doesn't prove completeness
                            CHECK (period_check IN
                              ('WIDER_THAN_REQUESTED', 'ALL_WITHIN_REQUESTED', 'EMPTY')),
  period_note             TEXT,
  CONSTRAINT chk_vx_dates CHECK (from_date <= to_date)
);

CREATE TABLE IF NOT EXISTS vouchers (
  id                  SERIAL     PRIMARY KEY,
  extraction_id       INTEGER    NOT NULL
                        REFERENCES voucher_extractions(id) ON DELETE CASCADE,
  guid                TEXT       NOT NULL,
  master_id           TEXT,
  voucher_date        DATE       NOT NULL,
  voucher_type        TEXT       NOT NULL,
  parent_type         TEXT,
  voucher_number      TEXT,
  narration           TEXT,
  is_cancelled        BOOLEAN    NOT NULL,
  is_optional         BOOLEAN    NOT NULL,
  affects_accounts    BOOLEAN, -- TRUE only for a posting type that's not cancelled/optional; NULL if parent type unknown; only TRUE rows may be summed
  in_requested_range  BOOLEAN    NOT NULL,
  entries_balance     BOOLEAN    NOT NULL,
  CONSTRAINT uq_voucher UNIQUE (extraction_id, guid)
);

-- Stores only ALLLEDGERENTRIES.LIST; inventory allocations and partial-entries repeat these amounts, so storing those too would double/triple-count.
CREATE TABLE IF NOT EXISTS voucher_ledger_entries (
  id               SERIAL     PRIMARY KEY,
  voucher_id       INTEGER    NOT NULL
                     REFERENCES vouchers(id) ON DELETE CASCADE,
  entry_order      INTEGER    NOT NULL,
  ledger_name      TEXT       NOT NULL,
  raw_ledger_name  TEXT       NOT NULL,
  raw_amount       TEXT,
  amount           NUMERIC(20, 2),
  is_deemed_positive BOOLEAN,
  CONSTRAINT uq_voucher_entry UNIQUE (voucher_id, entry_order),
  CONSTRAINT chk_entry_amount_null_consistency
    CHECK ((raw_amount IS NULL) = (amount IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_vouchers_extraction_date
  ON vouchers(extraction_id, voucher_date);

CREATE INDEX IF NOT EXISTS idx_entries_voucher
  ON voucher_ledger_entries(voucher_id, entry_order);
