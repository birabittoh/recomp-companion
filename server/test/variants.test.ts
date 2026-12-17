import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { type Pack, packVariants, validatePack } from "../src/packs.js";
import { mk } from "./helpers.js";

const PACK = {
  schema: 1,
  id: "vpack",
  title: "V",
  default_variant: "a",
  authoritative: true,
  milestones: [
    { id: "common", title: "Common", markers: [{ map_id: "m1", x: 1, y: 1 }, { map_id: "m1", x: 2, y: 2, variants: ["b"] }] },
    { id: "only_b", title: "Only B", variants: ["b"] },
    { id: "roster_a", title: "Roster A", total: 10, variants: ["a"] },
    { id: "roster_b", title: "Roster B", total: 12, variants: ["b"] },
  ],
  stats: [{ id: "level_b", title: "Level B", variants: ["b"] }, { id: "steps", title: "Steps" }],
  maps: [
    { id: "m1", image: "a.webp", variants: ["a"], markers: [{ x: 1, y: 1 }, { x: 2, y: 2, variants: ["b"] }] },
    { id: "m1", image: "b.webp", variants: ["b"] },
    { id: "m2", image: "a.webp" },
  ],
};

async function setup() {
  const t = mk();
  const dir = path.join(t.dir, "packs", "vpack");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify(PACK));
  fs.writeFileSync(path.join(dir, "a.webp"), "x");
  fs.writeFileSync(path.join(dir, "b.webp"), "x");
  t.ctx.packs.load();
  const cookie = await t.login();
  const { token } = await t.pair(cookie, "vpack");
  const sync = (state: object) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "vpack", full: true, state } });
  const game = async () => (await t.call("GET", "/api/v1/games/vpack", { cookie })).json;
  return { t, cookie, sync, game };
}

const ids = (l: { id: string }[]) => l.map((e) => e.id);

test("variant hides restricted entries and keeps totals honest", async () => {
  const { t, sync, game } = await setup();
  // No variant reported: the pack default applies.
  await sync({ milestones: { common: { done: true } } });
  let g = await game();
  assert.deepEqual(ids(g.catalogue.milestones), ["common", "roster_a"]);
  assert.equal(g.summary.milestones_total, 2);
  assert.deepEqual(g.pack.maps.map((m: any) => m.image), ["a.webp", "a.webp"]);
  assert.equal(g.pack.maps[0].markers.length, 1);
  assert.equal(g.catalogue.milestones[0].markers.length, 1);

  const r = await sync({ session: { playing: false, variant: "b" }, milestones: { only_b: { done: true }, roster_b: { done: true, progress: 12 } }, stats: { level_b: 5 } });
  assert.deepEqual(r.json.ignored, { milestones: 0, stats: 0, achievements: 0 });
  g = await game();
  assert.equal(g.variant, "b");
  assert.deepEqual(ids(g.catalogue.milestones), ["common", "only_b", "roster_b"]);
  assert.deepEqual(ids(g.catalogue.stats), ["level_b", "steps"]);
  assert.equal(g.summary.milestones_total, 3);
  assert.equal(g.summary.milestones_done, 2);
  assert.deepEqual(g.pack.maps.map((m: any) => m.image), ["b.webp", "a.webp"]);
  assert.equal(g.catalogue.milestones[0].markers.length, 2);
  await t.close();
});

