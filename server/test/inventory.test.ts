import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validatePack } from "../src/packs.js";
import { mk } from "./helpers.js";

const sync = (t: ReturnType<typeof mk>, token: string, state: unknown, full = false) =>
  t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full, state } });

test("inventory replaces wholesale, null clears, absent keeps, seen is sticky", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const game = async () => (await t.call("GET", "/api/v1/games/example", { cookie })).json.state;

  let r = await sync(t, token, { inventory: { items: { "1": 1, "209": 4, "7": 0 }, worn: { "1": ["5", "162", "0", ""] } } });
  assert.equal(r.status, 200);
  let s = await game();
  assert.deepEqual(s.inventory.items, { "1": 1, "209": 4 });
  assert.deepEqual(s.inventory.worn, { "1": ["5", "162", "0", ""] });
  assert.deepEqual(Object.keys(s.inventory_seen).sort(), ["1", "162", "209", "5"]);

  // The player sold the weapon: not held any more, still seen.
  t.clock.t += 5000;
  await sync(t, token, { inventory: { items: { "209": 4 }, worn: {} } });
  s = await game();
  assert.deepEqual(s.inventory.items, { "209": 4 });
  assert.ok(s.inventory_seen["1"]);

  // Absent keeps it, a full sync that omits it drops it, and seen survives both.
  await sync(t, token, { stats: { steps: 1 } });
  assert.deepEqual((await game()).inventory.items, { "209": 4 });
  await sync(t, token, { stats: { steps: 1 } }, true);
  s = await game();
  assert.equal(s.inventory, undefined);
  assert.ok(s.inventory_seen["162"]);

  await sync(t, token, { inventory: { items: { "3": 1 }, worn: {} } });
  await sync(t, token, { inventory: null });
  s = await game();
  assert.equal(s.inventory, undefined);
  assert.ok(s.inventory_seen["3"]);
  await t.close();
});

test("inventory limits and shape", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  const many = Object.fromEntries(Array.from({ length: 2049 }, (_, i) => [String(i + 1), 1]));
  assert.equal((await sync(t, token, { inventory: { items: many, worn: {} } })).status, 413);
  const holders = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [String(i + 1), []]));
  assert.equal((await sync(t, token, { inventory: { items: {}, worn: holders } })).status, 413);
  assert.equal((await sync(t, token, { inventory: { items: {}, worn: { "1": Array(17).fill("0") } } })).status, 413);
  assert.equal((await sync(t, token, { inventory: [] })).status, 400);
  assert.equal((await sync(t, token, { inventory: { items: { "Bad Id": 1 } } })).status, 400);
  assert.equal((await sync(t, token, { inventory: { items: { "1": "x" } } })).status, 400);
  assert.equal((await sync(t, token, { inventory: { worn: { "1": ["A B"] } } })).status, 400);
  assert.equal((await sync(t, token, { inventory: { items: { "1": 1 }, worn: { "1": ["2"] } } })).status, 200);
  await t.close();
});

test("the newest device inventory wins and seen merges", async () => {
  const t = mk();
  const cookie = await t.login();
  const a = await t.pair(cookie);
  const b = await t.pair(cookie);
  await sync(t, a.token, { inventory: { items: { "1": 1 }, worn: {} } });
  t.clock.t += 5000;
  await sync(t, b.token, { inventory: { items: { "2": 1 }, worn: {} } });
  const s = (await t.call("GET", "/api/v1/games/example", { cookie })).json.state;
  assert.deepEqual(s.inventory.items, { "2": 1 });
  assert.deepEqual(Object.keys(s.inventory_seen).sort(), ["1", "2"]);
  await t.close();
});

test("the device state fetch carries the inventory", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await sync(t, token, { inventory: { items: { "1": 2 }, worn: {} } });
  const r = await t.call("POST", "/api/v1/device/state", { body: { device_token: token, game_id: "example" } });
  assert.deepEqual(r.json.state.inventory.items, { "1": 2 });
  await t.close();
});

