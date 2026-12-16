import { PROV_TENANT } from "./prov.js";
import { commercialType, type Listing } from "@estateswarm/contracts";
import type { PoolClient } from "pg";

// Tenant-scoped, read-only listing queries. Call these with a client from withTenant().
// Every query also filters by tenant_id itself, so isolation does not depend on RLS alone.

export interface ListingSearchFilters {
  lon: number;
  lat: number;
  radiusMeters: number;
  purpose: "SALE" | "RENT";
  minPriceFils?: number | undefined;
  maxPriceFils?: number | undefined;
  bedrooms?: number | undefined;
  limit: number;
  propertyType?: string | undefined;
  areaScope?: "community" | "district" | "all";
}

const COLUMNS = `
  l.id, l.title, c.name AS community_name, l.price_fils, l.purpose, l.status, l.bedrooms,
  l.property_type, l.area_sqft, ST_X(l.location::geometry) AS lon, ST_Y(l.location::geometry) AS lat,
  l.verified_at, l.source_ref`;

const FROM = `
  FROM listings l
  JOIN communities c ON c.id = l.community_id AND c.tenant_id = l.tenant_id`;

// Hard filters only: AVAILABLE, purpose, radius, budget, bedrooms. Ranking comes later (M2).
export async function searchListings(db: PoolClient, tenantId: string, f: ListingSearchFilters): Promise<Listing[]> {
  const { rows } = await db.query(
    `WITH target AS (SELECT ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography AS point)
     SELECT ${COLUMNS}, ST_Distance(l.location, target.point) AS distance_meters
     ${FROM}, target
     WHERE l.tenant_id = $1
       AND l.status = 'AVAILABLE'
       AND l.purpose = $4
       AND ST_DWithin(l.location, target.point, $5)
       AND ($6::bigint IS NULL OR l.price_fils >= $6)
       AND ($7::bigint IS NULL OR l.price_fils <= $7)
       AND ($8::int IS NULL OR l.bedrooms = $8)
     ORDER BY distance_meters, l.id
     LIMIT $9`,
    [tenantId, f.lon, f.lat, f.purpose, f.radiusMeters, f.minPriceFils ?? null, f.maxPriceFils ?? null, f.bedrooms ?? null, f.limit],
  );
  return rows.map(toListing);
}

// The community has its own centre. Enforce the radius here as well so an outage
// in the nearby branch cannot widen the buyer’s search.
export async function searchListingsInCommunity(
  db: PoolClient,
  tenantId: string,
  f: Omit<ListingSearchFilters, "lon" | "lat"> & { communityName: string },
): Promise<Listing[]> {
  if (tenantId === PROV_TENANT) {
    const aliases: Record<string, string> = {
      "dubai hills":"Dubai Hills Estate", jvc:"Jumeirah Village Circle", jvt:"Jumeirah Village Triangle",
      jlt:"Jumeirah Lake Towers", "jumeirah lakes towers":"Jumeirah Lake Towers", downtown:"Downtown Dubai",
      marina:"Dubai Marina", "dubai creek harbour":"Dubai Creek Harbour (The Lagoons)",
      "dubai creek harbor":"Dubai Creek Harbour (The Lagoons)", "dubai south":"Dubai South (Dubai World Central)",
      "mbr city":"Mohammed Bin Rashid City", dubailand:"Dubai Land", impz:"Dubai Production City (IMPZ)",
    };
    const area = f.communityName.trim().replace(/,\s*Dubai$/i, "").toLowerCase();
    const name = Object.hasOwn(aliases,area) ? aliases[area] : area;
    const type = f.propertyType?.toUpperCase();
    const commercial = commercialType(type);
    const { rows } = await db.query(`SELECT ${COLUMNS} ${FROM}
      WHERE l.tenant_id=$1 AND l.status='AVAILABLE' AND l.source_ref LIKE 'prov:%'
        AND l.purpose=$2 AND l.commercial=$3
        AND (($4 <> 'district' AND lower(c.name)=lower($5)) OR
             ($4 <> 'community' AND (lower(l.subcommunity)=lower($5) OR lower(l.city)=lower($5))))
        AND ($6::bigint IS NULL OR l.price_fils >= $6)
        AND ($7::bigint IS NULL OR l.price_fils <= $7)
        AND ($8::int IS NULL OR l.bedrooms=$8)
        AND ($9::text IS NULL OR l.property_type=$9 OR ($9='VILLA' AND l.property_type='RESIDENTIAL VILLA'))
      ORDER BY l.price_fils, l.source_ref LIMIT $10`,
      [tenantId,f.purpose,commercial,f.areaScope ?? "all",name,f.minPriceFils ?? null,f.maxPriceFils ?? null,
       f.bedrooms ?? null,type === "COMMERCIAL" ? null : type ?? null,f.limit]);
    return rows.map(toListing);
  }
  const { rows } = await db.query(
    `SELECT ${COLUMNS} ${FROM}
     WHERE l.tenant_id = $1
       AND l.status = 'AVAILABLE'
       AND l.purpose = $2
       AND lower(c.name) = lower($3)
       AND ST_DWithin(l.location, c.centroid, $8)
       AND ($4::bigint IS NULL OR l.price_fils >= $4)
       AND ($5::bigint IS NULL OR l.price_fils <= $5)
       AND ($6::int IS NULL OR l.bedrooms = $6)
     ORDER BY l.id
     LIMIT $7`,
    [tenantId, f.purpose, f.communityName, f.minPriceFils ?? null, f.maxPriceFils ?? null, f.bedrooms ?? null, f.limit, f.radiusMeters],
  );
  return rows.map(toListing);
}

