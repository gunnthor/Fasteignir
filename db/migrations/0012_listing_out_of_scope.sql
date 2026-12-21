-- 0012 Listings outside the postcode scope (D14, D19).
--
-- Listings stored before the scope existed, or whose postcode left it, are no
-- longer followed, so "active" would be a claim we cannot back. The listings
-- sync now moves such rows to status 'out_of_scope' (event 'out_of_scope');
-- nothing is deleted. A listing that comes back inside the scope is treated as
-- seen again. The scope itself is configuration (FASTEIGN_POSTCODES), so the
-- rows are moved by the job, not by this migration.

ALTER TABLE core.listings DROP CONSTRAINT listings_status_check;
ALTER TABLE core.listings ADD CONSTRAINT listings_status_check
  CHECK (status IN ('active', 'reserved', 'unavailable', 'removed', 'sold_reported', 'sold_confirmed', 'out_of_scope'));

ALTER TABLE core.listing_status_history DROP CONSTRAINT listing_status_history_event_check;
ALTER TABLE core.listing_status_history ADD CONSTRAINT listing_status_history_event_check
  CHECK (event IN ('listed', 'price_increased', 'price_reduced', 'price_hidden', 'price_shown',
    'unavailable', 'seen_again', 'removed', 'relisted', 'reserved', 'sold_reported', 'sold_confirmed', 'details_changed',
    'out_of_scope'));
