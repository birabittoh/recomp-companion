import { test } from "node:test";
import assert from "node:assert/strict";
import { mk } from "./helpers.js";

const URL_ = "http://localhost:8787/games/auth";

test("a public URL with a path mounts the app there", async () => {
  const t = mk({ RCOMP_PUBLIC_URL: URL_ });
  // Under the base, and without it for a device that knows an older address.
  assert.equal((await t.call("GET", "/games/auth/api/v1/config")).status, 200);
  assert.equal((await t.call("GET", "/api/v1/config")).status, 200);
  assert.equal((await t.call("GET", "/games/auth/packs/auth/pack.json")).status, 200);

  const login = await t.call("GET", "/games/auth/auth/dev/login?name=bob");
  assert.equal(login.res.headers.get("location"), "/games/auth");
  assert.match(login.res.headers.getSetCookie()[0], /Path=\/games\/auth(;|$)/);

  const out = await t.call("GET", "/settings?x=1");
  assert.equal(out.status, 302);
  assert.equal(out.res.headers.get("location"), "/games/auth/settings?x=1");
  assert.equal((await t.call("GET", "/")).res.headers.get("location"), "/games/auth");

  const sw = await t.app.request("/sw.js");
  assert.equal(sw.status, 200);
  assert.match(await sw.text(), /unregister/);
  await t.close();
});

test("devices get a pairing link under the base", async () => {
  const t = mk({ RCOMP_PUBLIC_URL: URL_ });
  const r = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: "auth", game_version: "1", platform: "win", device_name: "pc", install_id: "i-1234567890" } });
  assert.ok(r.json.pair_url.startsWith(`${URL_}/pair?code=`), JSON.stringify(r.json));
  await t.close();
});