// The tenant's own idea of where a community is. Better than a paid geocoder for names we already know.
export async function findCommunity(db: PoolClient, tenantId: string, name: string) {
  const { rows } = await db.query<{ id: string; name: string; lon: number; lat: number }>(
    `SELECT id, name, ST_X(centroid::geometry) AS lon, ST_Y(centroid::geometry) AS lat
     FROM communities WHERE tenant_id = $1 AND lower(name) = lower($2) AND NOT ST_IsEmpty(centroid::geometry) LIMIT 1`,
    [tenantId, name.trim()],
  );
  return rows[0] ?? null;
}

// Returns null both when the listing does not exist and when it belongs to another tenant,
// so a caller cannot tell the difference by guessing IDs.
export async function getListing(db: PoolClient, tenantId: string, id: string): Promise<Listing | null> {
  const { rows } = await db.query(`SELECT ${COLUMNS} ${FROM} WHERE l.tenant_id = $1 AND l.id = $2`, [tenantId, id]);
  return rows[0] ? toListing(rows[0]) : null;
}

// The ranked shortlist a run saved, with full listing details. Listings are read fresh,
// so a listing sold since the run shows its current status.
export async function listRecommendedListings(db: PoolClient, tenantId: string, runId: string) {
  const { rows } = await db.query(
    `SELECT ${COLUMNS}, r.rank, r.score, r.coverage, r.evidence ${FROM}
     JOIN recommendations r ON r.listing_id = l.id AND r.tenant_id = l.tenant_id
     WHERE r.tenant_id = $1 AND r.run_id = $2 ORDER BY r.rank`,
    [tenantId, runId],
  );
  return rows.map((row) => ({
    rank: row.rank as number,
    score: Number(row.score),
    coverage: Number(row.coverage),
    components: row.evidence.components as Record<string, number>,
    evidence: row.evidence.evidence as { source: string; sourceId: string; observedAt: string }[],
    // Straight-line distance at ranking time (not road distance).
    listing: { ...toListing(row), distanceMeters: row.evidence.distanceMeters as number | undefined },
  }));
}

// Database row (snake_case, bigint as string, Date) -> API shape (camelCase, numbers, ISO strings).
function toListing(row: Record<string, unknown>): Listing {
  return {
    id: row.id as string,
    title: row.title as string,
    communityName: row.community_name as string,
    priceFils: Number(row.price_fils), // pg returns bigint as a string; prices fit safely in a JS number
    purpose: row.purpose as Listing["purpose"],
    status: row.status as Listing["status"],
    bedrooms: row.bedrooms as number | null,
    propertyType: row.property_type as string,
    areaSqft: row.area_sqft as number | null,
    lon: row.lon as number | null,
    lat: row.lat as number | null,
    verifiedAt: row.verified_at ? (row.verified_at as Date).toISOString() : null,
    sourceRef: row.source_ref as string | null,
    ...(row.distance_meters !== undefined && { distanceMeters: Math.round(row.distance_meters as number) }),
  };
}
