CREATE INDEX idx_voucher_extractions_company_status
  ON voucher_extractions(company_id, status);

WITH latest_vouchers AS (
  SELECT DISTINCT ON (ce.id, v.guid)
         ce.id AS chart_extraction_id,
         ce.balance_to_date,
         v.id AS voucher_id
    FROM chart_extractions ce
    JOIN voucher_extractions vx
      ON vx.company_id = ce.company_id
     AND vx.status = 'OK'
    JOIN vouchers v ON v.extraction_id = vx.id
   WHERE ce.status = 'OK'
     AND ce.balance_from_date IS NOT NULL
     AND ce.balance_to_date IS NOT NULL
     AND v.voucher_date BETWEEN ce.balance_from_date AND ce.balance_to_date
   ORDER BY ce.id, v.guid, vx.fetched_at DESC, vx.id DESC
),
latest_entries AS (
  SELECT lv.chart_extraction_id,
         lv.balance_to_date,
         e.id AS voucher_ledger_entry_id,
         BTRIM(e.ledger_name) AS ledger_name
    FROM latest_vouchers lv
    JOIN voucher_ledger_entries e ON e.voucher_id = lv.voucher_id
),
candidate_counts AS (
  SELECT le.chart_extraction_id,
         le.balance_to_date,
         le.voucher_ledger_entry_id,
         le.ledger_name,
         COUNT(cl.id) AS candidate_count,
         MIN(cl.id) AS chart_ledger_id,
         STRING_AGG(cl.guid, ', ' ORDER BY cl.guid) AS candidate_guids
    FROM latest_entries le
    LEFT JOIN chart_ledgers cl
      ON cl.extraction_id = le.chart_extraction_id
     AND cl.name = le.ledger_name
   GROUP BY le.chart_extraction_id, le.balance_to_date,
            le.voucher_ledger_entry_id, le.ledger_name
),
outcomes AS (
  SELECT voucher_ledger_entry_id,
         chart_extraction_id,
         CASE WHEN candidate_count = 1 THEN chart_ledger_id ELSE NULL END AS chart_ledger_id,
         CASE
           WHEN candidate_count = 1 THEN 'MATCHED'
           WHEN candidate_count = 0 THEN 'UNMATCHED'
           ELSE 'AMBIGUOUS'
         END AS match_status,
         CASE
           WHEN candidate_count = 1 THEN
             'matched against chart extraction ' || chart_extraction_id ||
             ' (ledger names as of ' || balance_to_date || '). ' ||
             'A single chart snapshot does not prove ledger names remained unchanged throughout the ' ||
             'financial year this voucher belongs to. This match reflects only the chosen extraction.'
           WHEN candidate_count = 0 THEN
             'no ledger named "' || ledger_name || '" in chart extraction ' || chart_extraction_id
           ELSE
             candidate_count || ' ledgers named "' || ledger_name ||
             '" in chart extraction ' || chart_extraction_id || ' (' || candidate_guids ||
             ') - never guessed, since a voucher ledger entry carries no parent/group context to disambiguate with'
         END AS match_note
    FROM candidate_counts
)
INSERT INTO voucher_entry_chart_matches
  (voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id, match_status, match_note)
SELECT voucher_ledger_entry_id, chart_extraction_id, chart_ledger_id, match_status, match_note
  FROM outcomes
ON CONFLICT (voucher_ledger_entry_id, chart_extraction_id) DO NOTHING;
