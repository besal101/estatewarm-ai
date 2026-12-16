import type { Request } from "express";
import { localWorkspace } from "./auth/auth.guard.js";
import { Get, Header, Req, Body, Controller, Inject, NotFoundException, Post, UnauthorizedException } from "@nestjs/common";
import type { Config } from "@estateswarm/config";
import { PROV_USER, PROV_TENANT, withTenant, type Pool } from "@estateswarm/db";
import { z } from "zod";
import { findDevMembership } from "./auth/dev-login.js";
import { signToken } from "./auth/token.js";
import { CONFIG, DB } from "./tokens.js";

// POST /v1/dev/login { "email": "customer-a@example.test" } -> { token, role, ... }
// Lets the web app log in as a seeded fictional user. Disabled when NODE_ENV=production.
@Controller("v1/dev")
export class DevController {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Get("workspace")
  @Header("Cache-Control","no-store")
  async workspace(@Req() req:Request) {
    if (!localWorkspace(this.config,req)) return null;
    return withTenant(this.db,PROV_TENANT, async (db) => {
      const result = await db.query(`SELECT count(*)::integer AS count,max(verified_at) AS "asOf" FROM listings
        WHERE tenant_id=$1 AND status='AVAILABLE' AND source_ref LIKE 'prov:%'`,[PROV_TENANT]);
      return result.rows[0];
    });
  }

  @Post("workspace")
  @Header("Cache-Control","no-store")
  async open(@Req() req:Request) {
    const data = await this.workspace(req);
    if (!data?.count) throw new NotFoundException();
    return {token:signToken({userId:PROV_USER,tenantId:PROV_TENANT},this.config.AUTH_SECRET),
      displayName:"Property search",role:"CUSTOMER",prov:data};
  }

  @Post("login")
  async login(@Body() body: unknown) {
    if (this.config.NODE_ENV === "production") throw new NotFoundException();
    const parsed = z.object({ email: z.email() }).safeParse(body);
    if (!parsed.success) throw new UnauthorizedException();
    const m = await findDevMembership(this.db, parsed.data.email);
    if (!m || m.tenant_id === PROV_TENANT) throw new UnauthorizedException();
    return {
      token: signToken({ userId: m.user_id, tenantId: m.tenant_id }, this.config.AUTH_SECRET),
      role: m.role,
      displayName: m.display_name,
    };
  }
}
