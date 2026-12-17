import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validatePack } from "../src/packs.js";
import { jpeg, mk } from "./helpers.js";

type T = ReturnType<typeof mk>;
const sync = (t: T, token: string, state: unknown, full = false) =>
  t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full, state } });
const photo = (key: string, fields: Record<string, unknown> = {}) => ({ key, taken_at: 1_700_000_000, fields: { quality: 0.5, rank: 1, ...fields } });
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

test("album state replaces wholesale, null clears, absent keeps, fields pass through", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  let r = await sync(t, token, { album: [photo("p1"), photo("p2", { quality: 7, fade: -3 }), photo("p1", { quality: 0.1 })] });
  assert.equal(r.status, 200);
  let a = await album(t, cookie);
  assert.equal(a.length, 2);
  assert.deepEqual(a.map((e: any) => e.key), ["p1", "p2"]);
  assert.deepEqual(a[1].fields, { quality: 7, rank: 1, fade: -3 });
  assert.equal(a[0].fields.quality, 0.5);
  assert.equal(a[0].taken_at, 1_700_000_000);
  assert.equal(a[0].image, undefined);
  // An older client sent the numbers beside the key; they become fields.
  await sync(t, token, { album: [{ key: "old", taken_at: 5, score: 0.25, grade: 2 }] });
  assert.deepEqual((await album(t, cookie))[0], { key: "old", taken_at: 5, fields: { score: 0.25, grade: 2 } });
  await sync(t, token, { album: [photo("p1"), photo("p2")] });

  await sync(t, token, { stats: { steps: 1 } });
  assert.equal((await album(t, cookie)).length, 2);
  await sync(t, token, { album: [photo("p3")] });
  assert.deepEqual((await album(t, cookie)).map((e: any) => e.key), ["p3"]);
  await sync(t, token, { album: null });
  assert.equal(await album(t, cookie), undefined);
  await sync(t, token, { album: [photo("p3")] });
  await sync(t, token, { stats: { steps: 2 } }, true);
  assert.equal(await album(t, cookie), undefined);
  await t.close();
});

test("album limits and shape", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  const many = Array.from({ length: 65 }, (_, i) => photo(`p${i}`));
  assert.equal((await sync(t, token, { album: many })).status, 413);
  assert.equal((await sync(t, token, { album: many.slice(0, 64) })).status, 200);
  assert.equal((await sync(t, token, { album: {} })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("Bad Key")] })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("p1", { quality: "x" })] })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("p1", { fade: null })] })).status, 400);
  assert.equal((await sync(t, token, { album: [photo("p1", { "Bad Field": 1 })] })).status, 400);
  const wide = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`f${i}`, i]));
  assert.equal((await sync(t, token, { album: [{ key: "p1", fields: wide }] })).status, 413);
  assert.equal((await sync(t, token, { album: ["p1"] })).status, 400);
  await t.close();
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
  await t.close();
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
  await t.close();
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
  await t.close();
});

test("album image rate limit", async () => {
  const t = mk();
  const { token } = await t.pair(await t.login());
  t.ctx.cfg.albumRatePerMin = 2;
  assert.equal((await put(t, token, "p1")).status, 200);
  assert.equal((await put(t, token, "p2")).status, 200);
  assert.equal((await put(t, token, "p3")).status, 429);
  await t.close();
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
  await t.close();
});

test("deleting the account removes album blobs and rows", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await put(t, token, "p1");
  assert.equal(blobFiles(t).length, 1);
  assert.equal((await t.call("DELETE", "/api/v1/me", { cookie })).status, 200);
  assert.equal(blobFiles(t).length, 0);
  assert.equal((await t.ctx.db.prepare("SELECT COUNT(*) AS n FROM album_images").get() as { n: number }).n, 0);
  await t.close();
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
  await t.close();
});

test("album pages are validated", () => {
  const ok = (page: Record<string, unknown>) => validatePack({ schema: 1, id: "p", title: "P", pages: [{ id: "photos2", type: "album", ...page }] }, "p").errors;
  assert.deepEqual(
    ok({
      title: "Photo album",
      fields: [
        { id: "quality", label: "Quality", format: "percent", show_when: { field: "fade", max: 0 } },
        { id: "rank", format: "label", labels: { "0": { name: "Best", icon: "a/0.png" }, "1": { name: "Good" } } },
      ],
      image: { effects: [{ field: "fade", kind: "veil", color: "#fff" }, { field: "fade", kind: "desaturate" }], transition_s: 15, save_when: { field: "fade", max: 0 }, pending_label: "Waiting" },
    }),
    [],
  );
  assert.deepEqual(ok({}), []);
  assert.ok(ok({ fields: {} }).length);
  assert.ok(ok({ fields: [{ id: "Bad Id" }] }).length);
  assert.ok(ok({ fields: [{ id: "a", format: "stars" }] }).length);
  assert.ok(ok({ fields: [{ id: "a", labels: { "0": { name: "" } } }] }).length);
  assert.ok(ok({ fields: [{ id: "a", labels: { "0": { name: "A", icon: "../x.png" } } }] }).length);
  assert.ok(ok({ fields: [{ id: "a", show_when: { max: 0 } }] }).length);
  assert.ok(ok({ image: { effects: [{ field: "a", kind: "spin" }] } }).length);
  assert.ok(ok({ image: { effects: [{ field: "a", kind: "veil", color: "white" }] } }).length);
  assert.ok(ok({ image: { transition_s: -1 } }).length);
});