test("ids of a restricted entry are accepted whatever the variant", async () => {
  const { t, sync } = await setup();
  const r = await sync({ session: { playing: true, variant: "a" }, milestones: { only_b: { done: true } } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.ignored, { milestones: 0, stats: 0, achievements: 0 });
  await t.close();
});

test("pack validation: variants and per variant maps", () => {
  const base = { schema: 1, id: "p", title: "P" };
  const ok = (extra: object) => validatePack({ ...base, ...extra }, "p").errors;
  assert.deepEqual(ok({ milestones: [{ id: "m", title: "M", variants: ["ps3"] }], default_variant: "360" }), []);
  assert.match(ok({ milestones: [{ id: "m", title: "M", variants: [] }] })[0], /variants/);
  assert.deepEqual(ok({ milestones: [{ id: "m", title: "M", markers: [{ map_id: "x", x: 1, y: 2, variants: ["ps3"] }] }] }), []);
  assert.match(ok({ milestones: [{ id: "m", title: "M", markers: [{ map_id: "x", x: 1 }] }] })[0], /marker/);
  assert.match(ok({ stats: [{ id: "s", title: "S", variants: ["Bad Id"] }] })[0], /variants/);
  assert.match(ok({ default_variant: "No!" })[0], /default_variant/);
  const map = (id: string, variants?: string[]) => ({ id, image: "x.webp", ...(variants && { variants }) });
  assert.deepEqual(ok({ maps: [map("m", ["a"]), map("m", ["b"])] }), []);
  assert.match(ok({ maps: [map("m"), map("m", ["b"])] })[0], /duplicate/);
  assert.match(ok({ maps: [map("m", ["a"]), map("m", ["a", "b"])] })[0], /duplicate/);
  assert.match(ok({ maps: [{ ...map("m"), markers: [{ x: 1, y: 1, variants: [] }] }] })[0], /variants/);
});

test("overview is validated and picked by variant", async () => {
  const base = { schema: 1, id: "p", title: "P" };
  const ok = (overview: unknown) => validatePack({ ...base, overview }, "p").errors;
  assert.deepEqual(ok([{ src: "maps/o.a.json", variants: ["a"] }, { src: "maps/o.b.json", variants: ["b"] }]), []);
  assert.deepEqual(ok([{ src: "maps/o.json" }]), []);
  assert.match(ok({})[0], /array/);
  assert.match(ok([{ src: "../o.json" }])[0], /src/);
  assert.deepEqual(ok([{ src: "a.json" }, { src: "b.json", variants: ["b"] }]), []);
  assert.match(ok([{ src: "a.json", variants: [] }])[0], /variants/);

  const { t, cookie, sync, game } = await setup();
  const ov = [{ src: "maps/o.a.json", variants: ["a"] }, { src: "maps/o.b.json", variants: ["b"] }, { src: "maps/dungeon.json" }];
  fs.writeFileSync(path.join(t.dir, "packs", "vpack", "pack.json"), JSON.stringify({ ...PACK, overview: ov }));
  t.ctx.packs.load();
  await sync({ milestones: {} });
  assert.deepEqual((await game()).pack.overview, ["maps/o.a.json", "maps/dungeon.json"]);
  await sync({ session: { playing: false, variant: "b" } });
  assert.deepEqual((await game()).pack.overview, ["maps/o.b.json", "maps/dungeon.json"]);
  await sync({ session: { playing: false, variant: "c" } });
  assert.deepEqual((await game()).pack.overview, ["maps/dungeon.json"]);
  void cookie;
});

test("checklist pages are validated and filtered by variant", async () => {
  const challenges = {
    id: "quests",
    type: "checklist",
    title: "Quests",
    held: { common: 2049 },
    entries: [
      { id: "s1", title: "One", markers: [{ map_id: "m1", x: 1, y: 1 }, { map_id: "m1", x: 5, y: 5, variants: ["b"] }],
        rewards: [{ title: "Ring", flag: 1700, tier: 1, items: ["common"] }, { title: "Cake", flag: 1701, tier: 2, items: ["common"], variants: ["b"] }] },
      { id: "s2", title: "Two", variants: ["b"], rewards: [] },
    ],
  };
  assert.deepEqual(validatePack({ ...PACK, pages: [challenges] }, "vpack").errors, []);
  const bad = validatePack({ ...PACK, pages: [{ id: "q", type: "checklist", entries: [{ id: "x", title: "X", rewards: [{ tier: 0, items: [1] }] }] }] }, "vpack").errors;
  assert.equal(bad.length, 3);
  const { t, cookie, sync, game } = await setup();
  fs.writeFileSync(path.join(t.dir, "packs", "vpack", "pack.json"), JSON.stringify({ ...PACK, pages: [challenges] }));
  t.ctx.packs.load();
  await sync({ milestones: {} });
  let g = (await game()).pack.pages[0];
  assert.deepEqual(ids(g.entries), ["s1"]);
  assert.equal(g.entries[0].markers.length, 1);
  assert.equal(g.entries[0].rewards.length, 1);
  await sync({ session: { playing: false, variant: "b" } });
  g = (await game()).pack.pages[0];
  assert.deepEqual(ids(g.entries), ["s1", "s2"]);
  assert.equal(g.entries[0].rewards.length, 2);
  void cookie;
});

test("packVariants: default first, then every id the pack names, with labels", () => {
  const pack = {
    default_variant: "pc", variant_labels: { console: "Console" },
    categories: [], milestones: [{ id: "a", variants: ["console", "Bad!"] }], stats: [], achievements: [],
    maps: [{ id: "m", image: "x", variants: ["handheld"] }], pages: [],
  } as unknown as Pack;
  assert.deepEqual(packVariants(pack), [
    { id: "pc", label: "pc" }, { id: "console", label: "Console" }, { id: "handheld", label: "handheld" },
  ]);
});
