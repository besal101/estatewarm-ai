import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { getConversationOwner, withTenant, type Pool } from "@estateswarm/db";
import { z } from "zod";
import type { AuthContext } from "./auth/auth.guard.js";

// Who may see what (simple role rules, all within one tenant):
//   CUSTOMER                 -> only their own conversations and runs
//   BROKER / MANAGER / ADMIN -> everything in their tenant, plus the dashboard

export const isStaff = (auth: AuthContext) => auth.role !== "CUSTOMER";

export function requireStaff(auth: AuthContext) {
  if (!isStaff(auth)) throw new ForbiddenException();
}

export function requireUuid(id: string) {
  if (!z.uuid().safeParse(id).success) throw new NotFoundException();
}

// 404, not 403, for someone else's conversation: do not reveal that it exists.
export async function assertConversationAccess(pool: Pool, auth: AuthContext, conversationId: string) {
  requireUuid(conversationId);
  const owner = await withTenant(pool, auth.tenantId, (db) => getConversationOwner(db, auth.tenantId, conversationId));
  if (owner === undefined || (!isStaff(auth) && owner !== auth.userId)) throw new NotFoundException();
}
