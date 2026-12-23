import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { mk } from "./helpers.js";
import { attachLive } from "./../src/ws.js";

const open = (port: number, game: string, headers: Record<string, string>) =>
  new Promise<{ ws: WebSocket; msgs: any[]; next: () => Promise<any> }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/games/${game}/live`, { headers });
    const msgs: any[] = [];
    const waiters: ((m: any) => void)[] = [];
    ws.on("message", (d) => {
      const m = JSON.parse(String(d));
      const w = waiters.shift();
      if (w) w(m);
      else msgs.push(m);
    });
    const next = () => new Promise<any>((r) => (msgs.length ? r(msgs.shift()) : waiters.push(r)));
    ws.on("open", () => resolve({ ws, msgs, next }));
    ws.on("unexpected-response", (_q, res) => reject(new Error(`status ${res.statusCode}`)));
    ws.on("error", reject);
  });

test("live POST updates the location, reports watching, and fans out to sockets", async () => {
  const t = mk();
  const server = serve({ fetch: t.app.fetch, port: 0, hostname: "127.0.0.1" }) as Server;
  await new Promise((r) => (server.listening ? r(null) : server.once("listening", r)));
  const live = attachLive(server, t.ctx);
  const port = (server.address() as AddressInfo).port;
  try {
    const cookie = await t.login();
    const { token } = await t.pair(cookie);
    const post = (body: Record<string, unknown>) => t.call("POST", "/api/v1/device/live", { body: { device_token: token, ...body } });

    // Nobody watching yet: still stored, response says so.
    let r = await post({ map_id: "world", x: 1, y: 2, heading: 0.5 });
    assert.equal(r.status, 200);
    assert.equal(r.json.watching, false);
    const g0 = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
    assert.deepEqual(g0.state.location, { map_id: "world", x: 1, y: 2, heading: 0.5, updated_at: g0.state.location.updated_at });
    t.ctx.watch.clear();

    // Auth: missing or foreign cookie, bad origin, unknown game.
    await assert.rejects(open(port, "example", {}), /401/);
    await assert.rejects(open(port, "example", { cookie, origin: "http://evil.example" }), /403/);
    await assert.rejects(open(port, "nope", { cookie }), /404/);
    const other = await t.login("bob");
    await assert.rejects(open(port, "example", { cookie: other }), /404/);

    const a = await open(port, "example", { cookie, origin: "http://localhost:8787" });
    const first = await a.next();
    assert.equal(first.type, "location");
    assert.equal(first.location.x, 1);
    r = await post({ map_id: "world", x: 3, y: 4, heading: 1, label: "Here" });
    assert.equal(r.json.watching, true);
    const m = await a.next();
    assert.deepEqual([m.location.x, m.location.y, m.location.heading, m.location.label], [3, 4, 1, "Here"]);

    // Ping carries the hint too, and the sync-persisted state sees the live location.
    const p = await t.call("POST", "/api/v1/device/ping", { body: { device_token: token } });
    assert.equal(p.json.watching, true);
    const g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
    assert.equal(g.state.location.x, 3);

    // A small blob goes to the sockets as it changes, and speeds the device up for a minute.
    const sync = (blobs: Record<string, string | null>) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", state: { blobs } } });
    const data = Buffer.from([1, 2, 3]).toString("base64");
    assert.equal((await sync({ battle: data })).json.next_ping_in, 1);
    const b = await a.next();
    assert.equal(b.type, "blobs");
    assert.equal(b.blobs.battle.data, data);
    const seen = (await t.call("GET", "/api/v1/games/example", { cookie })).json.state.blobs.battle;
    assert.deepEqual({ ...seen, data }, b.blobs.battle);
    // Unchanged, or large: nothing is sent; the next message is the removal.
    await sync({ battle: data });
    await sync({ save: Buffer.alloc(5000).toString("base64") });
    await sync({ battle: null });
    assert.deepEqual(await a.next(), { type: "blobs", blobs: { battle: null } });
    t.clock.t += 61_000;
    await t.call("GET", "/api/v1/games/example", { cookie });
    assert.equal((await sync({})).json.next_ping_in, 3);

    // Validation and rate limit.
    assert.equal((await post({ map_id: "world", x: "a", y: 0 })).status, 400);
    assert.equal((await t.call("POST", "/api/v1/device/live", { body: { map_id: "w", x: 1, y: 1 } })).status, 401);
    let limited = 0;
    for (let i = 0; i < 30; i++) if ((await post({ map_id: "world", x: i, y: 0 })).status === 429) limited++;
    assert.ok(limited > 0);

    // Closing the socket ends the watching state (after the REST grace window).
    a.ws.close();
    await new Promise((res) => a.ws.on("close", res));
    await new Promise((res) => setTimeout(res, 20));
    t.ctx.watch.clear();
    t.clock.t += 10_000;
    assert.equal((await post({ map_id: "world", x: 9, y: 9 })).json.watching, false);
  } finally {
    live.close();
    server.closeAllConnections();
    server.close();
    await t.close();
  }
});