const ITEMS = {
  id: "gear",
  type: "items",
  title: "Gear",
  groups: [{ id: "weapon", title: "Weapons" }],
  kinds: { chest: "Chest" },
  entries: [
    { id: "1", title: "Knife", group: "weapon", owners: ["A"], variant_owners: { b: ["A", "Z"] }, sources: [
      { kind: "chest", title: "C", flag: 5, markers: [{ map_id: "m1", x: 1, y: 2 }, { map_id: "m1", x: 3, y: 4, variants: ["b"] }] },
      { kind: "shop", title: "S", variants: ["b"] },
    ] },
    { id: "402", title: "B only", group: "weapon", variants: ["b"] },
  ],
};

const ROSTER = {
  id: "crew",
  type: "roster",
  title: "Crew",
  request: "party",
  items: "gear",
  ability_kinds: [{ id: "fire", title: "Fire", shape: "circle", color: "#e0a82e" }, { id: "ice", title: "Ice", icon: "moon" }],
  ability_fields: [{ id: "cost", label: "Cost" }],
  levels: [0, 100, 250, 450],
  gauges: [{ value: "hp", max: "hp_max", label: "Health", colors: ["#f00", "#0f0"] }],
  characters: [
    { id: "a", name: "A", portrait: "assets/portraits/a.webp", abilities: [
      { id: 1, name: "Spark", kind: "fire", level: 2, fields: { cost: 3 } },
      { id: 2, name: "Only b", kind: "ice", level: 4, variants: ["b"] },
    ] },
    { id: "z", name: "Z", portrait: "assets/portraits/z.webp", portrait_big: "assets/portraits/z_big.webp", variants: ["b"], abilities: [] },
  ],
};

const base = (pages: unknown[]) => ({ schema: 1, id: "ppack", title: "P", default_variant: "a", authoritative: true, maps: [{ id: "m1", image: "a.webp" }], pages });
const errs = (pages: unknown[]) => validatePack(base(pages), "ppack").errors.join("|");

test("pages are validated", () => {
  assert.equal(errs([ITEMS, ROSTER]), "");
  assert.match(errs([{ ...ITEMS, id: "stats" }]), /built-in view/);
  assert.match(errs([ITEMS, ITEMS]), /duplicate id gear/);
  assert.match(errs([{ ...ITEMS, type: "shop" }]), /unknown type/);
  assert.match(errs([{ ...ITEMS, entries: [{ id: "x", title: "X", group: "nope", sources: [{ kind: "chest" }] }] }]), /unknown group.*title required/);
  assert.match(errs([{ ...ITEMS, entries: [{ id: "x", title: "X", group: "weapon", sources: [{ kind: "k", title: "T", link: { page: "nowhere", id: "1" } }] }] }]), /link needs an existing page/);
  assert.match(errs([{ ...ROSTER, items: "nope" }]), /items: no such page/);
  assert.match(errs([ITEMS, { ...ROSTER, events: { label: "X" } }]), /only checklist and items pages record events/);
  assert.match(errs([{ ...ITEMS, events: { label: "A" } }, { id: "q", type: "checklist", entries: [], events: { kind: "gear", label: "B" } }]), /kind gear already used/);
  assert.match(errs([{ ...ITEMS, events: { kind: "milestone", label: "A" } }]), /bad kind/);
  const one = (c: object, extra: object = {}) => [ITEMS, { ...ROSTER, ...extra, characters: [{ id: "a", name: "A", portrait: "p.webp", abilities: [], ...c }] }];
  const m = (x: object, extra: object = {}) => one({ abilities: [{ id: 1, name: "M", kind: "fire", level: 5, ...x }] }, extra);
  assert.match(errs([ITEMS, { ...ROSTER, characters: [ROSTER.characters[0], ROSTER.characters[0]] }]), /duplicate id a/);
  assert.match(errs(one({ id: "Bad Id" })), /bad id/);
  assert.match(errs(one({ portrait: "../x.webp" })), /bad portrait/);
  assert.equal(errs(one({ milestones: ["outfit_a"] }, { milestones_title: "Outfits" })), "");
  assert.match(errs(one({ milestones: ["Bad Id"] })), /milestones must be/);
  assert.match(errs(one({}, { milestones_title: 3 })), /milestones_title must be a string/);
  assert.match(errs(m({ kind: "grey" })), /unknown kind/);
  assert.equal(errs(m({ kind: "grey" }, { ability_kinds: undefined })), "");
  assert.match(errs(m({ level: 0 })), /level must be a positive integer/);
  assert.match(errs(m({ fields: { cost: {} } })), /fields must map/);
  assert.match(errs(m({ icon: "/abs.png" })), /bad icon/);
  assert.match(errs(one({}, { levels: [5, 10] })), /levels must start at 0/);
  assert.match(errs(one({}, { levels: [0, 10, 5] })), /never go down/);
  assert.match(errs(one({}, { gauges: [{ value: "hp", max: "hp_max", label: "H", colors: ["red"] }] })), /hex colours/);
  assert.match(errs(one({}, { ability_kinds: [{ id: "x", title: "X", shape: "blob" }] })), /bad shape/);
  const rep = (...v: (string[] | undefined)[]) => one({ abilities: v.map((variants) => ({ id: 1, name: "M", kind: "fire", level: 5, ...(variants ? { variants } : {}) })) });
  assert.equal(errs(rep(["a"], ["b"])), "");
  assert.match(errs(rep(["a"], ["a"])), /duplicate id 1/);
  assert.match(errs(rep(undefined, ["b"])), /duplicate id 1/);
  // The same id of another kind is another ability.
  assert.equal(errs(one({ abilities: [{ id: 1, name: "M", kind: "fire", level: 5 }, { id: 1, name: "N", kind: "ice", level: 5 }] })), "");
});

