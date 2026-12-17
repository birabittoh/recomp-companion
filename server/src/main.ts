import { serve } from "@hono/node-server";
import { buildApp, startupSweep } from "./app.js";
import { describeLimits, loadConfig, productionProblems } from "./config.js";
import { attachLive } from "./ws.js";
import type { Server } from "node:http";

const cfg = loadConfig();
const problems = productionProblems(cfg);
if (problems.length) {
  for (const p of problems) console.error(`[error] refusing to start in production: ${p}`);
  process.exit(1);
}
const { app, ctx, close } = buildApp(cfg);
try {
  await ctx.db.ready;
} catch (e) {
  console.error(`[error] database: ${(e as Error).message}`);
  process.exit(1);
}
ctx.log("info", `database: ${ctx.db.dialect}`);
await startupSweep(ctx);

process.on("SIGHUP", () => ctx.packs.load());

const server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, (i) => ctx.log("info", `listening on ${i.address}:${i.port}`));
attachLive(server as Server, ctx);
// Slow clients must not hold sockets open; the reverse proxy should enforce its own limits too.
(server as Server).headersTimeout = cfg.headersTimeoutS * 1000;
(server as Server).requestTimeout = cfg.requestTimeoutS * 1000;
ctx.log("info", `limits: ${describeLimits(cfg)}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close(() => {
      void close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
