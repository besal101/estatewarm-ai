import type { Pool } from "pg";
import { withTransaction } from "./pool.js";

export const PROV_TENANT = "c0000000-0000-4000-8000-000000000001";
export const PROV_USER = "c0000000-0000-4000-8000-000000000202";

// This is the only input format accepted by the importer. Ignore all other CRM fields.
const clean = (value: unknown) => typeof value === "string" && value.length <= 130 &&
  !/[@<>]|\+?971[ \d-]{8,}/.test(value) && !Array.from(value).some((c) => c.charCodeAt(0)<32) ? value.trim() : "";

export function provRow(raw: unknown) {
  if (!Array.isArray(raw) || raw.length !== 15) throw new Error("Invalid PROV record");
  const [ref, status, offer, kind, beds, place, city, price, currency, size, frequency, , , poa, building] = raw as unknown[];
  if (status !== "Approved" || poa !== false || (currency !== "" && currency !== "AED")) return;
  if (!["Residential Sale","Residential Rent","Commercial Rent","Commercial Sale"].includes(clean(offer))) return;
  const rental = clean(offer).endsWith("Rent");
  if (rental && frequency !== "Yearly") return;
  const amount = typeof price === "number" ? Math.round(price * 100) : 0;
  if (!Number.isSafeInteger(amount) || amount < 1 || !clean(place) || !clean(kind) || !/^[\w.-]+$/.test(clean(ref))) return;
  const area = typeof size === "number" && size >= 1 && size < 1e9 ? Math.round(size) : null;
  const bedrooms = beds === "Studio" ? 0 : /^\d{1,2}$/.test(clean(beds)) ? Number(beds) : null;
  return {
    ref: "prov:" + clean(ref), community: clean(place), city: clean(city), subcommunity: clean(building),
    commercial: clean(offer).startsWith("Commercial"), property: clean(kind).toUpperCase(), bedrooms,
    title: (clean(building) || clean(place)) + " · " + clean(kind),
    purpose: rental ? "RENT" : "SALE", amount, area, defaulted: currency === "",
  };
}

// Publish only reconciled, complete scans. Keep stable ids for conversation history.
export async function syncProv(pool: Pool, rows: unknown[], total: number, observed: Date) {
  if (!Array.isArray(rows) || total !== rows.length || !total || !Number.isFinite(observed.getTime()))
    throw new Error("Incomplete inventory scan");
  const records = rows.map(provRow).filter((row) => row !== undefined);
  if (!records.length || new Set(records.map((row) => row.ref)).size !== records.length)
    throw new Error("Empty or duplicate inventory");
  return withTransaction(pool, async (db) => {
    const tenant = PROV_TENANT;
    await db.query("SELECT pg_advisory_xact_lock(hashtext('estateswarm_prov'))");
    const newer = await db.query("SELECT 1 FROM listings WHERE tenant_id=$1 AND verified_at > $2 LIMIT 1", [tenant,observed]);
    if (newer.rowCount) throw new Error("An inventory newer than this scan is already active");
    await db.query("INSERT INTO tenants (id,name) VALUES ($1,'PROV local') ON CONFLICT (id) DO NOTHING", [tenant]);
    await db.query("INSERT INTO users (id,email,display_name) VALUES ($1,'local-prov@example.test','Property search') ON CONFLICT (id) DO NOTHING", [PROV_USER]);
    await db.query("INSERT INTO memberships (tenant_id,user_id,role) VALUES ($1,$2,'CUSTOMER') ON CONFLICT DO NOTHING", [tenant,PROV_USER]);
    await db.query("INSERT INTO customers (id,tenant_id,user_id,display_name) VALUES ('c0000000-0000-4000-8000-000000000401',$1,$2,'Property search') ON CONFLICT (id) DO NOTHING", [tenant,PROV_USER]);
    await db.query(`CREATE TEMP TABLE incoming ON COMMIT DROP AS
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(ref text, community text, city text,
        subcommunity text, commercial boolean, property text, bedrooms int, title text, purpose text, amount bigint, area int)`, [JSON.stringify(records)]);
    await db.query(`INSERT INTO communities(tenant_id,name,centroid)
      SELECT $1, name, ST_GeogFromText('SRID=4326;POINT EMPTY') FROM (SELECT DISTINCT community AS name FROM incoming) names
      ON CONFLICT (tenant_id,name) DO NOTHING`, [tenant]);
    await db.query(`INSERT INTO listings(tenant_id,community_id,title,price_fils,purpose,status,bedrooms,property_type,
      area_sqft,location,verified_at,source_ref,subcommunity,city,commercial)
      SELECT $1,c.id,i.title,i.amount,i.purpose,'AVAILABLE',i.bedrooms,i.property,i.area,
        ST_GeogFromText('SRID=4326;POINT EMPTY'),$2,i.ref,i.subcommunity,i.city,i.commercial
      FROM incoming i JOIN communities c ON c.tenant_id=$1 AND c.name=i.community
      ON CONFLICT (tenant_id,source_ref) WHERE source_ref LIKE 'prov:%' DO UPDATE SET
        community_id=excluded.community_id,title=excluded.title,price_fils=excluded.price_fils,
        purpose=excluded.purpose,status=excluded.status,bedrooms=excluded.bedrooms,property_type=excluded.property_type,
        area_sqft=excluded.area_sqft,verified_at=excluded.verified_at,subcommunity=excluded.subcommunity,
        city=excluded.city,commercial=excluded.commercial,updated_at=now()`, [tenant,observed]);
    const retired = await db.query(`UPDATE listings SET status='WITHDRAWN',updated_at=now()
      WHERE tenant_id=$1 AND source_ref LIKE 'prov:%' AND status='AVAILABLE'
        AND NOT EXISTS(SELECT 1 FROM incoming WHERE ref=listings.source_ref)`, [tenant]);
    return { indexed: records.length, defaultedAED: records.filter((row) => row.defaulted).length, withdrawn: retired.rowCount };
  });
}
