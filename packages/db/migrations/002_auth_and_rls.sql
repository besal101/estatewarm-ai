-- 002: users, tenant memberships, and Row-Level Security (RLS).
--
-- How tenant isolation works:
--   1. The app runs tenant queries inside withTenant() (packages/db/src/pool.ts), which does
--        SET LOCAL ROLE estateswarm_app;  SELECT set_config('app.tenant_id', <tenant>, true);
--   2. The policies below then hide every row whose tenant_id differs from app.tenant_id.
--   3. Repositories ALSO filter by tenant_id. RLS is the safety net if one forgets.
-- Migrations and seed run as the table owner, which RLS does not apply to.

CREATE TABLE users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        text NOT NULL UNIQUE,
  display_name text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role       text NOT NULL CHECK (role IN ('CUSTOMER', 'BROKER', 'MANAGER', 'ADMIN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

-- Roles are shared by every database on the server, so only create it if missing.
-- NOLOGIN: nobody connects as this role; the app switches to it per transaction.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'estateswarm_app') THEN
    CREATE ROLE estateswarm_app NOLOGIN;
  END IF;
END $$;
GRANT estateswarm_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO estateswarm_app;
GRANT SELECT ON tenants, communities, listings, memberships TO estateswarm_app; -- read-only for now

-- NULLIF: when no tenant is set, the setting is '' and the policy matches nothing.
ALTER TABLE communities ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON communities
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE listings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON listings
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON memberships
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
