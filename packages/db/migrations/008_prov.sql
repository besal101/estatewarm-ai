-- PROV has community-level geography only. POINT EMPTY keeps absent coordinates
-- distinct from a real point, including (0,0), and never matches a radius.
ALTER TABLE listings ADD COLUMN subcommunity text, ADD COLUMN city text, ADD COLUMN commercial boolean;
CREATE UNIQUE INDEX listings_prov_ref ON listings (tenant_id, source_ref) WHERE source_ref LIKE 'prov:%';
CREATE INDEX listings_by_community ON listings (tenant_id, community_id, purpose) WHERE status = 'AVAILABLE';
