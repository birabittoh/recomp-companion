import { test } from "node:test";
import assert from "node:assert/strict";
import { mk } from "./helpers.js";

test("pairing happy path, token only once, dash and case tolerant", async () => {
  const t = mk();
  const cookie = await t.login();
  const s = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example", device_name: "PC", platform: "win-amd64" } });
  assert.equal(s.status, 200);
  assert.match(s.json.pair_code, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(s.json.pair_secret.length, 64);
  assert.equal(s.json.pair_url, `http://localhost:8787/pair?code=${s.json.pair_code}`);
  assert.equal(s.json.expires_in, 600);

  const pend = await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: s.json.pair_code, pair_secret: s.json.pair_secret } });
  assert.equal(pend.json.status, "pending");

  const code = s.json.pair_code as string;
  const dashed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
  const info = await t.call("GET", `/api/v1/pair/${dashed}`, { cookie });
  assert.equal(info.json.game_title, "Example Game");
  assert.equal(info.json.device_name, "PC");
  assert.equal((await t.call("GET", `/api/v1/pair/${dashed}`)).status, 401);

  const cl = await t.call("POST", "/api/v1/pair/claim", { cookie, body: { pair_code: dashed } });
  assert.equal(cl.status, 200);

  const bad = await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: code, pair_secret: "0".repeat(64) } });
  assert.equal(bad.status, 403);

  const ok = await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: dashed, pair_secret: s.json.pair_secret } });
  assert.equal(ok.json.status, "claimed");
  assert.ok(ok.json.device_token.length >= 43);
  assert.equal(ok.json.user.name, "alice");

  const again = await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: code, pair_secret: s.json.pair_secret } });
  assert.equal(again.json.status, "expired");
  assert.equal(again.json.device_token, undefined);

  // Only the hash is stored.
  const rows = await t.ctx.db.prepare("SELECT token_hash FROM devices").all() as { token_hash: string }[];
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, ok.json.device_token);
  assert.equal(rows[0].token_hash.length, 64);
  await t.close();
});

test("pair expiry and double claim", async () => {
  const t = mk();
  const a = await t.login("a");
  const b = await t.login("b");
  const s = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example" } });
  const code = s.json.pair_code;
  assert.equal((await t.call("POST", "/api/v1/pair/claim", { cookie: a, body: { pair_code: code } })).status, 200);
  const dbl = await t.call("POST", "/api/v1/pair/claim", { cookie: b, body: { pair_code: code } });
  assert.equal(dbl.status, 409);
  assert.equal(dbl.json.error, "already_claimed");

  const s2 = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example" } });
  t.clock.t += 601_000;
  const late = await t.call("POST", "/api/v1/pair/claim", { cookie: a, body: { pair_code: s2.json.pair_code } });
  assert.equal(late.status, 404);
  const poll = await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: s2.json.pair_code, pair_secret: s2.json.pair_secret } });
  assert.equal(poll.json.status, "expired");
  await t.close();
});

test("pair/start validates input and is rate limited per IP", async () => {
  const t = mk({ RCOMP_TRUST_PROXY: "1" });
  assert.equal((await t.call("POST", "/api/v1/device/pair/start", { body: {} })).status, 400);
  const h = { "x-forwarded-for": "9.9.9.9" };
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example" }, headers: h })).status;
  assert.equal(last, 429);
  const other = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example" }, headers: { "x-forwarded-for": "8.8.8.8" } });
  assert.equal(other.status, 200);
  await t.close();
});

test("a paired device can be renamed by its owner only", async () => {
  const t = mk();
  const cookie = await t.login();
  const s = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "example", device_name: "localhost" } });
  await t.call("POST", "/api/v1/pair/claim", { cookie, body: { pair_code: s.json.pair_code } });
  await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: s.json.pair_code, pair_secret: s.json.pair_secret } });
  const id = (await t.call("GET", "/api/v1/devices", { cookie })).json.devices[0].id;
  assert.equal((await t.call("PATCH", `/api/v1/devices/${id}`, { cookie, body: { name: "  " } })).status, 400);
  assert.equal((await t.call("PATCH", `/api/v1/devices/${id}`, { body: { name: "x" } })).status, 401);
  assert.equal((await t.call("PATCH", `/api/v1/devices/nope`, { cookie, body: { name: "x" } })).status, 404);
  assert.equal((await t.call("PATCH", `/api/v1/devices/${id}`, { cookie, body: { name: " Phone " } })).json.name, "Phone");
  assert.equal((await t.call("GET", "/api/v1/devices", { cookie })).json.devices[0].name, "Phone");
  await t.close();
});

test("unpair from device and from web gives 401 unpaired", async () => {
  const t = mk();
  const cookie = await t.login();
  const d1 = await t.pair(cookie);
  const un = await t.call("POST", "/api/v1/device/unpair", { body: { device_token: d1.token } });
  assert.equal(un.status, 200);
  const r = await t.call("POST", "/api/v1/device/sync", { body: { device_token: d1.token, game_id: "example", full: true } });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, "unpaired");

  const d2 = await t.pair(cookie);
  const list = await t.call("GET", "/api/v1/devices", { cookie });
  assert.equal(list.json.devices.length, 1);
  assert.equal((await t.call("DELETE", `/api/v1/devices/${list.json.devices[0].id}`, { cookie })).status, 200);
  const r2 = await t.call("POST", "/api/v1/device/sync", { headers: { authorization: `Bearer ${d2.token}` }, body: { game_id: "example", full: true } });
  assert.equal(r2.status, 401);
  assert.equal(r2.json.error, "unpaired");
  assert.equal((await t.call("POST", "/api/v1/device/sync", { body: { game_id: "example" } })).status, 401);
  await t.close();
});
