import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";
import { S3BlobStore } from "../src/blob.js";
import { jpeg, mk, shotBody } from "./helpers.js";

test("spoilers: query param, stored preference, secrets keep their flag", async () => {
  const t = mk();
  const cookie = await t.login();
  const me = await t.call("GET", "/api/v1/me", { cookie });
  assert.deepEqual(me.json.settings, { spoilers: false, share_stats: true });
  const { token } = await t.pair(cookie);
  await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full: true } });

  const find = (g: any, id: string) => g.catalogue.achievements.find((a: any) => a.id === id);
  let g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  const stub = find(g, "4");
  assert.equal(stub.title, "Secret");
  assert.equal(stub.description, undefined);
  assert.deepEqual(Object.keys(stub).filter((k) => !["id", "secret", "title", "category", "order", "source", "gamerscore"].includes(k)), []);
  g = (await t.call("GET", "/api/v1/games/example?spoilers=1", { cookie })).json;
  assert.equal(find(g, "4").title, "The End");
  assert.equal(find(g, "4").secret, true);

  const p = await t.call("PATCH", "/api/v1/me", { cookie, body: { settings: { spoilers: true } } });
  assert.deepEqual(p.json.settings, { spoilers: true, share_stats: true });
  assert.equal((await t.call("GET", "/api/v1/me", { cookie })).json.settings.spoilers, true);
  g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal(find(g, "4").title, "The End");
  g = (await t.call("GET", "/api/v1/games/example?spoilers=0", { cookie })).json;
  assert.equal(find(g, "4").title, "Secret");
  assert.equal((await t.call("PATCH", "/api/v1/me", { cookie, body: { settings: { spoilers: "yes" } } })).status, 400);
  await t.close();
});

test("label-only location with an empty map_id", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const r = await t.call("POST", "/api/v1/device/sync", {
    body: { device_token: token, game_id: "example", full: true, state: { location: { map_id: "", label: "Harbor Town" } } },
  });
  assert.equal(r.status, 200);
  const g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal(g.state.location.map_id, "");
  assert.equal(g.state.location.label, "Harbor Town");
  const bad = await t.call("POST", "/api/v1/device/sync", {
    body: { device_token: token, game_id: "example", state: { location: { map_id: "world" } } },
  });
  assert.equal(bad.status, 400);
  await t.close();
});

test("location heading is stored, returned and validated", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const sync = (location: unknown) =>
    t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", state: { location } } });
  assert.equal((await sync({ map_id: "world", x: 1, y: 2, heading: 1.25 })).status, 200);
  let g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal(g.state.location.heading, 1.25);
  assert.equal((await sync({ map_id: "world", x: 3, y: 2 })).status, 200);
  g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal("heading" in g.state.location, false);
  assert.equal((await sync({ map_id: "world", x: 1, y: 2, heading: "north" })).status, 400);
  assert.equal((await sync({ map_id: "world", x: 1, y: 2, heading: null })).status, 400);
  await t.close();
});

test("raw screenshot route sets ETag and private cache headers", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, {}, jpeg(64, 36)) });
  const url = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json.screenshots[0].url;
  const r = await t.call("GET", url, { cookie });
  assert.equal(r.res.headers.get("cache-control"), "private, max-age=86400");
  const etag = r.res.headers.get("etag")!;
  assert.ok(etag);
  const again = await t.call("GET", url, { cookie, headers: { "if-none-match": etag } });
  assert.equal(again.status, 304);
  await t.close();
});

test("S3 proxy mode hides presigned URLs; path-style presign works for internal S3", async () => {
  const base = { RCOMP_S3_BUCKET: "shots", RCOMP_S3_ENDPOINT: "http://rustfs:9000", RCOMP_S3_FORCE_PATH_STYLE: "1", RCOMP_S3_ACCESS_KEY: "k", RCOMP_S3_SECRET_KEY: "s" };
  const proxied = new S3BlobStore(loadConfig(base));
  assert.equal(await proxied.signedGetUrl("shots/u_1/g/a.jpg"), null);
  const pre = new S3BlobStore(loadConfig({ ...base, RCOMP_S3_PROXY: "0" }));
  const url = new URL((await pre.signedGetUrl("shots/u_1/g/a.jpg"))!);
  assert.equal(url.origin, "http://rustfs:9000");
  assert.equal(url.pathname, "/shots/shots/u_1/g/a.jpg");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
  assert.equal(loadConfig(base).s3CreateBucket, false);
  assert.equal(loadConfig({ ...base, RCOMP_S3_CREATE_BUCKET: "1" }).s3CreateBucket, true);
});
