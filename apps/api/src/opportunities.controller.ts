import { Controller, Get, Inject, NotFoundException, Param, UseGuards } from "@nestjs/common";
import { getOpportunityDetail, listMessages, listOpportunities, withTenant, type Pool } from "@estateswarm/db";
import { requireStaff, requireUuid } from "./access.js";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { DB } from "./tokens.js";

// Broker dashboard. Staff only.
@Controller("v1/opportunities")
@UseGuards(AuthGuard)
export class OpportunitiesController {
  constructor(@Inject(DB) private readonly db: Pool) {}

  @Get()
  list(@CurrentAuth() auth: AuthContext) {
    requireStaff(auth);
    return withTenant(this.db, auth.tenantId, (db) => listOpportunities(db, auth.tenantId));
  }

  @Get(":id")
  async get(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    requireStaff(auth);
    requireUuid(id);
    return withTenant(this.db, auth.tenantId, async (db) => {
      const opportunity = await getOpportunityDetail(db, auth.tenantId, id);
      if (!opportunity) throw new NotFoundException();
      const messages = opportunity.conversationId ? await listMessages(db, auth.tenantId, opportunity.conversationId) : [];
      return { ...opportunity, messages };
    });
  }
}
