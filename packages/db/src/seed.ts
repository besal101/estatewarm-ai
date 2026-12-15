import type { Pool } from "pg";
import { withTransaction } from "./pool.js";

// FICTIONAL demo data only. No real people, listings or prices.
// Fixed IDs make the seed safe to run many times (ON CONFLICT DO NOTHING).

export const TENANT_A = "a0000000-0000-4000-8000-000000000001";
export const TENANT_B = "b0000000-0000-4000-8000-000000000001";
const DUBAI_HILLS_A = "a0000000-0000-4000-8000-000000000101";
const DUBAI_HILLS_B = "b0000000-0000-4000-8000-000000000101";
const DOWNTOWN_A = "a0000000-0000-4000-8000-000000000102";
// Burj Khalifa area. 0.009° latitude ≈ 1 km.
const DOWNTOWN = { lon: 55.2744, lat: 25.1972 };

// Approximate centre of Dubai Hills. Offsets below: 0.009° latitude ≈ 1 km.
export const DUBAI_HILLS = { lon: 55.2433, lat: 25.1003 };

const tenants = [
  { id: TENANT_A, name: "Demo Brokerage A (fictional)" },
  { id: TENANT_B, name: "Demo Brokerage B (fictional)" },
];

const communities = [
  { id: DUBAI_HILLS_A, tenantId: TENANT_A, name: "Dubai Hills", ...DUBAI_HILLS },
  { id: DUBAI_HILLS_B, tenantId: TENANT_B, name: "Dubai Hills", ...DUBAI_HILLS },
  { id: DOWNTOWN_A, tenantId: TENANT_A, name: "Downtown Dubai", ...DOWNTOWN },
];

// Fictional people. Emails use the reserved .test domain, so they can never reach anyone.
export const BROKER_A = "a0000000-0000-4000-8000-000000000201";
export const CUSTOMER_A = "a0000000-0000-4000-8000-000000000202";
export const BROKER_B = "b0000000-0000-4000-8000-000000000201";
export const MANAGER_A = "a0000000-0000-4000-8000-000000000203"; // second pair of eyes for offer approvals

const users = [
  { id: BROKER_A, tenantId: TENANT_A, role: "BROKER", email: "broker-a@example.test", name: "Demo Broker A" },
  { id: CUSTOMER_A, tenantId: TENANT_A, role: "CUSTOMER", email: "customer-a@example.test", name: "Demo Customer A" },
  { id: BROKER_B, tenantId: TENANT_B, role: "BROKER", email: "broker-b@example.test", name: "Demo Broker B" },
  { id: MANAGER_A, tenantId: TENANT_A, role: "MANAGER", email: "manager-a@example.test", name: "Demo Manager A" },
];

export const CUSTOMER_RECORD_A = "a0000000-0000-4000-8000-000000000401";
export const CUSTOMER_RECORD_B = "b0000000-0000-4000-8000-000000000401";
const customers = [
  { id: CUSTOMER_RECORD_A, tenantId: TENANT_A, userId: CUSTOMER_A, name: "Demo Customer A" },
  { id: CUSTOMER_RECORD_B, tenantId: TENANT_B, userId: null, name: "Demo Customer B" },
];

const AED = 100; // fils per dirham

