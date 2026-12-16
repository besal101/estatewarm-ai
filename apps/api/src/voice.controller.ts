import { createHash, randomUUID } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpException, Inject, NotFoundException, Param, Post, Req, Res, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { classifyTopic, createInventorySource, mergeRequirements, parseFinanceHints } from "@estateswarm/agents";
import type { Config } from "@estateswarm/config";
import { RequirementsPatchSchema, workflowStep, type WorkflowStep } from "@estateswarm/contracts";
import { PROV_TENANT, getListing, getVoiceContext, getVoiceReply, listAgentTasks, withTenant, type Pool } from "@estateswarm/db";
import { buildRunGraph } from "@estateswarm/orchestration";
import { mockExtract, mockLlmProvider, mockMapsProvider, mockMarketProvider, mockWebResearchProvider } from "@estateswarm/tools";
import type { Request, Response } from "express";
import type { Redis } from "ioredis";
import { z } from "zod";
import { requireUuid, isStaff } from "./access.js";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { CONFIG, DB, REDIS } from "./tokens.js";
import { SpeechConnections, spokenPick, spokenReply, streamSpeech } from "./speech.js";
import { transcriptionSession } from "./transcription.js";

const subject = (a: AuthContext) => createHash("sha256").update(a.tenantId + ":" + a.userId).digest("hex");
const consume = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return count`;

@Controller("v1/conversations/:id/voice")
@UseGuards(AuthGuard)
export class VoiceController {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  private sockets = new SpeechConnections();
  onModuleDestroy() { this.sockets.close(); }

  private async limit(key: string, seconds: number, max: number) {
    const count = await this.redis.eval(consume, 1, "voice:" + key, seconds);
    if (Number(count) > max) throw new HttpException("Call limit reached", 429);
  }

  private async ready(auth: AuthContext, id: string) {
    if (isStaff(auth)) throw new ForbiddenException();
    requireUuid(id);
    const state = await withTenant(this.db, auth.tenantId, (db) => getVoiceContext(db, auth.tenantId, id, auth.userId));
    if (!state) throw new NotFoundException();
    if (state.brokerActive) throw new ConflictException("A broker has taken over");
    return state;
  }

  private available(req: Request) {
    // Dev login uses public seed accounts. Never mint billable credentials remotely with those accounts.
    const local = ["::1", "127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
    return this.config.VOICE_PROVIDER === "openai" && (this.config.NODE_ENV === "production" || local);
  }

  @Get()
  @Header("Cache-Control", "no-store")
  async capabilities(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Req() req: Request) {
    await this.ready(auth, id);
    return { enabled: this.available(req) };
  }

  @Post("session")
  @Header("Cache-Control", "no-store")
  async session(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Req() req: Request, @Body() body: unknown) {
    if (!z.object({ consent: z.literal(true) }).strict().safeParse(body).success) throw new BadRequestException();
    await this.ready(auth, id);
    if (!this.available(req)) throw new ServiceUnavailableException("Voice is disabled");
    await this.limit("connect:" + subject(auth), 60, 4);
    await this.limit("tenant:" + auth.tenantId, 86400, this.config.VOICE_DAILY_LIMIT);
    try {
      const session = await transcriptionSession(this.config.OPENAI_API_KEY!, subject(auth));
      await this.redis.set("voice:active:" + subject(auth) + ":" + id,"1","EX",600);
      this.sockets.warm(this.config.OPENAI_API_KEY!, subject(auth),id);
      return session;
    } catch {
      throw new ServiceUnavailableException("Transcription unavailable");
    }
  }

  @Post("speech")
  async speech(@CurrentAuth() auth: AuthContext, @Param("id") id: string, @Req() req: Request, @Body() body: unknown, @Res() res: Response) {
    const parsed = z.object({ runId: z.uuid() }).strict().safeParse(body);
    if (!parsed.success) throw new BadRequestException();
    await this.ready(auth, id);
    const runId = parsed.data.runId;
    const read = () => withTenant(this.db, auth.tenantId, async (db) => {
      const turn = await getVoiceReply(db, auth.tenantId, id, runId);
      if (!turn) throw new NotFoundException();
      if (turn.lead) {
        const pick = await getListing(db, auth.tenantId, turn.lead);
        if (!pick || pick.status !== "AVAILABLE" || pick.priceFils !== Number(turn.price)) throw new ConflictException();
        return spokenPick(pick,turn.follow_up);
      }
      if (!turn.content) return;
      const tasks = await listAgentTasks(db, auth.tenantId, [runId]);
      return spokenReply(turn.content, tasks.map(workflowStep).filter((step) => step !== undefined));
    });
    let script = await read();
    if (!this.available(req)) throw new ServiceUnavailableException("Voice is disabled");
    await this.limit("speech:" + subject(auth), 60, 15);

    const until = Date.now() + Math.min(32_000,this.config.RUN_DEADLINE_MS + 1000);
    for (let delay = 40; !script && Date.now() < until && !res.destroyed; delay = Math.min(300,delay + 25)) {
      await new Promise((resolve) => setTimeout(resolve,delay));
      script = await read();
    }
    if (res.destroyed) return;
    if (!script) throw new ServiceUnavailableException("Voice result timed out");
    const ctrl = new AbortController();
    res.once("close", () => ctrl.abort());
    res.status(200).set({"Content-Type":"application/octet-stream", "Cache-Control":"no-store, no-transform", "X-Accel-Buffering":"no"});
    // One bounded retry before playback only. Recheck eligibility and charge
    // both attempts against the same per-run and daily speech quotas.
    for (let attempt = 0; attempt < 2 && !ctrl.signal.aborted; attempt++) {
      await this.limit("reply:" + auth.tenantId + ":" + runId, 3600, 2);
      await this.limit("speech-budget:" + auth.tenantId, 86400, this.config.VOICE_DAILY_LIMIT * 20);
      if (attempt && await read() !== script) throw new ConflictException();
      if (ctrl.signal.aborted) return;
      try {
        await streamSpeech(this.config.OPENAI_API_KEY!, subject(auth), script, ctrl.signal, (chunk) => {
          if (!res.destroyed) res.write(chunk);
        }, this.sockets.take(subject(auth), id));
        if (!res.destroyed) res.end();
        return;
      } catch {
        if (res.headersSent) {res.destroy(); return;}
        if (attempt) throw new ServiceUnavailableException("Voice reply unavailable");
      }
    }
  }

  @Post("preview")
  @Header("Cache-Control", "no-store")
  async preview(@Req() req:Request, @CurrentAuth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    const parsed = z.object({ text: z.string().trim().max(2000) }).strict().safeParse(body);
    if (!parsed.success) throw new BadRequestException();
    await this.limit("preview:" + subject(auth), 10, 45);
    await this.limit("work:" + auth.tenantId, 10, 500);
    const state = await this.ready(auth, id);
    const question = parsed.data.text;
    if (!question && this.available(req) && await this.redis.exists("voice:active:" + subject(auth) + ":" + id)) {
      await this.limit("warm:" + subject(auth),60,18);
      this.sockets.warm(this.config.OPENAI_API_KEY!,subject(auth),id);
    }
    const topic = classifyTopic(question);
    const patch = RequirementsPatchSchema.safeParse(mockExtract(question));
    const { requirements, changed } = mergeRequirements(state.requirements,
      patch.success && topic !== "LISTING_QUESTION" ? patch.data : {}, this.config.DEFAULT_RADIUS_METERS);
    const steps: WorkflowStep[] = [{ agent: "requirements", status: "SUCCESS", durationMs: 0, summary: { changed, ...(auth.tenantId === PROV_TENANT ? {communityOnly:true} : {}) } }];
    // No writes, external geocoding, paid model calls, web queries or queue entries for partial speech.
    const graph = buildRunGraph({
      inventory: createInventorySource(this.db), maps: mockMapsProvider, market: mockMarketProvider, web: mockWebResearchProvider,
      llm: mockLlmProvider, taskTimeoutMs: 800, taskStarted: async () => {},
      record: async (task) => {
        const step = workflowStep(task);
        if (step && step.agent !== "consultant") steps.push(step);
      },
    });
    const result = await graph.invoke({
      ctx: { tenantId: auth.tenantId, opportunityId: state.opportunityId, runId: randomUUID(),
        requirementsVersion: requirements.version, deadline: new Date(Date.now() + 950).toISOString() },
      question, requirements, voice: false, topic: topic === "MARKET_OPINION" ? "SEARCH" : topic,
      hints: parseFinanceHints(question), previousIds: [], answerOnly: false,
    });
    return {
      steps, requirements, outcome: result.reply.outcome,
      matches: result.ranked.slice(0, 3).map(({ listing: { id, title, priceFils, communityName, bedrooms, areaSqft, propertyType } }) => ({ id, title, priceFils, communityName, bedrooms, areaSqft, propertyType })),
    };
  }
}
