import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Locally, read DATABASE_URL etc. from .env. In CI the variables are set directly.
if (existsSync(".env")) process.loadEnvFile(".env");

const exclude = ["**/node_modules/**", "**/dist/**", "**/.next/**"];

export default defineConfig({
  test: {
    projects: [
      // Unit tests: fast, no database or network.
      { test: { name: "unit", include: ["**/src/**/*.test.ts"], exclude: [...exclude, "**/*.int.test.ts"] } },
      // Integration tests: need PostGIS (and later Redis) running.
      // Real, billed provider calls. Only runs when asked for by name.
      { test: { name: "smoke", include: ["**/src/**/*.smoke.ts"], exclude } },
      { test: { name: "integration", env: { VOICE_PROVIDER: "mock" }, include: ["**/src/**/*.int.test.ts"], exclude, fileParallelism: false } },
    ],
  },
});
