import { Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { loadConfig, type Config } from "@estateswarm/config";
import { createPool, type Pool } from "@estateswarm/db";
import { Redis } from "ioredis";
import { RUN_QUEUE } from "@estateswarm/contracts";
import { createProviders, mockTransferVerifier } from "@estateswarm/tools";
import { Queue } from "bullmq";
import { ClosingController } from "./closing.controller.js";
import { ConversationsController } from "./conversations.controller.js";
import { DevController } from "./dev.controller.js";
import { HealthController } from "./health.controller.js";
import { ListingsController } from "./listings.controller.js";
import { OpportunitiesController } from "./opportunities.controller.js";
import { RunsController } from "./runs.controller.js";
import { VoiceController } from "./voice.controller.js";
import { SalesController } from "./sales.controller.js";
import { CONFIG, DB, LLM, MAPS, QUEUE, REDIS, TRANSFER } from "./tokens.js";

// Dependency injection: Nest creates each provider once and hands it to whoever asks for its token.
@Module({
  controllers: [
    HealthController,
    ListingsController,
    ConversationsController,
    RunsController,
    OpportunitiesController,
    DevController,
    SalesController,
    VoiceController,
    ClosingController,
  ],
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    { provide: DB, inject: [CONFIG], useFactory: (c: Config) => createPool(c.DATABASE_URL) },
    {
      provide: REDIS,
      inject: [CONFIG],
      useFactory: (c: Config) => {
        // maxRetriesPerRequest: 1 makes commands fail quickly when Redis is down instead of waiting.
        const redis = new Redis(c.REDIS_URL, { maxRetriesPerRequest: 1 });
        // ioredis reconnects by itself; log one line per error instead of an "unhandled error" stack.
        redis.on("error", (error) => console.warn(`Redis: ${(error as NodeJS.ErrnoException).code ?? error.message}`));
        return redis;
      },
    },
    { provide: MAPS, inject: [CONFIG], useFactory: (c: Config) => createProviders(c).maps },
    { provide: LLM, inject: [CONFIG], useFactory: (c: Config) => createProviders(c).llm },
    // Only a mock exists: there is no agreement or API for a real registry yet, so real closings cannot be verified.
    { provide: TRANSFER, useValue: mockTransferVerifier },
    { provide: QUEUE, inject: [REDIS], useFactory: (redis: Redis) => new Queue(RUN_QUEUE, { connection: redis }) },
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(
    @Inject(DB) private readonly db: Pool,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(QUEUE) private readonly queue: Queue,
  ) {}

  async onApplicationShutdown() {
    await this.queue.close();
    await Promise.all([this.db.end(), this.redis.quit()]);
  }
}
