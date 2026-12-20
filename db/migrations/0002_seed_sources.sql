-- 0002 Registered data sources (docs/DATA_SOURCES.md). Operators can later
-- change enabled/intervals in the admin dashboard; reruns never overwrite.

INSERT INTO ops.data_sources (source_code, name, homepage, access_method, classification, enabled, min_request_interval_ms, attribution, terms_note, config)
VALUES
  ('hms_kaupskra', 'HMS – Kaupskrá fasteigna',
   'https://hms.is/gogn-og-maelabord/grunngogntilnidurhals/kaupskra-fasteigna',
   'Heildarskrá (CSV, Windows-1252, ;) sótt daglega; skilyrt beiðni með ETag/Last-Modified',
   'verified_working', true, 2000,
   'Byggir á upplýsingum frá HMS — Kaupskrá fasteigna.',
   'Frjáls endurnot með tilvísun samkvæmt HMS. Fjárhæðir túlkaðar sem þúsundir króna (sjá DATA_SOURCES.md).',
   '{"url": "https://frs3o1zldvgn.objectstorage.eu-frankfurt-1.oci.customer-oci.com/n/frs3o1zldvgn/b/public_data_for_download/o/kaupskra.csv"}'),
  ('hms_stadfangaskra', 'HMS – Staðfangaskrá',
   'https://hms.is/gogn-og-maelabord/grunngogntilnidurhals/stadfangaskra',
   'Heildarskrá (CSV, UTF-8, ,) sótt vikulega; skilyrt beiðni',
   'verified_working', true, 2000,
   'Staðföng: HMS — Staðfangaskrá.',
   'Opið niðurhal; skilmálar fyrir þetta gagnasafn sérstaklega ekki staðfestir (sjá DATA_SOURCES.md).',
   '{"url": "https://hmsstgsftpprodweu001.blob.core.windows.net/fasteignaskra/Stadfangaskra.csv"}')
ON CONFLICT (source_code) DO NOTHING;

INSERT INTO ops.system_settings (key, value, description) VALUES
  ('matching.auto_accept_threshold', '0.8', 'Lágmarksöryggi til að tengja færslu sjálfvirkt við eign; annað fer í yfirferð.'),
  ('listings.removal_grace_hours', '48', 'Biðtími áður en auglýsing sem hvarf er merkt „tekin úr sölu“.'),
  ('listings.removal_grace_runs', '3', 'Lágmarksfjöldi heppnaðra keyrslna án auglýsingar áður en hún er merkt tekin úr sölu.')
ON CONFLICT (key) DO NOTHING;
