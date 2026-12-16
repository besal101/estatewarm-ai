import { workflowStep } from "@estateswarm/contracts";
import { Controller, Get, Headers, Inject, NotFoundException, Param, Req, Res, UseGuards } from "@nestjs/common";
import { getRun, listAgentTasks, listRecommendedListings, listRunEvents, withTenant, type Pool } from "@estateswarm/db";
import type { Request, Response } from "express";
import { setTimeout as sleep } from "node:timers/promises";
import { assertConversationAccess, isStaff, requireUuid } from "./access.js";
import { AuthGuard, CurrentAuth, type AuthContext } from "./auth/auth.guard.js";
import { DB } from "./tokens.js";

const POLL_MS = 300;
const MAX_STREAM_MS = 60_000; // the client reconnects after this, resuming from its last event

@Controller("v1/runs")
@UseGuards(AuthGuard)
export class RunsController {
  constructor(@Inject(DB) private readonly db: Pool) {}

  // Run status plus its ranked shortlist with evidence. Agent traces are for staff only.
  @Get(":id")
  async get(@CurrentAuth() auth: AuthContext, @Param("id") id: string) {
    const run = await this.loadRun(auth, id);
    return withTenant(this.db, auth.tenantId, async (db) => {
      const tasks = await listAgentTasks(db, auth.tenantId, [id]);
      const steps = tasks.filter((t) => t.agent === "requirements" || t.attempt === run.attempts)
        .map(workflowStep).filter((step) => step !== undefined);
      return {
        ...run, steps,
        recommendations: await listRecommendedListings(db, auth.tenantId, id),
        tasks: isStaff(auth) ? tasks : undefined,
      };
    });
  }

  // Server-Sent Events: a long HTTP response where the server writes one event at a time:
  //   id: 3
  //   event: task.completed
  //   data: {"sequence":3,"runId":"...","type":"task.completed","payload":{...},"timestamp":"..."}
  // We poll the run_events table and forward new rows. The stream ends at run.completed/run.failed.
  // shortcut: DB polling every 300 ms per open stream; switch to Redis pub/sub or LISTEN/NOTIFY under real load.
  @Get(":id/events")
  async events(
    @CurrentAuth() auth: AuthContext,
    @Param("id") id: string,
    @Headers("last-event-id") lastEventId: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.loadRun(auth, id); // 404 before we start streaming

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // tell proxies not to buffer
    });
    res.flushHeaders();

    let after = Number.parseInt(lastEventId ?? "0", 10) || 0;
    let open = true;
    req.on("close", () => (open = false));
    const stopAt = Date.now() + MAX_STREAM_MS;

    while (open && Date.now() < stopAt) {
      const events = await withTenant(this.db, auth.tenantId, (db) => listRunEvents(db, auth.tenantId, id, after));
      for (const event of events) {
        res.write(`id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        after = event.sequence;
        if (event.type === "run.completed" || event.type === "run.failed") {
          res.end();
          return;
        }
      }
      await sleep(POLL_MS);
    }
    res.end();
  }

  private async loadRun(auth: AuthContext, id: string) {
    requireUuid(id);
    const run = await withTenant(this.db, auth.tenantId, (db) => getRun(db, auth.tenantId, id));
    if (!run) throw new NotFoundException();
    await assertConversationAccess(this.db, auth, run.conversationId); // customers: only their own runs
    return run;
  }
}