// Each listing covers one test case for "Dubai Hills, AED 1-2M, 5 km".
const listings = [
  { n: 1, tenantId: TENANT_A, title: "1BR apartment, park view", aed: 1_250_000, purpose: "SALE", status: "AVAILABLE", beds: 1, type: "APARTMENT", sqft: 780, lon: 55.2433, lat: 25.1048 }, // 0.5 km: match
  { n: 2, tenantId: TENANT_A, title: "2BR apartment, near mall", aed: 1_900_000, purpose: "SALE", status: "AVAILABLE", beds: 2, type: "APARTMENT", sqft: 1150, lon: 55.2433, lat: 25.1138 }, // 1.5 km: match
  { n: 3, tenantId: TENANT_A, title: "3BR townhouse", aed: 2_600_000, purpose: "SALE", status: "AVAILABLE", beds: 3, type: "TOWNHOUSE", sqft: 2100, lon: 55.2433, lat: 25.0732 }, // over budget
  { n: 4, tenantId: TENANT_A, title: "2BR apartment (sold)", aed: 1_600_000, purpose: "SALE", status: "SOLD", beds: 2, type: "APARTMENT", sqft: 1080, lon: 55.2334, lat: 25.1003 }, // not available
  { n: 5, tenantId: TENANT_A, title: "1BR apartment for rent", aed: 95_000, purpose: "RENT", status: "AVAILABLE", beds: 1, type: "APARTMENT", sqft: 750, lon: 55.2433, lat: 25.0913 }, // rent, not sale
  { n: 6, tenantId: TENANT_A, title: "Studio, edge of radius", aed: 1_050_000, purpose: "SALE", status: "AVAILABLE", beds: 0, type: "APARTMENT", sqft: 520, lon: 55.2433, lat: 25.1436 }, // 4.8 km: match
  { n: 7, tenantId: TENANT_A, title: "1BR apartment, just outside radius", aed: 1_300_000, purpose: "SALE", status: "AVAILABLE", beds: 1, type: "APARTMENT", sqft: 800, lon: 55.2433, lat: 25.1472 }, // 5.2 km: no match
  { n: 8, tenantId: TENANT_A, title: "2BR apartment at max budget", aed: 2_000_000, purpose: "SALE", status: "AVAILABLE", beds: 2, type: "APARTMENT", sqft: 1200, lon: 55.2631, lat: 25.1003 }, // exactly 2M: match
  { n: 9, tenantId: TENANT_B, title: "Tenant B 2BR apartment", aed: 1_500_000, purpose: "SALE", status: "AVAILABLE", beds: 2, type: "APARTMENT", sqft: 1100, lon: 55.2433, lat: 25.1048 }, // other tenant
  // Downtown Dubai / Burj Khalifa (tenant A). Fictional units, prices spread from AED 1.1M to 25M.
  ...[
    ["Studio, boulevard view", 1_100_000, "SALE", 0, "APARTMENT", 480, 0.000, 0.004],
    ["1BR apartment, fountain view", 2_100_000, "SALE", 1, "APARTMENT", 820, 0.002, 0.010],
    ["2BR apartment, Burj Khalifa view", 4_500_000, "SALE", 2, "APARTMENT", 1350, 0.001, 0.003],
    ["2BR apartment, high floor", 6_800_000, "SALE", 2, "APARTMENT", 1500, -0.003, 0.006],
    ["3BR apartment, full Burj view", 9_800_000, "SALE", 3, "APARTMENT", 2100, 0.002, 0.002],
    ["3BR apartment, corner unit", 10_000_000, "SALE", 3, "APARTMENT", 2250, 0.004, 0.005],
    ["4BR sky residence", 14_500_000, "SALE", 4, "APARTMENT", 3300, 0.000, 0.001],
    ["Penthouse, panoramic terrace", 25_000_000, "SALE", 5, "PENTHOUSE", 5200, -0.002, 0.003],
    ["1BR apartment for rent", 130_000, "RENT", 1, "APARTMENT", 800, 0.003, 0.007],
    ["2BR apartment for rent", 210_000, "RENT", 2, "APARTMENT", 1300, -0.001, 0.004],
  ].map(([title, aed, purpose, beds, type, sqft, dLon, dLat], i) => ({
    n: 10 + i,
    tenantId: TENANT_A,
    community: DOWNTOWN_A,
    title: title as string,
    aed: aed as number,
    purpose: purpose as string,
    status: "AVAILABLE",
    beds: beds as number,
    type: type as string,
    sqft: sqft as number,
    lon: DOWNTOWN.lon + (dLon as number),
    lat: DOWNTOWN.lat + (dLat as number),
  })),
];

export async function seed(pool: Pool): Promise<void> {
  await withTransaction(pool, async (client) => {
    for (const t of tenants) {
      await client.query("INSERT INTO tenants (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [t.id, t.name]);
    }
    for (const c of communities) {
      await client.query(
        `INSERT INTO communities (id, tenant_id, name, centroid)
         VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography)
         ON CONFLICT (id) DO NOTHING`,
        [c.id, c.tenantId, c.name, c.lon, c.lat],
      );
    }
    for (const u of users) {
      await client.query("INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING", [
        u.id,
        u.email,
        u.name,
      ]);
      await client.query(
        "INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id) DO NOTHING",
        [u.tenantId, u.id, u.role],
      );
    }
    for (const c of customers) {
      await client.query(
        "INSERT INTO customers (id, tenant_id, user_id, display_name) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING",
        [c.id, c.tenantId, c.userId, c.name],
      );
    }
    for (const l of listings) {
      const prefix = l.tenantId === TENANT_A ? "a" : "b";
      const id = `${prefix}0000000-0000-4000-8000-${String(1000 + l.n).padStart(12, "0")}`;
      const communityId = ("community" in l ? l.community : undefined) ?? (l.tenantId === TENANT_A ? DUBAI_HILLS_A : DUBAI_HILLS_B);
      await client.query(
        `INSERT INTO listings (id, tenant_id, community_id, title, price_fils, purpose, status,
                               bedrooms, property_type, area_sqft, location, verified_at, source_ref)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 ST_SetSRID(ST_MakePoint($11, $12), 4326)::geography, now(), 'seed:fictional')
         ON CONFLICT (id) DO NOTHING`,
        [id, l.tenantId, communityId, l.title, l.aed * AED, l.purpose, l.status, l.beds, l.type, l.sqft, l.lon, l.lat],
      );
    }
  });
}
