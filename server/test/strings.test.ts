import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cleanStrings, mergeStrings } from "../src/strings.js";
import { mk } from "./helpers.js";

test("strings: game then authored merge, authored wins per field", () => {
  const game = cleanStrings({
    catalogue: { milestones: { a: { title: "G a", description: "G desc" }, b: { title: "G b" } }, maps: { m: "G map" } },
    text: { Chest: "G chest", Door: "G door" },
  });
  const own = cleanStrings({ catalogue: { milestones: { a: { title: "O a" } } }, text: { Chest: "O chest" } });
  const m = mergeStrings(game, own);
  assert.deepEqual(m.catalogue.milestones?.a, { title: "O a", description: "G desc" });
  assert.deepEqual(m.catalogue.milestones?.b, { title: "G b" });
  assert.equal(m.catalogue.maps?.m, "G map");
  assert.deepEqual(m.text, { Chest: "O chest", Door: "G door" });
});

test("strings: unknown keys and non strings are dropped", () => {
  const c = cleanStrings({ catalogue: { milestones: { a: { title: 3, junk: "x", description: "ok" } }, tiles: { t: 5 } }, text: { a: 1, b: "B" }, extra: 1 });
  assert.deepEqual(c.catalogue.milestones, { a: { description: "ok" } });
  assert.deepEqual(c.catalogue.tiles, {});
  assert.deepEqual(c.text, { b: "B" });
});

test("strings: served merged with a hash url, etag and immutable caching", async () => {
  const t = mk();
  try {
    const dir = path.join(t.dir, "packs", "example", "strings");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "it.game.json"), JSON.stringify({ text: { Chest: "Forziere", Door: "Porta" } }));
    fs.writeFileSync(path.join(dir, "it.json"), JSON.stringify({ text: { Chest: "Baule" } }));
    fs.writeFileSync(path.join(dir, "fr.json"), "{ not json");
    fs.writeFileSync(path.join(dir, "xx.json"), JSON.stringify({ text: { a: "b" } }));
    t.ctx.packs.load();

    const cookie = await t.login();
    await t.pair(cookie);
    const g = await t.call("GET", "/api/v1/games/example", { cookie });
    assert.deepEqual(Object.keys(g.json.pack.strings), ["it"]);
    const url = g.json.pack.strings.it as string;
    assert.match(url, /^\/api\/v1\/packs\/example\/strings\/it\?v=[0-9a-f]{12}$/);

    const r = await t.call("GET", url);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.text, { Chest: "Baule", Door: "Porta" });
    assert.match(r.res.headers.get("cache-control") ?? "", /immutable/);
    const etag = r.res.headers.get("etag") as string;
    assert.equal((await t.call("GET", url, { headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await t.call("GET", "/api/v1/packs/example/strings/it")).res.headers.get("cache-control"), "no-cache");

    assert.equal((await t.call("GET", "/api/v1/packs/example/strings/fr")).status, 404);
    assert.equal((await t.call("GET", "/api/v1/packs/example/strings/xx")).status, 404);
    assert.equal((await t.call("GET", "/api/v1/packs/nope/strings/it")).status, 404);

    fs.writeFileSync(path.join(dir, "it.json"), JSON.stringify({ text: { Chest: "Scrigno" } }));
    t.ctx.packs.load();
    const g2 = await t.call("GET", "/api/v1/games/example", { cookie });
    assert.notEqual(g2.json.pack.strings.it, url);
  } finally {
    await t.close();
  }
});
