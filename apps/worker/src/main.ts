import { createInventorySource } from "@estateswarm/agents";
import { loadConfig } from "@estateswarm/config";
import { RUN_QUEUE, type RunJob } from "@estateswarm/contracts";
import { createPool, listDueFollowUps, listDueTimers, listUnfinishedRuns, processFollowUp, processTimer, withTenant } from "@estateswarm/db";
import { executeRun, type RunDeps } from "@estateswarm/orchestration";
import { createProviders } from "@estateswarm/tools";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";

// The worker takes run jobs off the Redis queue (BullMQ) and executes the agent swarm for each.
// Postgres is the source of truth: a job only carries { tenantId, runId }.
const config = loadConfig();
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null }); // BullMQ requires null
const pool = createPool(config.DATABASE_URL);

const deps: RunDeps = {
  pool,
  ...createProviders(config),
  inventory: createInventorySource(pool),
  config,
};

const worker = new Worker<RunJob>(
  RUN_QUEUE,
  async (job) => {
    const result = await executeRun(deps, job.data);
    console.log(`Run ${job.data.runId}: ${result}`);
  },
  { connection, concurrency: 4 },
);

worker.on("ready", () => console.log(`Worker ready, waiting for jobs on '${RUN_QUEUE}'`));
worker.on("error", (error) => console.warn(`Worker: ${(error as NodeJS.ErrnoException).code ?? error.message}`)); // e.g. Redis down; it reconnects
worker.on("failed", (job, error) => console.error(`Job ${job?.id} failed: ${error.message}`));

// Recovery sweep: re-queue runs that were never finished (the API's enqueue failed, or a worker
// died mid-run). Runs at start-up and every minute. jobId = runId, so a run that is already
// queued or being processed is not added twice.
const queue = new Queue<RunJob>(RUN_QUEUE, { connection });
async function sweep() {
  for (const run of await listUnfinishedRuns(pool)) {
    const job = await queue.add("run", run, { jobId: run.runId, removeOnComplete: true, removeOnFail: true });
    if ((await job.getState()) === "waiting") console.log(`Sweep: queued unfinished run ${run.runId}`);
  }
}
// Follow-ups: each due task is re-checked (consent, opt-out, deal status) at send time inside processFollowUp.
async function sendDueFollowUps() {
  for (const { tenantId, taskId } of await listDueFollowUps(pool)) {
    const result = await withTenant(pool, tenantId, (db) => processFollowUp(db, tenantId, taskId));
    if (result !== "SKIPPED") console.log(`Follow-up ${taskId}: ${result}`);
  }
}
// Durable deal timers (offer expiry). They live in Postgres, so a restart loses none: whatever is due gets handled here.
async function fireDueTimers() {
  for (const { tenantId, timerId } of await listDueTimers(pool)) {
    const result = await withTenant(pool, tenantId, (db) => processTimer(db, tenantId, timerId));
    if (result !== "SKIPPED") console.log(`Timer ${timerId}: ${result}`);
  }
}
const sweepAll = () => Promise.all([sweep(), sendDueFollowUps(), fireDueTimers()]);
await sweepAll();
const sweepTimer = setInterval(() => sweepAll().catch((e: Error) => console.warn(`Sweep failed: ${e.message}`)), 60_000);

// Finish the current jobs before exiting on Ctrl+C or a container stop.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearInterval(sweepTimer);
    await worker.close();
    await queue.close();
    await connection.quit();
    await pool.end();
  });
}
