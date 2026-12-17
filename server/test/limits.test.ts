import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { mk, shotBody } from "./helpers.js";
import { attachLive } from "../src/ws.js";
import { describeLimits, loadConfig, productionProblems } from "../src/config.js";
import { Gate, RateLimiter } from "../src/util.js";

const ip = (a: string) => ({ "x-forwarded-for": a });

test("global per IP budget answers 429 with Retry-After, per IP, and spares the live stream", async () => {
  const t = mk({ RCOMP_TRUST_PROXY: "1", RCOMP_RATE_IP_PER_MIN: "5" });
  for (let i = 0; i < 5; i++) assert.equal((await t.call("GET", "/api/v1/config", { headers: ip("1.1.1.1") })).status, 200);
  const r = await t.call("GET", "/api/v1/config", { headers: ip("1.1.1.1") });
  assert.equal(r.status, 429);
  assert.equal(r.json.error, "rate_limited");
  assert.equal(r.res.headers.get("retry-after"), "12");
  assert.equal((await t.call("GET", "/api/v1/config", { headers: ip("2.2.2.2") })).status, 200);
  assert.equal((await t.call("GET", "/healthz", { headers: ip("1.1.1.1") })).status, 200);
  // The live route has its own per device limit; here it only fails auth.
  assert.equal((await t.call("POST", "/api/v1/device/live", { headers: ip("1.1.1.1"), body: {} })).status, 401);
  t.clock.t += 12_000;
  assert.equal((await t.call("GET", "/api/v1/config", { headers: ip("1.1.1.1") })).status, 200);
  await t.close();
});

test("X-Forwarded-For is ignored without RCOMP_TRUST_PROXY", async () => {
  const t = mk({ RCOMP_RATE_IP_PER_MIN: "3" });
  for (let i = 0; i < 3; i++) await t.call("GET", "/api/v1/config", { headers: ip(`3.3.3.${i}`) });
  assert.equal((await t.call("GET", "/api/v1/config", { headers: ip("3.3.3.9") })).status, 429);
  await t.close();
});

test("device budget limits a device, not its neighbours", async () => {
  const t = mk({ RCOMP_RATE_DEVICE_PER_MIN: "4" });
  const cookie = await t.login();
  const a = await t.pair(cookie);
  const b = await t.pair(cookie);
  const ping = (tok: string) => t.call("POST", "/api/v1/device/ping", { body: { device_token: tok } });
  for (let i = 0; i < 4; i++) assert.equal((await ping(a.token)).status, 200);
  const r = await ping(a.token);
  assert.equal(r.status, 429);
  assert.ok(Number(r.res.headers.get("retry-after")) >= 1);
  assert.equal((await t.call("POST", "/api/v1/device/sync", { body: { device_token: a.token, game_id: "example", state: {} } })).status, 429);
  assert.equal((await ping(b.token)).status, 200);
  await t.close();
});

test("user budget and heavy budget", async () => {
  const t = mk({ RCOMP_RATE_USER_PER_MIN: "10", RCOMP_RATE_USER_HEAVY_PER_MIN: "3" });
  const cookie = await t.login();
  await t.pair(cookie);
  for (let i = 0; i < 3; i++) assert.equal((await t.call("GET", "/api/v1/games/example", { cookie })).status, 200);
  assert.equal((await t.call("GET", "/api/v1/games/example/timeline", { cookie })).status, 429);
  // Light routes still have room in the general budget.
  assert.equal((await t.call("GET", "/api/v1/me", { cookie })).status, 200);
  let last = 0;
  for (let i = 0; i < 10; i++) last = (await t.call("GET", "/api/v1/me", { cookie })).status;
  assert.equal(last, 429);
  const other = await t.login("bob");
  assert.equal((await t.call("GET", "/api/v1/me", { cookie: other })).status, 200);
  await t.close();
});

