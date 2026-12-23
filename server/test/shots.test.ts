import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { jpeg, mk, shotBody } from "./helpers.js";

const upload = (t: ReturnType<typeof mk>, token: string, o: Record<string, unknown> = {}, img?: Buffer) =>
  t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, o, img) });
const blobFiles = (t: ReturnType<typeof mk>): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name));
  };
  walk(path.join(t.dir, "data", "blobs"));
  return out;
};

test("screenshot validation", async () => {
  const t = mk({ RCOMP_SHOT_MAX_BYTES: "2000" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  t.ctx.cfg.shotRatePerMin = 1000;
  const ok = await upload(t, token);
  assert.equal(ok.status, 200);
  assert.match(ok.json.id, /^s_/);
  assert.deepEqual(ok.json.evicted, []);
  assert.equal(blobFiles(t).length, 1);
  assert.match(blobFiles(t)[0].replaceAll(path.sep, "/"), /shots\/u_[0-9a-f]+\/example\/[^/]+\.jpg$/);

  assert.equal((await upload(t, token, {}, Buffer.from("not an image at all, definitely"))).status, 400);
  assert.equal((await upload(t, token, { width: 65 })).status, 400);
  assert.equal((await upload(t, token, { mime: "image/webp" })).status, 400);
  assert.equal((await upload(t, token, { kind: "weird" })).status, 400);
  assert.equal((await upload(t, token, { width: 1281, height: 10 }, jpeg(1281, 10))).status, 400);
  assert.equal((await upload(t, token, {}, jpeg(64, 36, 3000))).status, 413);
  assert.equal((await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { data: "A".repeat(400_000) }) })).status, 413);
  assert.equal(blobFiles(t).length, 1);
  await t.close();
});

test("webp dimensions are checked", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  const w = Buffer.alloc(40);
  w.write("RIFF", 0); w.writeUInt32LE(32, 4); w.write("WEBPVP8X", 8); w.writeUInt32LE(10, 16);
  w.writeUIntLE(99, 24, 3); w.writeUIntLE(49, 27, 3); // 100x50
  assert.equal((await upload(t, token, { mime: "image/webp", width: 100, height: 50 }, w)).status, 200);
  assert.equal((await upload(t, token, { mime: "image/webp", width: 100, height: 51 }, w)).status, 400);
  await t.close();
});

test("per-kind eviction deletes blobs in the same request", async () => {
  const t = mk({ RCOMP_SHOT_MAX_MANUAL: "3", RCOMP_SHOT_MAX_AUTO: "2" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  t.ctx.cfg.shotRatePerMin = 1000;
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) ids.push((await upload(t, token, { caption: `m${i}` }, jpeg(64, 36, i))).json.id);
  const auto = (await upload(t, token, { kind: "auto" })).json.id;
  assert.equal(blobFiles(t).length, 4);
  const r = await upload(t, token, { caption: "m3" }, jpeg(64, 36, 9));
  assert.deepEqual(r.json.evicted, [ids[0]]);
  assert.equal(blobFiles(t).length, 4);
  const list = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json.screenshots;
  assert.equal(list.length, 4);
  const q = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json.quota;
  assert.deepEqual([q.max_auto, q.max_manual, q.auto_used, q.manual_used, q.user_bytes_max], [2, 3, 1, 3, 16777216]);
  assert.ok(q.user_bytes > 0);
  assert.ok(list.some((s: any) => s.id === auto));
  assert.ok(!list.some((s: any) => s.id === ids[0]));
  assert.match(list[0].url, /^\/api\/v1\/screenshots\/s_[0-9a-f]+\/raw$/);

  const raw = await t.call("GET", list[0].url, { cookie });
  assert.equal(raw.status, 200);
  assert.equal(raw.res.headers.get("content-type"), "image/jpeg");
  assert.equal((await t.call("GET", list[0].url)).status, 401);
  const other = await t.login("mallory");
  assert.equal((await t.call("GET", list[0].url, { cookie: other })).status, 404);

  const sync = await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full: true } });
  assert.equal(sync.json.screenshots.manual_left, 0);
  assert.equal(sync.json.screenshots.auto_left, 1);

  assert.equal((await t.call("DELETE", `/api/v1/screenshots/${auto}`, { cookie })).status, 200);
  assert.equal(blobFiles(t).length, 3);
  await t.close();
});

