-- 001: tenants and property inventory.
-- Later milestones add users, conversations, runs, etc. in new files. Never edit an applied migration.

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE tenants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE communities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  name       text NOT NULL,
  centroid   geography(Point, 4326) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id) -- target for the composite foreign key below
);

CREATE TABLE listings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  community_id  uuid NOT NULL,
  title         text NOT NULL,
  price_fils    bigint NOT NULL CHECK (price_fils > 0),        -- AED x 100
  purpose       text NOT NULL CHECK (purpose IN ('SALE', 'RENT')),
  status        text NOT NULL CHECK (status IN ('AVAILABLE', 'RESERVED', 'SOLD', 'WITHDRAWN')),
  bedrooms      integer CHECK (bedrooms >= 0),                -- 0 = studio
  property_type text NOT NULL,
  area_sqft     integer CHECK (area_sqft > 0),
  location      geography(Point, 4326) NOT NULL,              -- longitude, latitude
  verified_at   timestamptz,
  source_ref    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- A listing can only point at a community of the SAME tenant.
  FOREIGN KEY (tenant_id, community_id) REFERENCES communities (tenant_id, id)
);

CREATE INDEX listings_location_gix ON listings USING GIST (location);
CREATE INDEX listings_search_idx ON listings (tenant_id, status, purpose, price_fils);
