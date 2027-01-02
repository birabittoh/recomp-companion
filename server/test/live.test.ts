import { test } from "node:test";
import assert from "node:assert/strict";
import { jpeg, mk, shotBody } from "./helpers.js";

test("the server's time, for a game and its viewers to count by", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  const { now } = (await t.call("GET", "/api/v1/time")).json;
  assert.ok(Number.isInteger(now) && now > 1e12);
  const p = (await t.call("POST", "/api/v1/device/ping", { body: { device_token: token } })).json;
  const s = (await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full: false } })).json;
  for (const r of [p, s]) assert.ok(r.now >= now && r.now < now + 60_000);
});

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
  await t.close();
});

test("screenshot variant is stored and listed", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { variant: "no_ui" }, jpeg(64, 36)) });
  const s = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json.screenshots[0];
  assert.equal(s.variant, "no_ui");
  await t.close();
});

test("actors are validated, capped, stored and replaced by the next sample", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const post = (body: Record<string, unknown>) => t.call("POST", "/api/v1/device/live", { body: { device_token: token, ...body } });
  const loc = async () => (await t.call("GET", "/api/v1/games/example", { cookie })).json.state.location;

  const actors = [{ id: "7", x: 1, y: 2, heading: 0.5, kind: "enemy" }, { id: "8", x: 3, y: 4, label: "Slime" }];
  assert.equal((await post({ map_id: "w", x: 0, y: 0, actors })).status, 200);
  assert.deepEqual((await loc()).actors, actors);

  const many = Array.from({ length: 100 }, (_, i) => ({ id: String(i), x: i, y: i }));
  await post({ map_id: "w", x: 0, y: 0, actors: many });
  assert.equal((await loc()).actors.length, 96);

  for (const bad of [{ id: "", x: 1, y: 1 }, { id: "a", x: "1", y: 1 }, { id: "a", x: 1, y: null }, { id: "x".repeat(33), x: 1, y: 1 }, { id: "a", x: 1, y: 1, heading: "n" }, 5]) {
    assert.equal((await post({ map_id: "w", x: 0, y: 0, actors: [bad] })).status, 400);
  }
  assert.equal((await post({ map_id: "w", x: 0, y: 0, actors: "no" })).status, 400);

  await post({ map_id: "w", x: 5, y: 5, actors: [] });
  assert.deepEqual((await loc()).actors, []);
  await post({ map_id: "w", x: 5, y: 5 });
  assert.equal((await loc()).actors, undefined);

  // The normal sync carries them too, and a label-only location drops them.
  const sync = (location: unknown) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", state: { location } } });
  assert.equal((await sync({ map_id: "w", x: 1, y: 1, actors })).status, 200);
  assert.deepEqual((await loc()).actors, actors);
  assert.equal((await sync({ map_id: "", label: "Menu", actors })).status, 200);
  assert.equal((await loc()).actors, undefined);
});

test("flags are validated, stored and returned in the game state", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const sync = (flags: unknown) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", state: { flags } } });
  const bits = Buffer.from([0x05, 0x80]).toString("base64");
  assert.equal((await sync({ first: 512, bits })).status, 200);
  assert.deepEqual((await t.call("GET", "/api/v1/games/example", { cookie })).json.state.flags, { first: 512, bits });
  const again = await t.call("POST", "/api/v1/device/state", { body: { device_token: token } });
  assert.deepEqual(again.json.state.flags, { first: 512, bits });

  for (const bad of [{ first: -1, bits }, { first: 1.5, bits }, { first: 0, bits: "!!!!" }, { first: 0, bits: 7 }, { first: 0, bits: "abc" }, "x"]) {
    assert.equal((await sync(bad)).status, 400);
  }
  assert.equal((await sync({ first: 0, bits: Buffer.alloc(4097).toString("base64") })).status, 413);
  assert.equal((await sync({ first: 0, bits: Buffer.alloc(4096).toString("base64") })).status, 200);
  assert.equal((await sync(null)).status, 200);
  assert.equal((await t.call("GET", "/api/v1/games/example", { cookie })).json.state.flags, undefined);
});
