import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
  UnprocessableEntityException,
  UseGuards,
} from "@nestjs/common";
import type { Config } from "@estateswarm/config";
import { ListingSearchQuerySchema } from "@estateswarm/contracts";
import { PROV_TENANT, searchListingsInCommunity, getListing, searchListings, withTenant, type Pool } from "@estateswarm/db";
import type { MapsProvider } from "@estateswarm/tools";
import { z } from "zod";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { CONFIG, DB, MAPS } from "./tokens.js";

@Controller("v1/listings")
@UseGuards(AuthGuard)
export class ListingsController {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MAPS) private readonly maps: MapsProvider,
  ) {}

  // GET /v1/listings?location=Dubai Hills&minBudgetFils=100000000&maxBudgetFils=200000000
  // Inventory search: resolve the place name to coordinates, then search with PostGIS.
  @Get()
  async search(@CurrentAuth() auth: AuthContext, @Query() rawQuery: unknown) {
    const parsed = ListingSearchQuerySchema.safeParse(rawQuery);
    if (!parsed.success) throw new BadRequestException(z.flattenError(parsed.error).fieldErrors);
    const query = parsed.data;

    if (auth.tenantId === PROV_TENANT) {
      if (query.radiusMeters) throw new UnprocessableEntityException("PROV supports named areas only");
      const listings = await withTenant(this.db, auth.tenantId, (db) => searchListingsInCommunity(db, auth.tenantId, {
        communityName: query.location, radiusMeters: 0, purpose: query.purpose, minPriceFils: query.minBudgetFils,
        maxPriceFils: query.maxBudgetFils, bedrooms: query.bedrooms, limit: query.limit,
      }));
      return { location: {name: query.location}, communityOnly: true, listings };
    }
    const location = await this.maps.resolve(query.location);
    if (!location) throw new UnprocessableEntityException(`Unknown location "${query.location}"`);

    // If the buyer gave no radius we use the default, and say so in the response.
    const radiusAssumed = query.radiusMeters === undefined;
    const radiusMeters = query.radiusMeters ?? this.config.DEFAULT_RADIUS_METERS;

    const listings = await withTenant(this.db, auth.tenantId, (client) =>
      searchListings(client, auth.tenantId, {
        lon: location.lon,
        lat: location.lat,
        radiusMeters,
        purpose: query.purpose,
        minPriceFils: query.minBudgetFils,
        maxPriceFils: query.maxBudgetFils,
        bedrooms: query.bedrooms,
        limit: query.limit,
      }),
    );
    return { location, radiusMeters, radiusAssumed, listings };
  }

  // GET /v1/listings/:id. Another tenant's listing gives the same 404 as a missing one.
  @Get(":id")
  async get(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    const listing = await withTenant(this.db, auth.tenantId, (client) => getListing(client, auth.tenantId, id));
    if (!listing) throw new NotFoundException();
    return listing;
  }
}
