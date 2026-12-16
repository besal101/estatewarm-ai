// Command line entry: `node dist/cli.js migrate` or `node dist/cli.js seed`.
import { loadConfig } from "@estateswarm/config";
import { fetchApproved } from "./prov-scan.js";
import { createPool, migrate, seed, syncProv } from "./index.js";

const command = process.argv[2];
const config = loadConfig();
const pool = createPool(config.DATABASE_URL);

try {
  if (command === "migrate") {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
  } else if (command === "seed") {
    await seed(pool);
    console.log("Fictional seed data loaded.");
  } else if (command === "prov") {
    if (config.NODE_ENV !== "development" || config.PROV_LOCAL !== "true" ||
        !["localhost","127.0.0.1"].includes(new URL(config.DATABASE_URL).hostname))
      throw new Error("Enable PROV_LOCAL for a local development database first");
    const observed = new Date();
    try {
      const {rows,total} = await fetchApproved();
      console.log({approved:total,...await syncProv(pool,rows,total,observed)});
    } catch {
      throw new Error("PROV refresh failed. The previous inventory is unchanged. Check authorization and retry.");
    }
  } else {
    throw new Error(`Unknown command "${command}". Use "migrate", "seed" or "prov".`);
  }
} finally {
  await pool.end();
}
