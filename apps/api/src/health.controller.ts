import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import type { Pool } from "@estateswarm/db";
import type { Redis } from "ioredis";
import { DB, REDIS } from "./tokens.js";

// GET /health returns 200 when PostgreSQL and Redis both answer, otherwise 503.
@Controller("health")
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  async check() {
    // allSettled: check both even if one fails, so the response says which one is down.
    const [db, redis] = await Promise.allSettled([this.db.query("SELECT 1"), this.redis.ping()]);
    const body = {
      db: db.status === "fulfilled" ? "up" : "down",
      redis: redis.status === "fulfilled" ? "up" : "down",
    };
    if (body.db === "down" || body.redis === "down") {
      throw new ServiceUnavailableException({ status: "error", ...body });
    }
    return { status: "ok", ...body };
  }
}
