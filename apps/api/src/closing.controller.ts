import { Body, ConflictException, Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import {
  amendOffer,
  closeDeal,
  completeViewing,
  draftOffer,
  listDocuments,
  listOffers,
  markLost,
  recordOfferResponse,
  requestOfferApproval,
  setDocumentStatus,
  setHold,
  startDocumentation,
  startTransfer,
  submitOffer,
  type Pool,
} from "@estateswarm/db";
import type { TransferVerifier } from "@estateswarm/tools";
import { z } from "zod";
import { requireStaff, requireUuid } from "./access.js";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { parse, run } from "./sales.controller.js";
import { DB, TRANSFER } from "./tokens.js";

const IdempotencyKey = z.string().min(1).max(200);

// Negotiation, offers, documentation and closing. Staff only: customers never act on these.
@Controller("v1")
@UseGuards(AuthGuard)
export class ClosingController {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(TRANSFER) private readonly verifier: TransferVerifier,
  ) {}

  private staff(auth: AuthContext, ...ids: string[]) {
    requireStaff(auth);
    ids.forEach(requireUuid);
  }

  @Post("viewings/:id/complete")
  async viewingDone(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    return run(this.db, auth.tenantId, (db) => completeViewing(db, auth.tenantId, { viewingId: id, userId: auth.userId }));
  }

  @Post("opportunities/:id/offers")
  @HttpCode(201)
  async draft(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    this.staff(auth, id);
    const b = parse(z.object({ listingId: z.uuid(), amountFils: z.number().int().positive(), expiresAt: z.iso.datetime() }), body);
    const idempotencyKey = parse(IdempotencyKey, key);
    return run(this.db, auth.tenantId, (db) =>
      draftOffer(db, auth.tenantId, { opportunityId: id, listingId: b.listingId, amountFils: b.amountFils, expiresAt: new Date(b.expiresAt), userId: auth.userId, idempotencyKey }),
    );
  }

  @Get("opportunities/:id/offers")
  async offers(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    return run(this.db, auth.tenantId, (db) => listOffers(db, auth.tenantId, id));
  }

  @Post("offers/:id/amend")
  async amend(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    this.staff(auth, id);
    const b = parse(z.object({ amountFils: z.number().int().positive().optional(), expiresAt: z.iso.datetime().optional() }), body);
    return run(this.db, auth.tenantId, (db) =>
      amendOffer(db, auth.tenantId, { offerId: id, userId: auth.userId, amountFils: b.amountFils, expiresAt: b.expiresAt ? new Date(b.expiresAt) : undefined }),
    );
  }

  @Post("offers/:id/request-approval")
  async requestApproval(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    return run(this.db, auth.tenantId, (db) => requestOfferApproval(db, auth.tenantId, { offerId: id, userId: auth.userId }));
  }

  // The approval itself is decided through POST /v1/approvals/:id/decision (a second person).

  @Post("offers/:id/submit")
  async submit(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    const result = await run(this.db, auth.tenantId, (db) => submitOffer(db, auth.tenantId, { offerId: id, userId: auth.userId }));
    if (result.status === "EXPIRED") throw new ConflictException("OFFER_EXPIRED");
    if (result.status === "INVALIDATED") throw new ConflictException("APPROVAL_PAYLOAD_CHANGED");
    return result;
  }

  @Post("offers/:id/response")
  async response(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    this.staff(auth, id);
    const { accepted } = parse(z.object({ accepted: z.boolean() }), body);
    return run(this.db, auth.tenantId, (db) => recordOfferResponse(db, auth.tenantId, { offerId: id, userId: auth.userId, accepted }));
  }

  @Post("opportunities/:id/documentation/start")
  @HttpCode(204)
  async startDocs(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    await run(this.db, auth.tenantId, (db) => startDocumentation(db, auth.tenantId, { opportunityId: id, userId: auth.userId }));
  }

  @Get("opportunities/:id/documents")
  async documents(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    return run(this.db, auth.tenantId, (db) => listDocuments(db, auth.tenantId, id));
  }

  @Post("opportunities/:id/documents/:code")
  async document(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Param("code") code: string, @Body() body: unknown) {
    this.staff(auth, id);
    const { status } = parse(z.object({ status: z.enum(["RECEIVED", "VERIFIED"]) }), body);
    return run(this.db, auth.tenantId, (db) => setDocumentStatus(db, auth.tenantId, { opportunityId: id, code, status, userId: auth.userId }));
  }

  @Post("opportunities/:id/transfer/start")
  @HttpCode(204)
  async transfer(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    await run(this.db, auth.tenantId, (db) => startTransfer(db, auth.tenantId, { opportunityId: id, userId: auth.userId }));
  }

  // The deal closes only if the trusted source confirms the transfer. The staff member's call is the authorization.
  @Post("opportunities/:id/close")
  async close(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    this.staff(auth, id);
    const { evidenceRef } = parse(z.object({ evidenceRef: z.string().trim().min(1).max(100) }), body);
    const verification = await this.verifier.verify(evidenceRef);
    return run(this.db, auth.tenantId, (db) => closeDeal(db, auth.tenantId, { opportunityId: id, userId: auth.userId, evidenceRef, verification }));
  }

  @Post("opportunities/:id/hold")
  @HttpCode(204)
  async hold(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    this.staff(auth, id);
    const { hold } = parse(z.object({ hold: z.boolean() }), body);
    await run(this.db, auth.tenantId, (db) => setHold(db, auth.tenantId, { opportunityId: id, userId: auth.userId, hold }));
  }

  @Post("opportunities/:id/lost")
  @HttpCode(204)
  async lost(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    this.staff(auth, id);
    await run(this.db, auth.tenantId, (db) => markLost(db, auth.tenantId, { opportunityId: id, userId: auth.userId }));
  }
}
