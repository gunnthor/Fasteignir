-- 0007 Internal processing source for notification cursors (watermarks).
INSERT INTO ops.data_sources (source_code, name, access_method, classification, enabled, min_request_interval_ms, terms_note)
VALUES ('internal_notifications', 'Tilkynningar (innri vinnsla)', 'Les atburði úr gagnagrunninum', 'verified_working', true, 0,
        'Engin ytri gögn; vatnsmerki fyrir tilkynningar.')
ON CONFLICT (source_code) DO NOTHING;

INSERT INTO ops.system_settings (key, value, description) VALUES
  ('notifications.max_per_watch_per_run', '25', 'Hámark tilkynninga á hverja vöktun í hverri keyrslu; umfram er dregið saman.'),
  ('notifications.email_enabled', 'false', 'Senda tölvupóst í raun (krefst líka NOTIFY_EMAIL_LIVE=1 og póstþjónustu).')
ON CONFLICT (key) DO NOTHING;
