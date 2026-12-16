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
  // Mock unless explicitly switched on. The real providers are billed per call.
  PROV_LOCAL: z.enum(["true","false"]).default("false"),
  VOICE_PROVIDER: z.enum(["mock", "openai"]).default("mock"),
  VOICE_DAILY_LIMIT: z.coerce.number().int().positive().default(50),
  LLM_PROVIDER: z.enum(["mock", "openai"]).default("mock"),
  MAPS_PROVIDER: z.enum(["mock", "google"]).default("mock"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  GOOGLE_MAPS_API_KEY: z.string().optional(),
  LLM_DAILY_CALL_LIMIT: z.coerce.number().int().positive().default(500),
  MAPS_DAILY_CALL_LIMIT: z.coerce.number().int().positive().default(500),
  // Web research for opinion questions. Billed per search when "openai" (uses the OpenAI key and model above).
  WEB_RESEARCH_PROVIDER: z.enum(["mock", "openai"]).default("mock"),
  WEB_RESEARCH_DAILY_LIMIT: z.coerce.number().int().positive().default(50),
  // The persona writes the whole chat reply and calls tools itself (a few billed model calls per message). Off by default.
  CHAT_AGENT: z.enum(["off", "openai"]).default("off"),
  CHAT_AGENT_DAILY_LIMIT: z.coerce.number().int().positive().default(300),
  MARKET_PROVIDER: z.literal("mock").default("mock"),
  LIVE_COMMUNICATIONS_ENABLED: z.literal("false").default("false"),
}).superRefine((env, ctx) => {
  const need = (on: boolean, key: "OPENAI_API_KEY" | "OPENAI_MODEL" | "GOOGLE_MAPS_API_KEY") => {
    if (on && !env[key]) ctx.addIssue({ code: "custom", path: [key], message: `${key} is required` });
  };
  need(env.LLM_PROVIDER === "openai" || env.WEB_RESEARCH_PROVIDER === "openai" || env.CHAT_AGENT === "openai", "OPENAI_API_KEY");
  need(env.LLM_PROVIDER === "openai" || env.WEB_RESEARCH_PROVIDER === "openai" || env.CHAT_AGENT === "openai", "OPENAI_MODEL");
  need(env.VOICE_PROVIDER === "openai", "OPENAI_API_KEY");
  need(env.MAPS_PROVIDER === "google", "GOOGLE_MAPS_API_KEY");
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return EnvSchema.parse(env);
}
