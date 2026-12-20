-- 0004 Monthly index series (Hagstofa Íslands, Seðlabanki) for time
-- adjustment of prices and costs. One row per series and month; revisions
-- overwrite the value and are logged in core.index_revisions.

INSERT INTO ops.data_sources (source_code, name, homepage, access_method, classification, enabled, min_request_interval_ms, attribution, terms_note, config)
VALUES
  ('hagstofa_indices', 'Hagstofa Íslands: vísitölur (neysluverð, byggingarkostnaður, íbúðaverð)', 'https://px.hagstofa.is/',
   'PX-Web API (POST, JSON), opin', 'verified_working', true, 1000,
   'Hagstofa Íslands (CC BY 4.0)', 'Opin gögn, CC BY 4.0; geta skal Hagstofu Íslands. Hámark 300 köll á 10 s.',
   '{"base": "https://px.hagstofa.is/pxen/api/v1/en/Efnahagur/visitolur"}')
ON CONFLICT (source_code) DO NOTHING;

CREATE TABLE core.index_series (
  series_code text PRIMARY KEY CHECK (series_code ~ '^[a-z0-9_]+$'),
  name text NOT NULL,
  source_code text NOT NULL REFERENCES ops.data_sources,
  base text,
  unit text NOT NULL DEFAULT 'index',
  description text
);

INSERT INTO core.index_series (series_code, name, source_code, base, description) VALUES
  ('cpi', 'Vísitala neysluverðs', 'hagstofa_indices', 'maí 1988 = 100', 'VIS01000: CPI, index'),
  ('construction_cost', 'Vísitala byggingarkostnaðar', 'hagstofa_indices', 'grunnur 1987 = 100', 'VIS13001: B1987'),
  ('house_price_total', 'Vísitala íbúðaverðs, landið allt', 'hagstofa_indices', 'mars 2000 = 100', 'VIS01106: RI_total'),
  ('house_price_capital', 'Vísitala íbúðaverðs, höfuðborgarsvæðið', 'hagstofa_indices', 'mars 2000 = 100', 'VIS01106: RI_cap_mult')
ON CONFLICT (series_code) DO NOTHING;

CREATE TABLE core.index_values (
  series_code text NOT NULL REFERENCES core.index_series,
  period date NOT NULL CHECK (extract(day FROM period) = 1),
  value numeric(14, 4) NOT NULL CHECK (value > 0),
  batch_id bigint REFERENCES ops.import_batches,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_code, period)
);

CREATE TABLE core.index_revisions (
  series_code text NOT NULL,
  period date NOT NULL,
  old_value numeric(14, 4) NOT NULL,
  new_value numeric(14, 4) NOT NULL,
  batch_id bigint REFERENCES ops.import_batches,
  revised_at timestamptz NOT NULL DEFAULT now()
);