test("pages are filtered by variant", async () => {
  const t = mk();
  const dir = path.join(t.dir, "packs", "ppack");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify(base([ITEMS, ROSTER, { id: "bonly", type: "album", variants: ["b"] }])));
  fs.writeFileSync(path.join(dir, "a.webp"), "x");
  t.ctx.packs.load();
  const cookie = await t.login();
  const { token } = await t.pair(cookie, "ppack");
  const game = async () => (await t.call("GET", "/api/v1/games/ppack", { cookie })).json;
  const page = (g: any, id: string) => g.pack.pages.find((p: any) => p.id === id);
  let g = await game();
  assert.deepEqual(g.pack.pages.map((p: any) => p.id), ["gear", "crew"]);
  assert.deepEqual(page(g, "gear").entries.map((e: any) => e.id), ["1"]);
  assert.deepEqual(page(g, "gear").entries[0].owners, ["A"]);
  assert.equal(page(g, "gear").entries[0].sources.length, 1);
  assert.equal(page(g, "gear").entries[0].sources[0].markers.length, 1);
  assert.deepEqual(page(g, "crew").characters.map((c: any) => c.id), ["a"]);
  assert.deepEqual(page(g, "crew").characters[0].abilities.map((x: any) => x.id), [1]);
  await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "ppack", full: true, state: { session: { playing: false, variant: "b" } } } });
  g = await game();
  assert.deepEqual(g.pack.pages.map((p: any) => p.id), ["gear", "crew", "bonly"]);
  assert.deepEqual(page(g, "gear").entries.map((e: any) => e.id), ["1", "402"]);
  assert.deepEqual(page(g, "gear").entries[0].owners, ["A", "Z"]);
  assert.equal(page(g, "gear").entries[0].sources.length, 2);
  assert.equal(page(g, "gear").entries[0].sources[0].markers.length, 2);
  assert.deepEqual(page(g, "crew").characters.map((c: any) => c.id), ["a", "z"]);
  assert.deepEqual(page(g, "crew").characters[0].abilities.map((x: any) => x.id), [1, 2]);
  await t.close();
});
