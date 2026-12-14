
CREATE TABLE IF NOT EXISTS voucher_inventory_entries (
  id                   SERIAL     PRIMARY KEY,
  voucher_id           INTEGER    NOT NULL
                         REFERENCES vouchers(id) ON DELETE CASCADE,
  entry_order          INTEGER    NOT NULL,
  stock_item_name      TEXT       NOT NULL,
  raw_stock_item_name  TEXT       NOT NULL,
  rate                 TEXT,
  raw_amount           TEXT,
  amount               NUMERIC(20, 2),
  actual_qty           TEXT,
  billed_qty           TEXT,
  is_deemed_positive   BOOLEAN,
  CONSTRAINT uq_voucher_inventory_entry UNIQUE (voucher_id, entry_order),
  CONSTRAINT chk_inventory_entry_amount_null_consistency
    CHECK ((raw_amount IS NULL) = (amount IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_inventory_entries_voucher
  ON voucher_inventory_entries(voucher_id, entry_order);
