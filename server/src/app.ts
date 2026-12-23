import { RelayStore } from "./relay.js";
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { etag } from "hono/etag";
import { secureHeaders } from "hono/secure-headers";
import { serveStatic } from "@hono/node-server/serve-static";
import { getPath } from "hono/utils/url";
import { RETIRED_SW, stripBase } from "./base.js";
import type { Config } from "./config.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { type BlobStore, blobImgOrigins, createBlobStore } from "./blob.js";
import { PackRegistry } from "./packs.js";
import { type Ctx, clientIp, resolveSecret } from "./ctx.js";
import { Gate, HttpError, RateLimiter } from "./util.js";
import { registerDevice } from "./device.js";
import { registerWeb } from "./web.js";
import { registerLive } from "./live.js";
import { registerCloudSave } from "./cloudsave.js";
import { registerHistory } from "./history.js";
import { fixGoalShots, sweepOrphans } from "./shots.js";
import { sweepAlbumOrphans } from "./album.js";
import { registerCreations, sweepShowcaseOrphans } from "./creations.js";

export interface AppDeps {
  blobs?: BlobStore;
  now?: () => number;
  fetch?: typeof fetch;
}

export interface Built {
  app: Hono;
  ctx: Ctx;
  close: () => Promise<void>;
}

/** Creation routes that take a body (create, patch) get the larger cap; the rest of the API keeps 64 KiB. */
const CREATION_PATH_RE = /^\/api\/v1\/games\/[^/]+\/creations(\/[^/]+)?$/;

const fail = (h: Context, status: 400 | 403 | 404 | 413 | 500 | 502 | 503, error: string) => h.json({ ok: false, error }, status);