test("user byte cap evicts oldest auto then manual", async () => {
  const t = mk({ RCOMP_SHOT_USER_BYTES: "1500" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  t.ctx.cfg.shotRatePerMin = 1000;
  const man = (await upload(t, token, { kind: "manual" }, jpeg(64, 36, 600))).json.id;
  const a1 = (await upload(t, token, { kind: "auto" }, jpeg(64, 36, 600))).json.id;
  const a2 = (await upload(t, token, { kind: "auto" }, jpeg(64, 36, 600))).json;
  assert.ok(a2.evicted.length >= 1);
  assert.equal(a2.evicted[0], a1);
  assert.ok(!a2.evicted.includes(man));
  const big = (await upload(t, token, { kind: "auto" }, jpeg(64, 36, 1000))).json;
  assert.ok(big.evicted.includes(man));
  const total = (await t.ctx.db.prepare("SELECT COALESCE(SUM(bytes),0) AS n FROM screenshots").get() as { n: number }).n;
  assert.ok(total <= 1500);
  assert.equal(blobFiles(t).length, (await t.ctx.db.prepare("SELECT COUNT(*) AS n FROM screenshots").get() as { n: number }).n);
  await t.close();
});

test("rate limit is 6 per minute per device", async () => {
  const t = mk({ RCOMP_SHOT_MAX_MANUAL: "50" });
  const { token } = await t.pair(await t.login());
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await upload(t, token)).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200, 429]);
  t.clock.t += 61_000;
  assert.equal((await upload(t, token)).status, 200);
  await t.close();
});

test("startup sweeper removes orphan blobs and rows without blobs", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  const id = (await upload(t, token)).json.id;
  const files = blobFiles(t);
  const orphan = path.join(path.dirname(files[0]), "orphan.jpg");
  fs.writeFileSync(orphan, "x");
  const { sweepOrphans } = await import("../src/shots.js");
  assert.deepEqual(await sweepOrphans(t.ctx), { blobs: 1, rows: 0 });
  assert.ok(!fs.existsSync(orphan));
  fs.rmSync(files[0]);
  assert.deepEqual(await sweepOrphans(t.ctx), { blobs: 0, rows: 1 });
  assert.equal(await t.ctx.db.prepare("SELECT 1 FROM screenshots WHERE id = ?").get(id), undefined);
  await t.close();
});

test("deleting the account removes everything including blobs", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await upload(t, token);
  assert.equal(blobFiles(t).length, 1);
  assert.equal((await t.call("DELETE", "/api/v1/me", { cookie })).status, 200);
  assert.equal(blobFiles(t).length, 0);
  for (const tbl of ["users", "devices", "screenshots", "sessions", "game_state"]) {
    assert.equal((await t.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get() as { n: number }).n, 0, tbl);
  }
  assert.equal((await t.call("GET", "/api/v1/me", { cookie })).status, 401);
  assert.equal((await upload(t, token)).json.error, "unpaired");
  await t.close();
});

const png = (w: number, h: number, pad = 0): Buffer => {
  const b = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

test("a UI layer is one shot with two blobs", async () => {
  const t = mk({ RCOMP_SHOT_MAX_UI_BYTES: "500" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  t.ctx.cfg.shotRatePerMin = 1000;
  const ui = { ui_mime: "image/png", ui_data: png(64, 36).toString("base64") };
  const r = await upload(t, token, ui);
  assert.equal(r.status, 200);
  const files = blobFiles(t);
  assert.equal(files.length, 2);
  assert.ok(files.some((f) => /\.ui\.png$/.test(f)));

  assert.equal((await upload(t, token, { ...ui, ui_mime: "image/jpeg" })).status, 400);
  assert.equal((await upload(t, token, { ui_mime: "image/png", ui_data: png(65, 36).toString("base64") })).status, 400);
  assert.equal((await upload(t, token, { ui_mime: "image/png", ui_data: png(64, 36, 600).toString("base64") })).status, 413);
  assert.equal((await upload(t, token)).status, 200);
  assert.equal(blobFiles(t).length, 3);

  const body = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json;
  const shot = body.screenshots.find((s: any) => s.id === r.json.id);
  const plain = body.screenshots.find((s: any) => s.id !== r.json.id);
  assert.equal(body.screenshots.length, 2);
  assert.equal(body.quota.manual_used, 2);
  assert.equal(shot.has_ui, true);
  assert.equal(shot.ui_url, `/api/v1/screenshots/${shot.id}/raw?layer=ui`);
  assert.equal(plain.has_ui, false);
  assert.equal(plain.ui_url, undefined);
  const total = (await t.ctx.db.prepare("SELECT SUM(bytes + ui_bytes) AS n FROM screenshots").get() as { n: number }).n;
  assert.equal(body.quota.user_bytes, total);
  assert.equal(shot.bytes, jpegLen() + 33);

  const layer = await t.call("GET", shot.ui_url, { cookie });
  assert.equal(layer.status, 200);
  assert.equal(layer.res.headers.get("content-type"), "image/png");
  assert.equal((await t.call("GET", shot.url, { cookie })).res.headers.get("content-type"), "image/jpeg");
  assert.equal((await t.call("GET", `/api/v1/screenshots/${plain.id}/raw?layer=ui`, { cookie })).status, 404);

  const { sweepOrphans } = await import("../src/shots.js");
  assert.deepEqual(await sweepOrphans(t.ctx), { blobs: 0, rows: 0 });

  assert.equal((await t.call("DELETE", `/api/v1/screenshots/${shot.id}`, { cookie })).status, 200);
  assert.equal(blobFiles(t).length, 1);
  await t.close();
});

const jpegLen = (): number => jpeg(64, 36).length;