test("login routes have their own per IP budget", async () => {
  const t = mk({ RCOMP_TRUST_PROXY: "1", RCOMP_RATE_LOGIN_PER_MIN: "2" });
  const login = (a: string) => t.call("GET", "/auth/dev/login?name=x", { headers: ip(a) });
  assert.equal((await login("4.4.4.4")).status, 302);
  assert.equal((await login("4.4.4.4")).status, 302);
  assert.equal((await login("4.4.4.4")).status, 429);
  assert.equal((await t.call("GET", "/auth/discord/login", { headers: ip("4.4.4.4") })).status, 429);
  assert.equal((await login("5.5.5.5")).status, 302);
  await t.close();
});

test("failed device tokens back off per IP and never lock out the real device", async () => {
  const t = mk({ RCOMP_TRUST_PROXY: "1", RCOMP_AUTH_FAIL_MAX: "3" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const ping = (tok: string, a: string) => t.call("POST", "/api/v1/device/ping", { body: { device_token: tok }, headers: ip(a) });
  for (let i = 0; i < 3; i++) assert.equal((await ping("bad", "6.6.6.6")).status, 401);
  const r = await ping("bad", "6.6.6.6");
  assert.equal(r.status, 429);
  assert.ok(r.res.headers.get("retry-after"));
  // Same IP, valid token: still served. Another IP with a bad token: its own count.
  assert.equal((await ping(token, "6.6.6.6")).status, 200);
  assert.equal((await ping("bad", "7.7.7.7")).status, 401);
  // A forged session cookie counts as well; a missing one does not.
  for (let i = 0; i < 5; i++) assert.equal((await t.call("GET", "/api/v1/me", { headers: ip("8.8.8.1") })).status, 401);
  for (let i = 0; i < 3; i++) await t.call("GET", "/api/v1/me", { cookie: `rcomp_sid=abc.${"A".repeat(43)}%3D`, headers: ip("8.8.8.2") });
  assert.equal((await t.call("GET", "/api/v1/me", { cookie: `rcomp_sid=abc.${"A".repeat(43)}%3D`, headers: ip("8.8.8.2") })).status, 429);
  await t.close();
});

test("wrong pair secrets and unknown pair codes count as failures", async () => {
  const t = mk({ RCOMP_TRUST_PROXY: "1", RCOMP_AUTH_FAIL_MAX: "2" });
  const s = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example" } });
  const poll = (secret: string) => t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: s.json.pair_code, pair_secret: secret }, headers: ip("9.9.9.1") });
  assert.equal((await poll("x")).status, 403);
  assert.equal((await poll("x")).status, 403);
  assert.equal((await poll("x")).status, 429);
  assert.equal((await poll(s.json.pair_secret)).json.status, "pending");
  const cookie = await t.login();
  const look = () => t.call("GET", "/api/v1/pair/ZZZZZZZZ", { cookie, headers: ip("9.9.9.2") });
  assert.equal((await look()).status, 404);
  assert.equal((await look()).status, 404);
  assert.equal((await look()).status, 429);
  await t.close();
});

test("limiter keeps at most maxKeys keys, dropping the least recently used", () => {
  let now = 0;
  const l = new RateLimiter(() => now, 100);
  for (let i = 0; i < 1000; i++) l.take(`k${i}`, 5);
  for (let i = 0; i < 1000; i++) l.hit(`h${i}`, 5);
  assert.ok(l.size <= 200);
  // Buckets refill over the window and prune drops idle keys.
  const m = new RateLimiter(() => now);
  assert.equal(m.take("a", 2), 0);
  assert.equal(m.take("a", 2), 0);
  assert.equal(m.take("a", 2), 30_000);
  now += 30_000;
  assert.equal(m.take("a", 2), 0);
  now += 120_000;
  m.prune();
  assert.equal(m.size, 0);
});

test("upload concurrency cap answers 503 busy", async () => {
  const t = mk({ RCOMP_MAX_UPLOADS: "1" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  t.ctx.uploads.enter();
  const r = await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token) });
  assert.equal(r.status, 503);
  assert.equal(r.res.headers.get("retry-after"), "5");
  t.ctx.uploads.leave();
  assert.equal((await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token) })).status, 200);
  assert.equal(t.ctx.uploads.count(), 0);
  await t.close();
});

