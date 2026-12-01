import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validatePack } from "../src/packs.js";
import { jpeg, mk } from "./helpers.js";

type T = ReturnType<typeof mk>;
const sync = (t: T, token: string, state: unknown, full = false) =>
  t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full, state } });
const photo = (key: string, o: Record<string, unknown> = {}) => ({ key, score: 0.5, grade: 1, develop: 0.4, taken_at: 1_700_000_000, ...o });
const put = (t: T, token: string, key: string, img = jpeg(64, 48), o: Record<string, unknown> = {}) =>
  t.call("POST", "/api/v1/device/album_image", {
    body: { device_token: token, key, mime: "image/jpeg", width: 64, height: 48, data: img.toString("base64"), ...o },
  });
const blobFiles = (t: T): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name));
  };
  walk(path.join(t.dir, "data", "blobs", "album"));
  return out;
};
const album = async (t: T, cookie: string) => (await t.call("GET", "/api/v1/games/example", { cookie })).json.state.album;

test("album state replaces wholesale, null clears, absent keeps, numbers are clamped", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  let r = await sync(t, token, { album: [photo("p1"), photo("p2", { score: 7, develop: -3, grade: 400 }), photo("p1", { score: 0.1 })] });
  assert.equal(r.status, 200);
  let a = await album(t, cookie);
  assert.equal(a.length, 2);
  assert.deepEqual(a.map((e: any) => e.key), ["p1", "p2"]);
  assert.deepEqual([a[1].score, a[1].develop, a[1].grade], [1, 0, 99]);
  assert.equal(a[0].score, 0.5);
  assert.equal(a[0].image, undefined);

  await sync(t, token, { stats: { steps: 1 } });
  assert.equal((await album(t, cookie)).length, 2);
  await sync(t, token, { album: [photo("p3")] });
  assert.deepEqual((await album(t, cookie)).map((e: any) => e.key), ["p3"]);
  await sync(t, token, { album: null });
  assert.equal(await album(t, cookie), undefined);
  await sync(t, token, { album: [photo("p3")] });
  await sync(t, token, { stats: { steps: 2 } }, true);
  assert.equal(await album(t, cookie), undefined);
  t.close();
});

test("album limits and shape", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  const many = Array.from({ length: 65 }, (_, i) => photo(`p${i}`));
  assert.equal((await sync(t, token, { album: many })).status, 413);
  assert.equal((await sync(t, token, { album: many.slice(0, 64) })).status, 200);
  assert.equal((await sync(t, token, { album: {} })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("Bad Key")] })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("p1", { score: "x" })] })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("p1", { develop: null })] })).status, 400);
  assert.equal((await sync(t, token, { album: ["p1"] })).status, 400);
  t.close();
});

test("latest synced device wins the album", async () => {
  const t = mk();
  const cookie = await t.login();
  const a = await t.pair(cookie);
  const b = await t.pair(cookie);
  await sync(t, a.token, { album: [photo("a1")] });
  t.clock.t += 5000;
  await sync(t, b.token, { album: [photo("b1"), photo("b2")] });
  assert.deepEqual((await album(t, cookie)).map((e: any) => e.key), ["b1", "b2"]);
  t.clock.t += 5000;
  await sync(t, a.token, { album: [photo("a1")] });
  assert.deepEqual((await album(t, cookie)).map((e: any) => e.key), ["a1"]);
  t.close();
});

test("sync lists keys without a picture, an upload fills them and shows in the game reply", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  let r = await sync(t, token, { album: [photo("p1"), photo("p2")] });
  assert.deepEqual(r.json.album, { missing: ["p1", "p2"] });
  const up = await put(t, token, "p1");
  assert.equal(up.status, 200);
  assert.match(up.json.id, /^a_/);
  assert.equal(blobFiles(t).length, 1);
  assert.match(blobFiles(t)[0], /album[\\/]u_[0-9a-f]+[\\/]example[\\/][^\\/]+\.jpg$/);
  r = await sync(t, token, { stats: { steps: 3 } });
  assert.deepEqual(r.json.album, { missing: ["p2"] });
  await put(t, token, "p2");
  r = await sync(t, token, { stats: { steps: 4 } });
  assert.equal(r.json.album, undefined);

  const a = await album(t, cookie);
  assert.match(a[0].image, /^\/api\/v1\/games\/example\/album\/p1\/raw\?v=a_[0-9a-f]+$/);
  const raw = await t.call("GET", a[0].image, { cookie });
  assert.equal(raw.status, 200);
  assert.equal(raw.res.headers.get("content-type"), "image/jpeg");
  assert.match(raw.res.headers.get("cache-control") ?? "", /immutable/);
  const plain = await t.call("GET", "/api/v1/games/example/album/p1/raw", { cookie });
  assert.equal(plain.res.headers.get("cache-control"), "private, no-cache");
  assert.equal((await t.call("GET", a[0].image)).status, 401);
  assert.equal((await t.call("GET", a[0].image, { cookie: await t.login("mallory") })).status, 404);
  assert.equal((await t.call("GET", "/api/v1/games/example/album/nope/raw", { cookie })).status, 404);
  const etag = raw.res.headers.get("etag")!;
  const again = await t.call("GET", a[0].image, { cookie, headers: { "if-none-match": etag } });
  assert.equal(again.status, 304);
  const dl = await t.call("GET", `${a[0].image}&download=1`, { cookie });
  assert.match(dl.res.headers.get("content-disposition") ?? "", /attachment; filename="example-album-p1\.jpg"/);

  // A new picture for the same key replaces the old one and changes the URL.
  const first = a[0].image;
  const rep = await put(t, token, "p1", jpeg(64, 48, 10));
  assert.equal(rep.status, 200);
  assert.equal(blobFiles(t).length, 2);
  const b = await album(t, cookie);
  assert.notEqual(b[0].image, first);
  t.close();
});

