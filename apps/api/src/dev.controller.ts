import { Body, Controller, Inject, NotFoundException, Post, UnauthorizedException } from "@nestjs/common";
import type { Config } from "@estateswarm/config";
import type { Pool } from "@estateswarm/db";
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

  @Post("login")
  async login(@Body() body: unknown) {
    if (this.config.NODE_ENV === "production") throw new NotFoundException();
    const parsed = z.object({ email: z.email() }).safeParse(body);
    if (!parsed.success) throw new UnauthorizedException();
    const m = await findDevMembership(this.db, parsed.data.email);
    if (!m) throw new UnauthorizedException();
    return {
      token: signToken({ userId: m.user_id, tenantId: m.tenant_id }, this.config.AUTH_SECRET),
      role: m.role,
      displayName: m.display_name,
    };
  }
}
