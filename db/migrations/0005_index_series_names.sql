-- 0005 RI_cap_mult is the capital area's multi-flat index, not the capital
-- area as a whole (table VIS01106 metadata, 2026-12-20). Rename it and add
-- the single-flat series. Values are loaded by the hagstofa_indices job.
UPDATE core.index_series
SET series_code = 'house_price_capital_multi', name = 'Vísitala íbúðaverðs, fjölbýli á höfuðborgarsvæðinu',
    description = 'VIS01106: RI_cap_mult'
WHERE series_code = 'house_price_capital' AND NOT EXISTS (SELECT 1 FROM core.index_values WHERE series_code = 'house_price_capital');

INSERT INTO core.index_series (series_code, name, source_code, base, description) VALUES
  ('house_price_capital_single', 'Vísitala íbúðaverðs, sérbýli á höfuðborgarsvæðinu', 'hagstofa_indices', 'mars 2000 = 100', 'VIS01106: RI_cap_single'),
  ('house_price_outside_capital', 'Vísitala íbúðaverðs, utan höfuðborgarsvæðis', 'hagstofa_indices', 'mars 2000 = 100', 'VIS01106: RI_outside_cap')
ON CONFLICT (series_code) DO NOTHING;
