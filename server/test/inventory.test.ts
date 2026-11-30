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
  t.close();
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
  t.close();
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
  t.close();
});

test("the device state fetch carries the inventory", async () => {
  const t = mk();
  const cookie = await t.login();
  const { token } = await t.pair(cookie);
  await sync(t, token, { inventory: { items: { "1": 2 }, worn: {} } });
  const r = await t.call("POST", "/api/v1/device/state", { body: { device_token: token, game_id: "example" } });
  assert.deepEqual(r.json.state.inventory.items, { "1": 2 });
  t.close();
});

const EQ = {
  title: "Equipment",
  groups: [{ id: "weapon", title: "Weapons" }],
  entries: [
    { id: "1", title: "Knife", group: "weapon", owners: ["A"], sources: [
      { kind: "chest", title: "C", flag: 5, markers: [{ map_id: "m1", x: 1, y: 2 }, { map_id: "m1", x: 3, y: 4, variants: ["b"] }] },
      { kind: "shop", title: "S", variants: ["b"] },
    ] },
    { id: "402", title: "B only", group: "weapon", variants: ["b"] },
  ],
};

test("equipment is validated and filtered by variant", async () => {
  const base = { schema: 1, id: "epack", title: "E", default_variant: "a", authoritative: true, maps: [{ id: "m1", image: "a.webp" }], equipment: EQ };
  assert.deepEqual(validatePack(base, "epack").errors, []);
  const bad = validatePack({ ...base, equipment: { groups: [{ id: "w", title: "W" }], entries: [{ id: "x", title: "X", group: "nope", sources: [{ kind: "chest" }] }] } }, "epack").errors;
  assert.ok(bad.some((e) => e.includes("unknown group")));
  assert.ok(bad.some((e) => e.includes("title required")));
  assert.ok(validatePack({ ...base, home: {}, equipment: { groups: [], entries: [{ id: "x", title: "X", group: "g" }, { id: "x", title: "X", group: "g" }] } }, "epack").errors.some((e) => e.includes("duplicate")));

  const t = mk();
  const dir = path.join(t.dir, "packs", "epack");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify(base));
  fs.writeFileSync(path.join(dir, "a.webp"), "x");
  t.ctx.packs.load();
  const cookie = await t.login();
  const { token } = await t.pair(cookie, "epack");
  const sync2 = (variant: string) =>
    t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "epack", full: true, state: { session: { playing: false, variant } } } });
  const game = async () => (await t.call("GET", "/api/v1/games/epack", { cookie })).json;
  let g = await game();
  assert.deepEqual(g.pack.equipment.entries.map((e: any) => e.id), ["1"]);
  assert.equal(g.pack.equipment.entries[0].sources.length, 1);
  assert.equal(g.pack.equipment.entries[0].sources[0].markers.length, 1);
  await sync2("b");
  g = await game();
  assert.deepEqual(g.pack.equipment.entries.map((e: any) => e.id), ["1", "402"]);
  assert.equal(g.pack.equipment.entries[0].sources.length, 2);
  assert.equal(g.pack.equipment.entries[0].sources[0].markers.length, 2);
  t.close();
});
