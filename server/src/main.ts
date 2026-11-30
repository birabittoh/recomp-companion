import { serve } from "@hono/node-server";
import { buildApp, startupSweep } from "./app.js";
import { loadConfig } from "./config.js";
import { attachLive } from "./ws.js";
import type { Server } from "node:http";

const cfg = loadConfig();
const { app, ctx, close } = buildApp(cfg);
await startupSweep(ctx);

process.on("SIGHUP", () => ctx.packs.load());

const server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, (i) => ctx.log("info", `listening on ${i.address}:${i.port}`));
attachLive(server as Server, ctx);
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close(() => {
      close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
