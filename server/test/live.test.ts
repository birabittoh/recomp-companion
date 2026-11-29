import { test } from "node:test";
import assert from "node:assert/strict";
import { jpeg, mk, shotBody } from "./helpers.js";

test("presence, request/response round trip, and fast polling while watched", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const ping = (body: Record<string, unknown> = {}) => t.call("POST", "/api/v1/device/ping", { body: { device_token: token, ...body } });

  // Nobody is watching: slow heartbeat.
  let p = await ping({ playing: true });
  assert.equal(p.json.next_ping_in, 30);
  assert.equal(p.json.live, false);
  let g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.deepEqual([g.presence.online, g.presence.playing], [true, true]);
  assert.equal((await t.call("GET", "/api/v1/games", { cookie })).json.games[0].playing, true);

  // Viewing the game made the next ping fast.
  p = await ping();
  assert.equal(p.json.next_ping_in, 3);

  const rq = await t.call("POST", "/api/v1/games/example/requests", { cookie, body: { type: "location" } });
  assert.equal(rq.status, 200);
  const poll = () => t.call("GET", `/api/v1/games/example/requests/${rq.json.id}`, { cookie });
  assert.equal((await poll()).json.status, "pending");
  p = await ping();
  assert.equal(p.json.requests.length, 1);
  assert.equal(p.json.requests[0].type, "location");
  assert.equal((await poll()).json.status, "sent");
  assert.equal((await ping()).json.requests.length, 0);
  await ping({ responses: [{ id: rq.json.id, data: { map_id: "world", x: 1, y: 2 } }] });
  const done = (await poll()).json;
  assert.equal(done.status, "done");
  assert.deepEqual(done.data, { map_id: "world", x: 1, y: 2 });

  // Requests can also ride on sync.
  const r2 = await t.call("POST", "/api/v1/games/example/requests", { cookie, body: { type: "state", params: { a: 1 } } });
  const s = await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full: false } });
  assert.deepEqual(s.json.requests[0].params, { a: 1 });
  await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", responses: [{ id: r2.json.id, ok: false }] } });
  assert.equal((await t.call("GET", `/api/v1/games/example/requests/${r2.json.id}`, { cookie })).json.ok, false);

  // Expiry and offline detection.
  const r3 = await t.call("POST", "/api/v1/games/example/requests", { cookie, body: { type: "location" } });
  t.clock.t += 100_000;
  assert.equal((await t.call("GET", `/api/v1/games/example/requests/${r3.json.id}`, { cookie })).json.status, "expired");
  g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal(g.presence.online, false);
  assert.equal(g.presence.playing, false);
  assert.equal((await t.call("POST", "/api/v1/games/example/requests", { cookie, body: { type: "location" } })).status, 409);
  assert.equal((await t.call("POST", "/api/v1/games/example/requests", { cookie, body: { type: "Bad Type" } })).status, 400);
  t.close();
});

test("screenshot variant is stored and listed", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { variant: "no_ui" }, jpeg(64, 36)) });
  const s = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json.screenshots[0];
  assert.equal(s.variant, "no_ui");
  t.close();
});
