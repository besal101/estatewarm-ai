import { z } from "zod";

// Every environment variable the apps read is declared and validated here, once.
// Bad config fails fast at startup instead of causing strange errors later.
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  API_PORT: z.coerce.number().int().positive().default(4000),
  // Signs API access tokens. Anyone who knows it can act as any user, so keep it out of git.
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  // Search radius used when the buyer gives none. Shown to the buyer as an assumption.
  DEFAULT_RADIUS_METERS: z.coerce.number().int().min(100).max(50_000).default(5000),
  // The web app's address; the API only accepts browser requests from here (CORS).
  WEB_ORIGIN: z.url().default("http://localhost:3000"),
  // Per-run limits (docs/security.md). Each research task gets at most TASK_TIMEOUT_MS,
  // and never more than what is left of the run's RUN_DEADLINE_MS.
  TASK_TIMEOUT_MS: z.coerce.number().int().min(10).max(60_000).default(5000),
  RUN_DEADLINE_MS: z.coerce.number().int().min(100).max(120_000).default(30_000),
  // Only mock providers exist so far. Real adapters arrive in milestone M4.
  LLM_PROVIDER: z.literal("mock").default("mock"),
  MAPS_PROVIDER: z.literal("mock").default("mock"),
  MARKET_PROVIDER: z.literal("mock").default("mock"),
  LIVE_COMMUNICATIONS_ENABLED: z.literal("false").default("false"),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return EnvSchema.parse(env);
}