test("album image validation", async () => {
  const t = mk({ RCOMP_SHOT_MAX_BYTES: "2000" });
  const { token } = await t.pair(await t.login());
  t.ctx.cfg.albumRatePerMin = 1000;
  assert.equal((await put(t, token, "p1")).status, 200);
  assert.equal((await put(t, token, "Bad Key")).status, 400);
  assert.equal((await put(t, token, "p2", Buffer.from("not an image at all, definitely"))).status, 400);
  assert.equal((await put(t, token, "p2", jpeg(64, 48), { width: 65 })).status, 400);
  assert.equal((await put(t, token, "p2", jpeg(64, 48), { mime: "image/webp" })).status, 400);
  assert.equal((await put(t, token, "p2", jpeg(1281, 10), { width: 1281, height: 10 })).status, 400);
  assert.equal((await put(t, token, "p2", jpeg(64, 48, 3000))).status, 413);
  assert.equal((await t.call("POST", "/api/v1/device/album_image", { body: { device_token: token, key: "p2", mime: "image/jpeg", width: 64, height: 48, data: "A".repeat(400_000) } })).status, 413);
  assert.equal((await t.call("POST", "/api/v1/device/album_image", { body: { key: "p2" } })).status, 401);
  assert.equal(blobFiles(t).length, 1);
  t.close();
});

test("album image rate limit", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  t.ctx.cfg.albumRatePerMin = 2;
  assert.equal((await put(t, token, "p1")).status, 200);
  assert.equal((await put(t, token, "p2")).status, 200);
  assert.equal((await put(t, token, "p3")).status, 429);
  t.close();
});

test("over the cap, pictures outside the album go first, then the oldest", async () => {
  const t = mk({ RCOMP_ALBUM_MAX_IMAGES: "3" });
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  t.ctx.cfg.albumRatePerMin = 1000;
  await sync(t, token, { album: [photo("a"), photo("b"), photo("c")] });
  for (const k of ["a", "b", "c"]) await put(t, token, k);
  assert.equal(blobFiles(t).length, 3);
  // The album changes: "a" and "b" are gone, "d" and "e" are new.
  await sync(t, token, { album: [photo("c"), photo("d"), photo("e")] });
  const d = await put(t, token, "d");
  assert.deepEqual(d.json.evicted, ["a"]);
  const e = await put(t, token, "e");
  assert.deepEqual(e.json.evicted, ["b"]);
  assert.equal(blobFiles(t).length, 3);
  // An album longer than the cap only asks for its first entries.
  const r = await sync(t, token, { album: [photo("c"), photo("d"), photo("e"), photo("f")] });
  assert.equal(r.json.album, undefined);
  // Nothing is outside the album now, so the oldest of the others is evicted.
  await sync(t, token, { album: [photo("c"), photo("d"), photo("e")] });
  const f = await put(t, token, "f");
  assert.deepEqual(f.json.evicted, ["c"]);
  assert.equal(blobFiles(t).length, 3);
  t.close();
});

test("deleting the account removes album blobs and rows", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await put(t, token, "p1");
  assert.equal(blobFiles(t).length, 1);
  assert.equal((await t.call("DELETE", "/api/v1/me", { cookie })).status, 200);
  assert.equal(blobFiles(t).length, 0);
  assert.equal((t.ctx.db.prepare("SELECT COUNT(*) AS n FROM album_images").get() as { n: number }).n, 0);
  t.close();
});

test("sweeper removes orphan album blobs and rows without blobs", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  await put(t, token, "p1");
  await put(t, token, "p2");
  const { sweepAlbumOrphans } = await import("../src/album.js");
  assert.deepEqual(await sweepAlbumOrphans(t.ctx), { blobs: 0, rows: 0 });
  await t.ctx.blobs.put("album/u_x/example/orphan.jpg", Buffer.from("x"), "image/jpeg");
  assert.deepEqual(await sweepAlbumOrphans(t.ctx), { blobs: 1, rows: 0 });
  fs.rmSync(blobFiles(t)[0]);
  assert.deepEqual(await sweepAlbumOrphans(t.ctx), { blobs: 0, rows: 1 });
  assert.equal(blobFiles(t).length, 1);
  t.close();
});

test("pack album block is validated and its icons become pack URLs", async () => {
  const base = { schema: 1, id: "p", title: "P" };
  const ok = (album: unknown) => validatePack({ ...base, album }, "p").errors;
  assert.deepEqual(ok({ title: "Photo album", grades: [{ id: 0, name: "Best", icon: "a/0.png" }, { id: 1, name: "Good" }] }), []);
  assert.deepEqual(ok({}), []);
  assert.ok(ok("x").length);
  assert.ok(ok({ title: 5 }).length);
  assert.ok(ok({ grades: {} }).length);
  assert.ok(ok({ grades: [{ id: 0, name: "A" }, { id: 0, name: "B" }] }).length);
  assert.ok(ok({ grades: [{ id: -1, name: "A" }] }).length);
  assert.ok(ok({ grades: [{ id: 0, name: "" }] }).length);
  assert.ok(ok({ grades: [{ id: 0, name: "A", icon: "../x.png" }] }).length);

  const { albumOut } = await import("../src/packs.js");
  assert.deepEqual(albumOut("g", { title: "T", grades: [{ id: 0, name: "A", icon: "a/0.png" }, { id: 1, name: "B" }] }), {
    title: "T", grades: [{ id: 0, name: "A", icon: "/packs/g/a/0.png" }, { id: 1, name: "B" }],
  });
  assert.equal(albumOut("g", undefined), null);
});
