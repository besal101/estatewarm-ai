import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import { mortgageEstimate, MortgageInputSchema } from "@estateswarm/agents";
import {
  confirmViewing,
  createFollowUp,
  decideApproval,
  decideOfferApproval,
  getApprovalKind,
  DomainError,
  findCustomerByUser,
  getConversation,
  getViewingOwner,
  hasConsent,
  insertBrokerMessage,
  listPendingApprovals,
  listViewings,
  requestViewing,
  setConsent,
  setTakeover,
  withTenant,
  type Pool,
  type PoolClient,
} from "@estateswarm/db";
import { z } from "zod";
import { assertConversationAccess, isStaff, requireStaff, requireUuid } from "./access.js";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { DB } from "./tokens.js";

const IdempotencyKey = z.string().min(1).max(200);

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(z.flattenError(result.error));
  return result.data;
}

// Domain rules throw DomainError; map each to an HTTP status here.
export async function run<T>(pool: Pool, tenantId: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  try {
    return await withTenant(pool, tenantId, fn);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    if (error.code === "NOT_FOUND") throw new NotFoundException();
    if (error.code === "INVALID") throw new BadRequestException(error.message);
    throw new ConflictException(error.message);
  }
}

@Controller("v1")
@UseGuards(AuthGuard)
export class SalesController {
  constructor(@Inject(DB) private readonly db: Pool) {}

  // ---- Viewings ----

  @Post("conversations/:id/viewings")
  @HttpCode(201)
  async requestViewing(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    if (isStaff(auth)) throw new ForbiddenException("Only the customer requests a viewing");
    const { listingId } = parse(z.object({ listingId: z.uuid() }), body);
    const idempotencyKey = parse(IdempotencyKey, key);
    await assertConversationAccess(this.db, auth, id);
    return run(this.db, auth.tenantId, async (db) => {
      const conversation = await getConversation(db, auth.tenantId, id);
      return requestViewing(db, auth.tenantId, { opportunityId: conversation!.opportunityId, listingId, userId: auth.userId, idempotencyKey });
    });
  }

  @Get("conversations/:id/viewings")
  async viewings(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    await assertConversationAccess(this.db, auth, id);
    return run(this.db, auth.tenantId, async (db) => listViewings(db, auth.tenantId, (await getConversation(db, auth.tenantId, id))!.opportunityId));
  }

  // The customer picks one of the slots the broker offered.
  @Post("viewings/:id/confirm")
  async confirm(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    requireUuid(id);
    const { slot } = parse(z.object({ slot: z.iso.datetime() }), body);
    return run(this.db, auth.tenantId, async (db) => {
      const found = await getViewingOwner(db, auth.tenantId, id);
      // 404 for someone else's viewing: do not reveal it exists.
      if (!found || found.ownerUserId !== auth.userId || isStaff(auth)) throw new DomainError("NOT_FOUND", "");
      const result = await confirmViewing(db, auth.tenantId, id, { userId: auth.userId, slot });
      if (result.status === "CANCELLED") throw new CancelledSignal(result.cancelReason ?? "CANCELLED");
      return result;
    }).catch((error) => {
      // The cancellation itself must be saved, so it is reported after the transaction committed.
      if (error instanceof CancelledSignal) throw new ConflictException(error.reason);
      throw error;
    });
  }

  // ---- Approvals (staff) ----

  @Get("approvals")
  approvals(@CurrentAuth() auth: AuthContext) {
    requireStaff(auth);
    return withTenant(this.db, auth.tenantId, (db) => listPendingApprovals(db, auth.tenantId));
  }

  @Post("approvals/:id/decision")
  async decide(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    requireStaff(auth);
    requireUuid(id);
    const input = parse(z.object({ decision: z.enum(["APPROVE", "REJECT"]), slots: z.array(z.iso.datetime()).max(5).optional() }), body);
    const kind = await withTenant(this.db, auth.tenantId, (db) => getApprovalKind(db, auth.tenantId, id));
    if (!kind) throw new NotFoundException();
    // Offers are decided by a second person (see closing.ts); viewings by any broker.
    const result =
      kind === "OFFER"
        ? await run(this.db, auth.tenantId, (db) => decideOfferApproval(db, auth.tenantId, id, { userId: auth.userId, decision: input.decision }))
        : await run(this.db, auth.tenantId, (db) => decideApproval(db, auth.tenantId, id, { userId: auth.userId, ...input }));
    if (result.status === "EXPIRED") throw new ConflictException("APPROVAL_EXPIRED");
    return result;
  }

  // ---- Consent and follow-up ----

  @Put("consents")
  async consent(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    const { granted } = parse(z.object({ channel: z.literal("CHAT"), granted: z.boolean() }), body);
    return run(this.db, auth.tenantId, async (db) => {
      const customerId = await findCustomerByUser(db, auth.tenantId, auth.userId);
      if (!customerId) throw new ForbiddenException("Only customers give consent");
      await setConsent(db, auth.tenantId, { customerId, userId: auth.userId, channel: "CHAT", granted });
      return { channel: "CHAT", granted };
    });
  }

  @Get("consents")
  async myConsent(@CurrentAuth() auth: AuthContext) {
    return run(this.db, auth.tenantId, async (db) => {
      const customerId = await findCustomerByUser(db, auth.tenantId, auth.userId);
      return { channel: "CHAT", granted: customerId ? await hasConsent(db, auth.tenantId, customerId, "CHAT") : false };
    });
  }

  @Post("opportunities/:id/follow-ups")
  async followUp(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    requireStaff(auth);
    requireUuid(id);
    const { text, dueAt } = parse(z.object({ text: z.string().trim().min(1).max(1000), dueAt: z.iso.datetime() }), body);
    return run(this.db, auth.tenantId, async (db) => ({
      id: await createFollowUp(db, auth.tenantId, { opportunityId: id, userId: auth.userId, text, dueAt: new Date(dueAt) }),
    }));
  }

  // ---- Broker takeover ----

  @Post("opportunities/:id/takeover")
  @HttpCode(204)
  async takeover(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    requireStaff(auth);
    requireUuid(id);
    await run(this.db, auth.tenantId, (db) => setTakeover(db, auth.tenantId, { opportunityId: id, userId: auth.userId, takeover: true }));
  }

  @Post("opportunities/:id/release")
  @HttpCode(204)
  async release(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    requireStaff(auth);
    requireUuid(id);
    await run(this.db, auth.tenantId, (db) => setTakeover(db, auth.tenantId, { opportunityId: id, userId: auth.userId, takeover: false }));
  }

  @Post("opportunities/:id/broker-messages")
  @HttpCode(201)
  async brokerMessage(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    requireStaff(auth);
    requireUuid(id);
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(2000) }), body);
    return run(this.db, auth.tenantId, (db) =>
      insertBrokerMessage(db, auth.tenantId, { opportunityId: id, userId: auth.userId, text, idempotencyKey: parse(IdempotencyKey, key) }),
    );
  }

  // ---- Finance ----

  @Post("finance/mortgage")
  @HttpCode(200)
  mortgage(@Body() body: unknown) {
    return mortgageEstimate(parse(MortgageInputSchema, body));
  }
}

class CancelledSignal extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
