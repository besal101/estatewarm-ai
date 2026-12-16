import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import type { Config } from "@estateswarm/config";
import { RequirementsPatchSchema, type RunJob } from "@estateswarm/contracts";
import { findCustomerByUser, getConversationState, listConversations, listMessages, withTenant, type Pool } from "@estateswarm/db";
import { NotFoundError, startConversation, startTurn } from "@estateswarm/orchestration";
import type { LlmProvider } from "@estateswarm/tools";
import type { Queue } from "bullmq";
import { z } from "zod";
import { assertConversationAccess, isStaff } from "./access.js";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { CONFIG, DB, LLM, QUEUE } from "./tokens.js";

const MessageBody = z.object({ source: z.enum(["voice", "demo"]).optional(), text: z.string().trim().min(1).max(2000) });
const PreferencesBody = z.object({ patch: RequirementsPatchSchema.strict() });
const IdempotencyKey = z.string().min(1).max(200);

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(z.flattenError(result.error));
  return result.data;
}

@Controller("v1/conversations")
@UseGuards(AuthGuard)
export class ConversationsController {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LLM) private readonly llm: LlmProvider,
    @Inject(QUEUE) private readonly queue: Queue<RunJob>,
  ) {}

  // A customer starts a new conversation (and with it a new opportunity for the brokers).
  @Post()
  async create(@CurrentAuth() auth: AuthContext) {
    const customerId = await withTenant(this.db, auth.tenantId, (db) => findCustomerByUser(db, auth.tenantId, auth.userId));
    if (!customerId) throw new ForbiddenException("Only customers can start a conversation");
    return startConversation(this.db, auth.tenantId, customerId);
  }

  @Get()
  list(@CurrentAuth() auth: AuthContext) {
    const onlyMine = isStaff(auth) ? undefined : auth.userId;
    return withTenant(this.db, auth.tenantId, (db) => listConversations(db, auth.tenantId, onlyMine));
  }

  @Get(":id")
  async get(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    await assertConversationAccess(this.db, auth, id);
    return withTenant(this.db, auth.tenantId, (db) => getConversationState(db, auth.tenantId, id));
  }

  @Get(":id/messages")
  async messages(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    await assertConversationAccess(this.db, auth, id);
    return withTenant(this.db, auth.tenantId, (db) => listMessages(db, auth.tenantId, id));
  }

  // 202 Accepted: the message is saved and a run is queued; the reply arrives later (watch the run's events).
  @Post(":id/messages")
  @HttpCode(202)
  async send(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    const input = parse(MessageBody, body);
    return this.turn(auth, id, parse(IdempotencyKey, key), input);
  }

  // Edits from the preferences form, e.g. { "patch": { "maxBudgetFils": 150000000 } }.
  @Post(":id/preferences")
  @HttpCode(202)
  async editPreferences(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Headers("idempotency-key") key: unknown, @Body() body: unknown) {
    const { patch } = parse(PreferencesBody, body);
    return this.turn(auth, id, parse(IdempotencyKey, key), { patch });
  }

  private async turn(auth: AuthContext, conversationId: string, idempotencyKey: string, input: { text?: string | undefined; source?: "voice" | "demo" | undefined; patch?: z.infer<typeof RequirementsPatchSchema> }) {
    await assertConversationAccess(this.db, auth, conversationId);
    // Brokers taking over the chat comes in M5; for now only the customer speaks.
    if (isStaff(auth)) throw new ForbiddenException("Only the customer can send messages");

    let result;
    try {
      result = await startTurn({ pool: this.db, llm: this.llm, config: this.config }, { tenantId: auth.tenantId, conversationId, idempotencyKey, ...input });
    } catch (error) {
      if (error instanceof NotFoundError) throw new NotFoundException();
      throw error;
    }

    // Enqueue AFTER the transaction committed. If this fails, the run is still saved as QUEUED
    // and the worker's periodic sweep picks it up, so the buyer still gets an answer.
    const job: RunJob = { tenantId: auth.tenantId, runId: result.runId };
    await this.queue
      .add("run", job, { jobId: job.runId, removeOnComplete: true, removeOnFail: true })
      .catch((error: Error) => console.warn(`Enqueue of run ${job.runId} failed (${error.message}); the worker sweep will retry`));
    return result;
  }
}