export function buildApp(cfg: Config = loadConfig(), deps: AppDeps = {}): Built {
  // Routes are written from the root; requests may carry the base or, like a device's from an
  // older address, not.
  const app = new Hono({ getPath: (req) => stripBase(getPath(req), cfg.basePath) });
  const quiet = cfg.logLevel === "silent";
  const log = (level: "info" | "warn" | "error", msg: string): void => {
    if (!quiet) console[level === "info" ? "log" : level](`[${level}] ${msg}`);
  };
  const now = deps.now ?? Date.now;
  const ctx: Ctx = {
    cfg,
    db: openDb({ dataDir: cfg.dataDir, url: cfg.databaseUrl, schema: cfg.databaseSchema }),
    blobs: deps.blobs ?? createBlobStore(cfg),
    packs: new PackRegistry(cfg.packsDir, log),
    now,
    fetch: deps.fetch ?? fetch,
    limiter: new RateLimiter(now, cfg.limiterMaxKeys),
    uploads: new Gate(cfg.maxUploads),
    secret: resolveSecret(cfg),
    log,
    watch: new Map(),
    live: new Map(),
    quick: new Map(),
    relay: new RelayStore(cfg.packsDir, log),
  };

  // SVGs from packs are only ever shown via <img>; sandbox them if opened directly.
  // Registered first so its post-processing runs after secureHeaders.
  app.use("*", async (h, next) => {
    await next();
    if (h.res.headers.get("content-type")?.startsWith("image/svg+xml"))
      h.res.headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  });

  const https = cfg.publicUrl.startsWith("https://");
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:", "https://cdn.discordapp.com", ...blobImgOrigins(cfg)],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        // Older Safari does not count same origin ws(s) under 'self'.
        connectSrc: ["'self'", new URL(cfg.publicUrl).origin.replace(/^http/, "ws")],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
      xFrameOptions: "DENY",
      referrerPolicy: "no-referrer",
      strictTransportSecurity: https ? "max-age=15552000" : false,
      permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    }),
  );
  app.use("/api/*", async (h, next) => {
    await next();
    if (!h.res.headers.has("cache-control")) h.res.headers.set("cache-control", "no-store");
  });

  // Cheap per process guards before any parsing: requests in flight, then a budget per IP.
  // The live stream runs at up to 10 Hz with its own per device limit, so it is left out.
  const inflight = new Gate(cfg.maxInflight);
  app.use("*", async (h, next) => {
    const p = h.req.path;
    if (p === "/healthz") return next();
    if (!inflight.enter()) {
      h.header("retry-after", "5");
      return fail(h, 503, "busy");
    }
    try {
      const ip = clientIp(ctx, h);
      if (p !== "/api/v1/device/live") ctx.limiter.budget(`ip:${ip}`, cfg.rateIpPerMin);
      if (p.startsWith("/auth/") && h.req.method === "GET") ctx.limiter.budget(`login:${ip}`, cfg.rateLoginPerMin);
      await next();
    } finally {
      inflight.leave();
    }
  });

  // Body caps by route; the device clients can send far more than the browser does.
  const shotBody = Math.ceil(((cfg.shotMaxBytes + cfg.shotMaxUiBytes) * 4) / 3) + 16 * 1024;
  const limits = new Map<number, ReturnType<typeof bodyLimit>>();
  app.use("*", async (h, next) => {
    const p = h.req.path;
    const max = p === "/api/v1/device/sync" ? 512 * 1024 : p === "/api/v1/device/relay" ? 192 * 1024 : p === "/api/v1/device/save/put" ? 6 * 1024 * 1024 : p === "/api/v1/device/screenshot" || p === "/api/v1/device/album_image" ? shotBody : CREATION_PATH_RE.test(p) ? 160 * 1024 : 64 * 1024;
    let mw = limits.get(max);
    if (!mw) {
      mw = bodyLimit({ maxSize: max, onError: (x) => fail(x, 413, "too_large") });
      limits.set(max, mw);
    }
    return mw(h, next);
  });

  // Cookie-authenticated mutating routes must come from our own origin.
  const csrfMw = csrf({ origin: new URL(cfg.publicUrl).origin });
  for (const p of ["/api/v1/pair/*", "/api/v1/me", "/api/v1/me/*", "/api/v1/screenshots/*", "/api/v1/devices/*", "/api/v1/saves/*", "/api/v1/games/*", "/auth/logout"]) app.use(p, csrfMw);

  app.get("/healthz", (h) => h.json({ ok: true }));

  // A browser that asks outside the base is using an address from before the app was mounted.
  if (cfg.basePath) {
    app.use("*", async (h, next) => {
      const url = new URL(h.req.url);
      const outside = url.pathname !== cfg.basePath && !url.pathname.startsWith(`${cfg.basePath}/`);
      if (!outside || h.req.method !== "GET" || /^\/(api|auth|packs|healthz)(\/|$)/.test(url.pathname)) return next();
      if (url.pathname === "/sw.js") return h.body(RETIRED_SW, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" });
      return h.redirect(`${cfg.basePath}${url.pathname === "/" ? "" : url.pathname}${url.search}`, 302);
    });
  }
  registerDevice(app, ctx);
  registerWeb(app, ctx);
  registerLive(app, ctx);
  registerCloudSave(app, ctx);
  registerHistory(app, ctx);
  registerCreations(app, ctx);

  const rel = (p: string): string => path.relative(process.cwd(), p) || ".";
  // Static caching is applied after the fact so it also covers etag's rewritten responses.
  app.use("*", async (h, next) => {
    await next();
    const p = h.req.path;
    // The app's scope is its base, one level above the worker's own folder.
    if (cfg.basePath && p === "/sw.js") h.res.headers.set("service-worker-allowed", cfg.basePath);
    if (h.res.status !== 200 || h.res.headers.has("cache-control") || p.startsWith("/api/")) return;
    const volatile = (p.startsWith("/packs/") && p.endsWith(".json")) || p.endsWith(".html") || p.endsWith("/sw.js") || p === "/sw.js" || !/\.[a-z0-9]{1,8}$/i.test(p);
    h.res.headers.set("cache-control", volatile ? "no-cache" : p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=3600");
  });

  // serveStatic already refuses dot-dot and percent-encoded paths; also hide dotfiles.
  app.use("/packs/*", async (h, next) => {
    if (h.req.path.split("/").some((s) => s.startsWith(".")) || h.req.path.includes("\\")) return fail(h, 404, "not_found");
    return next();
  });
  app.use("/packs/*", etag());
  app.get("/packs/*", serveStatic({ root: rel(ctx.packs.dirPath), rewriteRequestPath: (p) => p.replace(/^\/packs/, "") }));

  if (cfg.pwaDir) {
    const index = path.join(cfg.pwaDir, "index.html");
    const notApi = (p: string): boolean => !/^\/(api|auth|packs)(\/|$)/.test(p);
    app.use("*", etag());
    app.get("*", async (h, next) => (notApi(h.req.path) ? next() : fail(h, 404, "not_found")));
    app.get("*", serveStatic({ root: rel(cfg.pwaDir) }));
    // SPA fallback for client side routes (never for files that look like assets).
    app.get("*", async (h, next) => (/\.[a-z0-9]{1,8}$/i.test(h.req.path) || !fs.existsSync(index) ? next() : serveStatic({ path: rel(index) })(h, next)));
  }

  app.notFound((h) => fail(h, 404, "not_found"));
  app.onError((err, h) => {
    if (err instanceof HttpError) {
      if (err.retryAfter) h.header("retry-after", String(err.retryAfter));
      return h.json({ ok: false, error: err.code }, err.status as 400);
    }
    if ("getResponse" in err && typeof err.getResponse === "function") return (err as { getResponse(): Response }).getResponse();
    log("error", err.stack ?? String(err));
    return fail(h, 500, "internal");
  });

  const maintenance = async (): Promise<void> => {
    const t = Math.floor(now() / 1000);
    ctx.limiter.prune();
    for (const [k, v] of ctx.watch) if (now() - v > 120_000) ctx.watch.delete(k);
    await ctx.db.prepare("DELETE FROM requests WHERE created_at < ?").run(t - 600);
    await ctx.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(t);
    await ctx.db.prepare("DELETE FROM pairs WHERE expires_at < ? AND device_id IS NULL").run(t - 60);
    // A claimed pair whose token was never fetched within a day is abandoned.
    await ctx.db.prepare("DELETE FROM pairs WHERE expires_at < ? AND device_id IS NOT NULL").run(t - 86400);
    await ctx.db.prepare("DELETE FROM devices WHERE token_hash IS NULL AND (pair_code IS NULL OR pair_code NOT IN (SELECT code FROM pairs))").run();
  };
  const sweep = (): void =>
    void maintenance().catch((e: Error) => log("error", `maintenance: ${e.message}`));
  sweep();
  const timer = setInterval(sweep, 10 * 60_000);
  timer.unref();

  return {
    app,
    ctx,
    close: async () => {
      clearInterval(timer);
      await ctx.db.close();
    },
  };
}

/** Startup sweep of blobs without rows and rows without blobs. */
export async function startupSweep(ctx: Ctx): Promise<void> {
  try {
    await fixGoalShots(ctx);
    await ctx.blobs.init?.();
    const r = await sweepOrphans(ctx);
    const a = await sweepAlbumOrphans(ctx);
    const s = await sweepShowcaseOrphans(ctx);
    const blobs = r.blobs + a.blobs + s.blobs;
    const rows = r.rows + a.rows + s.rows;
    if (blobs || rows) ctx.log("warn", `sweeper removed ${blobs} orphan blob(s) and ${rows} row(s)`);
  } catch (e) {
    ctx.log("error", `orphan sweep failed: ${(e as Error).message}`);
  }
}
