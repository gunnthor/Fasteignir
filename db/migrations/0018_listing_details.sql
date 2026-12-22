-- 0018: the advertisement itself — photos, description and the facts on the
-- advertisement page (D31).
--
-- On 2026-12-21 the owner decided that the site, which only invited family
-- members can sign in to, shows the advertisements in full: the photos, the
-- description and the facts the advertisement page states (fastanúmer,
-- construction year, fasteignamat, brunabótamat, features such as Bílskúr or
-- Lyfta). Photos are hotlinked from the source and never downloaded, copied
-- or proxied; the description is kept as plain text. Everything here stays
-- behind sign-in, like the rest of the advertisement data (D18, D28).

-- The source's cover photo (from the search results), hotlinked.
ALTER TABLE core.listings ADD COLUMN image_url text CHECK (image_url ~ '^https://');

-- One row per advertisement whose page has been read (listing_details job).
CREATE TABLE core.listing_details (
  listing_id bigint PRIMARY KEY REFERENCES core.listings ON DELETE CASCADE,
  fetched_at timestamptz NOT NULL,
  -- ok: page read; failed: the last attempt failed (retried later).
  fetch_status text NOT NULL CHECK (fetch_status IN ('ok', 'failed')),
  http_status integer,
  failures integer NOT NULL DEFAULT 0,
  error text,
  -- Price in the search when the page was read: a later price change
  -- re-reads the page.
  price_at_fetch bigint,
  content_hash text,
  description text CHECK (char_length(description) <= 30000),
  -- Large photos in the advertisement's order (hotlinked URLs).
  images text[] NOT NULL DEFAULT '{}',
  -- A small version of each photo, same order.
  thumbnails text[] NOT NULL DEFAULT '{}',
  -- As the advertisement lists them: "Bílskúr", "Lyfta", "Sérinngangur" …
  features text[] NOT NULL DEFAULT '{}',
  source_fastnum text CHECK (source_fastnum ~ '^[0-9]{7}$'),
  built_year integer,
  bathrooms numeric(4, 1),
  fasteignamat bigint,
  brunabotamat bigint,
  encumbrances bigint,
  -- The advertiser's "Skráð" date. It moves when an advertisement is
  -- renewed, so it is shown but never used as the start of time on market.
  listed_on date,
  agency text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listing_details_fetched_idx ON core.listing_details (fetch_status, fetched_at);
CREATE INDEX listing_details_features_idx ON core.listing_details USING gin (features);

UPDATE ops.data_sources
SET terms_note = 'Ekkert leyfi til endurnota. Eigandi tók áhættuákvörðun 2026-10-18 (staðreyndareitir) og 2026-12-21 (D31: myndir tengdar beint, lýsingar og upplýsingar af auglýsingasíðu) fyrir lokaðan vef fjölskyldunnar; allt er aðeins sýnt innskráðum.'
WHERE source_code = 'listings_visir';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') THEN
    GRANT SELECT ON core.listing_details TO fasteign_web;
  END IF;
END $$;