test("in flight cap", async () => {
  const g = new Gate(2);
  assert.ok(g.enter() && g.enter());
  assert.equal(g.enter(), false);
  g.leave();
  assert.ok(g.enter());
  assert.ok(new Gate(0).enter());
  let release!: () => void;
  const blocked = new Promise<void>((r) => (release = r));
  const fetchFn = (async () => {
    await blocked;
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  const t2 = mk({ RCOMP_MAX_INFLIGHT: "1", RCOMP_DISCORD_CLIENT_ID: "1", RCOMP_DISCORD_CLIENT_SECRET: "s" }, { fetch: fetchFn });
  const login = await t2.call("GET", "/auth/discord/login");
  const state = new URL(login.res.headers.get("location")!).searchParams.get("state");
  const cookies = login.res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const slow = t2.call("GET", `/auth/discord/callback?state=${state}&code=x`, { headers: { cookie: cookies } });
  await new Promise((r) => setTimeout(r, 20));
  const r = await t2.call("GET", "/api/v1/config");
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "busy");
  release();
  assert.equal((await slow).status, 502);
  assert.equal((await t2.call("GET", "/api/v1/config")).status, 200);
  await t2.close();
});

test("live sockets are capped per IP", async () => {
  const t = mk({ RCOMP_WS_PER_IP: "2" });
  const server = serve({ fetch: t.app.fetch, port: 0, hostname: "127.0.0.1" }) as Server;
  await new Promise((r) => (server.listening ? r(null) : server.once("listening", r)));
  const live = attachLive(server, t.ctx);
  const port = (server.address() as AddressInfo).port;
  const open = (cookie: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/games/example/live`, { headers: { cookie } });
      ws.on("open", () => resolve(ws));
      ws.on("unexpected-response", (_q, res) => reject(new Error(`status ${res.statusCode}`)));
      ws.on("error", reject);
    });
  try {
    const cookie = await t.login();
    await t.pair(cookie);
    const a = await open(cookie);
    const b = await open(cookie);
    await assert.rejects(open(cookie), /429/);
    await a.close();
    await new Promise((r) => a.once("close", r));
    await new Promise((r) => setTimeout(r, 30));
    const c = await open(cookie);
    await b.close();
    await c.close();
  } finally {
    live.close();
    server.close();
    await t.close();
  }
});

test("production startup checks", () => {
  const base = { NODE_ENV: "production", RCOMP_PUBLIC_URL: "https://x.example" };
  assert.deepEqual(productionProblems(loadConfig(base)), []);
  assert.deepEqual(productionProblems(loadConfig({ ...base, RCOMP_SESSION_SECRET: "a".repeat(40) })), []);
  assert.equal(productionProblems(loadConfig({ ...base, RCOMP_DEV_LOGIN: "1" })).length, 1);
  assert.equal(productionProblems(loadConfig({ ...base, RCOMP_SESSION_SECRET: "short" })).length, 1);
  assert.equal(productionProblems(loadConfig({ ...base, RCOMP_PUBLIC_URL: "http://x.example" })).length, 1);
  assert.deepEqual(productionProblems(loadConfig({ ...base, RCOMP_PUBLIC_URL: "http://x.example", RCOMP_ALLOW_HTTP: "1" })), []);
  assert.deepEqual(productionProblems(loadConfig({ RCOMP_DEV_LOGIN: "1" })), []);
  assert.match(describeLimits(loadConfig({})), /per IP 1200\/min/);
});

test("headers on authenticated JSON and https", async () => {
  const t = mk({ RCOMP_PUBLIC_URL: "https://x.example" });
  const r = await t.call("GET", "/api/v1/config");
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.match(r.res.headers.get("strict-transport-security") ?? "", /max-age=/);
  assert.equal(r.res.headers.get("referrer-policy"), "no-referrer");
  assert.match(r.res.headers.get("permissions-policy") ?? "", /camera=\(\)/);
  await t.close();
});
