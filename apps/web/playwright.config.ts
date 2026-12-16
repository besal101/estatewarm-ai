import { defineConfig } from "@playwright/test";

// End-to-end tests in a real browser against the real API, worker, Postgres and Redis.
// Before running: Postgres + Redis up, `pnpm build`, `pnpm db:migrate`, `pnpm db:seed`.
// Playwright starts the three apps below (or reuses ones you already run locally).
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  use: { baseURL: "http://localhost:3000" },
  webServer: [
    {
      command: "node --env-file-if-exists=../../.env dist/main.js",
      cwd: "../api",
      env: { VOICE_PROVIDER: "mock" },
      url: "http://localhost:4000/health",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node --env-file-if-exists=../../.env dist/main.js",
      cwd: "../worker",
      wait: { stdout: /Worker ready/ },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "pnpm start",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env.CI,
    },
  ],
});
