// Command line entry: `node dist/cli.js migrate` or `node dist/cli.js seed`.
import { loadConfig } from "@estateswarm/config";
import { createPool, migrate, seed } from "./index.js";

const command = process.argv[2];
const pool = createPool(loadConfig().DATABASE_URL);

try {
  if (command === "migrate") {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
  } else if (command === "seed") {
    await seed(pool);
    console.log("Fictional seed data loaded.");
  } else {
    throw new Error(`Unknown command "${command}". Use "migrate" or "seed".`);
  }
} finally {
  await pool.end();
}
