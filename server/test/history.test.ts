import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";
import { PackRegistry, validatePack } from "../src/packs.js";
import { mk, PACKS, shotBody, TEST_PG, type T } from "./helpers.js";

const NOW = 1_800_000_000; // 2027-01-15T08:00:00Z
const sync = (t: T, token: string, body: Record<string, unknown>, game = "auth") =>
  t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: game, ...body } });
const setup = async (game = "auth", env: Record<string, string> = {}) => {
  const t = mk(env);
  const cookie = await t.login();
  const { token } = await t.pair(cookie, game);
  t.ctx.cfg.shotRatePerMin = 1000;
  return { t, cookie, token };
};
const timeline = (t: T, cookie: string, q = "", game = "auth") => t.call("GET", `/api/v1/games/${game}/timeline${q}`, { cookie });
const day = (offsetMin = 0, at = NOW) => new Date((at + offsetMin * 60) * 1000).toISOString().slice(0, 10);

test("authoritative pack drops unknown keys and reports ignored counts", async () => {
  const { t, cookie, token } = await setup();
  const r = await sync(t, token, {
    full: true,
    definitions: { milestones: [{ id: "mod_boss", title: "Mod boss" }] },
    state: {
      milestones: { intro_done: { done: true, at: NOW }, mod_boss: { done: true }, mod_two: { done: true } },
      stats: { steps: 5, mod_stat: 9, area_time: { "first/harbor": 10, "first/ghost": 3, "bogus/harbor": 1 }, battles_won: { x: 1 } },
      achievements: { "1": { unlocked: true }, "99": { unlocked: true } },
    },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.ignored, { milestones: 2, stats: 4, achievements: 1 });
  const g = (await t.call("GET", "/api/v1/games/auth", { cookie })).json;
  assert.equal(g.catalogue.milestones.some((m: any) => m.id === "mod_boss"), false);
  assert.deepEqual(Object.keys(g.state.milestones), ["intro_done"]);
  assert.deepEqual(g.state.stats, { steps: 5, area_time: { "first/harbor": 10 } });
  assert.deepEqual(Object.keys(g.state.achievements), ["1"]);
  await t.close();
});

test("non-authoritative pack keeps definitions and unknown keys", async () => {
  const { t, cookie, token } = await setup("example");
  const r = await sync(t, token, {
    full: true,
    definitions: { milestones: [{ id: "mod_boss", title: "Mod boss" }] },
    state: { milestones: { mod_boss: { done: true } }, stats: { whatever: 3, spread: { "any/key": 2 } } },
  }, "example");
  assert.deepEqual(r.json.ignored, { milestones: 0, stats: 0, achievements: 0 });
  const g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal(g.catalogue.milestones.at(-1).id, "mod_boss");
  assert.equal(g.state.stats.whatever, 3);
  assert.deepEqual(g.state.stats.spread, { "any/key": 2 });
  await t.close();
});

test("catalogue_version is the first 16 hex of the pack file hash, in sync and ping", async () => {
  const { t, token } = await setup();
  const want = (await import("node:crypto")).createHash("sha256").update(fs.readFileSync(path.join(t.dir, "packs", "auth", "pack.json"))).digest("hex").slice(0, 16);
  const s = await sync(t, token, { full: true });
  assert.equal(s.json.catalogue_version, want);
  const p = await t.call("POST", "/api/v1/device/ping", { body: { device_token: token } });
  assert.equal(p.json.catalogue_version, want);
  const c = await t.call("POST", "/api/v1/device/catalogue", { body: { device_token: token } });
  assert.equal(c.json.version, want);
  await t.close();
});

test("device catalogue is unredacted and carries breakdown and tiers; device state is merged state", async () => {
  const { t, token } = await setup();
  const c = await t.call("POST", "/api/v1/device/catalogue", { body: { device_token: token } });
  assert.equal(c.status, 200);
  assert.equal(c.json.milestones.find((m: any) => m.id === "final_boss").title, "Defeat the final boss");
  assert.equal(c.json.stats.find((s: any) => s.id === "battles_won").tiers.length, 5);
  assert.equal(c.json.stats.find((s: any) => s.id === "area_time").breakdown.labels, "areas");
  assert.equal(c.json.achievements.length, 4);
  assert.equal((await t.call("POST", "/api/v1/device/catalogue", { body: { device_token: "nope" } })).status, 401);

  await sync(t, token, { full: true, state: { milestones: { intro_done: { done: true, at: NOW } }, stats: { steps: 7, area_time: { "first/harbor": 4 } }, location: { map_id: "world", x: 1, y: 2 }, session: { playing: true } } });
  const s = await t.call("POST", "/api/v1/device/state", { body: { device_token: token } });
  assert.equal(s.json.state.milestones.intro_done.done, true);
  assert.equal(s.json.state.stats.steps, 7);
  assert.deepEqual(s.json.state.stats.area_time, { "first/harbor": 4 });
  assert.deepEqual(s.json.state.location, { map_id: "world", x: 1, y: 2 });
  assert.deepEqual(s.json.state.session, { playing: true });
  await t.close();
});

test("breakdown merge: delta per key, full replaces, newest device wins per key, limits", async () => {
  const { t, cookie, token } = await setup("example");
  const b = await t.pair(cookie, "example");
  const st = (v: unknown) => ({ stats: { spread: v } });
  await sync(t, token, { full: true, state: st({ a: 1, b: 2 }) }, "example");
  t.clock.t += 1000;
  await sync(t, token, { state: st({ b: 5, c: 3 }) }, "example");
  const get = async () => (await t.call("GET", "/api/v1/games/example", { cookie })).json.state.stats.spread;
  assert.deepEqual(await get(), { a: 1, b: 5, c: 3 });
  t.clock.t += 1000;
  await sync(t, b.token, { full: true, state: st({ a: 9 }) }, "example");
  assert.deepEqual(await get(), { a: 9, b: 5, c: 3 });
  t.clock.t += 1000;
  await sync(t, token, { state: st({ a: 2 }) }, "example");
  assert.equal((await get()).a, 2);
  t.clock.t += 1000;
  await sync(t, token, { full: true, state: st({ z: 1 }) }, "example");
  assert.deepEqual(await get(), { a: 9, z: 1 });

  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
  assert.equal((await sync(t, token, { full: true, state: st(many(1000)) }, "example")).status, 200);
  assert.equal((await sync(t, token, { state: st({ extra: 1 }) }, "example")).status, 413);
  assert.equal((await sync(t, token, { full: true, state: st(many(1001)) }, "example")).status, 413);
  assert.equal((await sync(t, token, { state: st({ a: "x" }) }, "example")).status, 400);
  assert.equal((await sync(t, token, { state: st({ a: null }) }, "example")).status, 400);
  assert.equal((await sync(t, token, { state: st({ "Bad Key": 1 }) }, "example")).status, 400);
  await t.close();
});

test("pack validation: labels, breakdown, tiers, flags", () => {
  const base = { schema: 1, id: "p", title: "P" };
  const ok = (extra: object) => validatePack({ ...base, ...extra }, "p").errors;
  assert.deepEqual(ok({ authoritative: true, labels: { a: { k: "K" } }, stats: [{ id: "s", title: "S", breakdown: { labels: "a" }, tiers: [1, 2, 3] }] }), []);
  assert.match(ok({ stats: [{ id: "s", title: "S", breakdown: { labels: "missing" } }] })[0], /labels table/);
  assert.match(ok({ stats: [{ id: "s", title: "S", tiers: [3, 2] }] })[0], /tiers/);
  assert.match(ok({ stats: [{ id: "s", title: "S", tiers: [1, 1] }] })[0], /tiers/);
  assert.match(ok({ stats: [{ id: "s", title: "S", tiers: ["a"] }] })[0], /tiers/);
  assert.match(ok({ authoritative: "yes" })[0], /authoritative/);
  assert.match(ok({ labels: { a: { k: 1 } } })[0], /labels\.a/);
});

test("pack validation: map group, markers_src, transform, typed markers", () => {
  const base = { schema: 1, id: "p", title: "P" };
  const map = (extra: object) => validatePack({ ...base, maps: [{ id: "m", image: "m.webp", ...extra }] }, "p").errors;
  const t = { sx: 2, ox: 1, sz: -2, oz: 0 };
  assert.deepEqual(map({ group: "G", markers_src: "maps/m.json", transform: t, markers: [{ x: 1, y: 2, kind: "chest", detail: "d", dest: "n", flag: 3 }] }), []);
  assert.match(map({ markers_src: "../x.json" })[0], /markers_src/);
  assert.match(map({ markers_src: "/x.json" })[0], /markers_src/);
  assert.match(map({ group: 4 })[0], /group/);
  assert.match(map({ transform: { sx: 1 } })[0], /transform/);
  assert.match(map({ markers: [{ x: 1, y: 2, kind: 5 }] })[0], /kind/);
  assert.match(map({ markers: [{ x: "1", y: 2 }] })[0], /x and y/);
});

test("pack validation: map alt", () => {
  const base = { schema: 1, id: "p", title: "P" };
  const map = (alt: unknown) => validatePack({ ...base, maps: [{ id: "m", image: "m.webp", alt }] }, "p").errors;
  assert.deepEqual(map({ group: "tnt04", label: "Night", icon: "moon", order: 2 }), []);
  assert.deepEqual(map({ group: "g_1-x", label: "Day", icon: "icons/day.png" }), []);
  assert.deepEqual(map({ group: "g", label: "Day" }), []);
  assert.match(map("x")[0], /alt/);
  assert.match(map({ label: "Day" })[0], /alt\.group/);
  assert.match(map({ group: "a b", label: "Day" })[0], /alt\.group/);
  assert.match(map({ group: "x".repeat(65), label: "Day" })[0], /alt\.group/);
  assert.match(map({ group: "g" })[0], /alt\.label/);
  assert.match(map({ group: "g", label: "x".repeat(41) })[0], /alt\.label/);
  assert.match(map({ group: "g", label: "Day", icon: "../x.png" })[0], /alt\.icon/);
  assert.match(map({ group: "g", label: "Day", icon: 3 })[0], /alt\.icon/);
  assert.match(map({ group: "g", label: "Day", order: "1" })[0], /alt\.order/);
});

test("shipped example pack loads as authoritative with a version", () => {
  const reg = new PackRegistry(PACKS);
  const p = reg.get("example")!;
  assert.equal(p.authoritative, true);
  assert.equal(p.play_time_stat, "play_time");
  assert.match(p.catalogue_version, /^[0-9a-f]{16}$/);
});

test("catalogue for the PWA has breakdown, tiers and only the used labels", async () => {
  const { t, cookie, token } = await setup();
  await sync(t, token, { full: true, state: { stats: { area_time: { "first/harbor": 4, "replay/village": 2 } } } });
  const g = (await t.call("GET", "/api/v1/games/auth", { cookie })).json;
  assert.deepEqual(g.catalogue.labels, { areas: { harbor: "Harbor", village: "Starting village" } });
  assert.equal(g.catalogue.stats.find((s: any) => s.id === "area_time").breakdown.groups.replay, "Replay");
  assert.deepEqual(g.catalogue.stats.find((s: any) => s.id === "battles_won").tiers, [10, 50, 100, 250, 500]);
  await t.close();
});

test("tz_offset_min validation", async () => {
  const { t, token } = await setup();
  for (const bad of [841, -841, 1.5, "60", null]) assert.equal((await sync(t, token, { tz_offset_min: bad })).status, 400);
  assert.equal((await sync(t, token, { tz_offset_min: 840 })).status, 200);
  assert.equal((await sync(t, token, { tz_offset_min: -840 })).status, 200);
  await t.close();
});

test("events are recorded once, with plausible device time or now", async () => {
  const { t, cookie, token } = await setup();
  await sync(t, token, { full: true, state: { milestones: { intro_done: { done: true, at: NOW - 3600 }, ch1_clear: { done: true, at: 5 }, ch2_clear: { done: false } }, achievements: { "1": { unlocked: true, at: NOW - 60 } } } });
  t.clock.t += 60_000;
  // Same things again later, with different at: must not create or move events.
  await sync(t, token, { full: true, state: { milestones: { intro_done: { done: true, at: NOW - 100 }, ch2_clear: { done: true, at: NOW + 60 } } } });
  const tl = (await timeline(t, cookie, `?date=${day()}`)).json;
  const ev = tl.events.map((e: any) => [e.kind, e.id, e.at]);
  assert.deepEqual(ev, [
    ["milestone", "intro_done", NOW - 3600],
    ["achievement", "1", NOW - 60],
    ["milestone", "ch1_clear", NOW + 0],
    ["milestone", "ch2_clear", NOW + 60],
  ].sort((a: any, b: any) => a[2] - b[2]));
  assert.equal(tl.events[0].title, "Finish the prologue");
  assert.equal(tl.events.find((e: any) => e.kind === "achievement").title, "First Steps");
  await t.close();
});

test("auto shots attach to their event in both orders; manual and other triggers do not", async () => {
  const { t, cookie, token } = await setup();
  const up = (o: Record<string, unknown>) => t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, o) });
  // Shot first, then the sync.
  const early = await up({ kind: "auto", trigger: "milestone:intro_done" });
  await up({ kind: "manual", trigger: "milestone:ch1_clear" });
  await sync(t, token, { full: true, state: { milestones: { intro_done: { done: true, at: NOW }, ch1_clear: { done: true, at: NOW } } } });
  // Sync first, then the shot.
  await sync(t, token, { state: { achievements: { "1": { unlocked: true, at: NOW } } } });
  const late = await up({ kind: "auto", trigger: "achievement:1", variant: "no_ui" });
  await up({ kind: "auto", trigger: "achievement:2" });
  const tl = (await timeline(t, cookie, `?date=${day()}`)).json;
  const by = (id: string) => tl.events.find((e: any) => e.id === id);
  assert.equal(by("intro_done").shot.id, early.json.id);
  assert.equal(by("intro_done").shot.width, 64);
  assert.match(by("intro_done").shot.url, /^\/api\/v1\/screenshots\/s_.*\/raw$/);
  assert.equal(by("ch1_clear").shot, undefined);
  assert.equal(by("1").shot.id, late.json.id);
  assert.equal(by("1").shot.variant, "no_ui");
  // Deleting the shot detaches it.
  await t.call("DELETE", `/api/v1/screenshots/${early.json.id}`, { cookie });
  assert.equal(by("intro_done").shot?.id, early.json.id);
  assert.equal(((await timeline(t, cookie, `?date=${day()}`)).json.events.find((e: any) => e.id === "intro_done")).shot, undefined);
  await t.close();
});

test("new items and checklist rewards become events after a baseline; one shot links every goal it names", async () => {
  const { t, cookie, token } = await setup();
  const f = path.join(t.dir, "packs", "auth", "pack.json");
  const pack = JSON.parse(fs.readFileSync(f, "utf8"));
  pack.pages = [
    { id: "loot", type: "items", events: { label: "Item" }, groups: [{ id: "w", title: "Weapons" }], entries: ["1", "2", "3"].map((id) => ({ id, title: `Blade ${id}`, group: "w" })) },
    { id: "quests", type: "checklist", events: { kind: "prize", label: "Quest prize" }, entries: [{ id: "s1", title: "First quest", rewards: [{ tier: 1, items: [], title: "Ring", flag: 9 }, { tier: 2, items: [], milestone: "intro_done", flag: 10 }] }] },
  ];
  fs.writeFileSync(f, JSON.stringify(pack));
  t.ctx.packs.load();
  const flags = (...set: number[]) => {
    const b = Buffer.alloc(2);
    for (const n of set) b[n >> 3] |= 1 << (n & 7);
    return { first: 0, bits: b.toString("base64") };
  };
  const inv = (...ids: string[]) => ({ items: Object.fromEntries(ids.map((id) => [id, 1])), worn: {} });
  const up = (trigger: string) => t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { kind: "auto", trigger }) });
  const events = async () => (await timeline(t, cookie, `?date=${day()}`)).json.events.map((e: any) => [e.kind, e.id, e.title, e.description, e.label, e.shot?.id ?? null]);

  // The first report is the baseline: what is already held or collected stays quiet.
  await sync(t, token, { state: { inventory: inv("1", "50"), flags: flags(10) } });
  assert.deepEqual(await events(), []);
  // The batch's shot lands first; both of its goals pick it up when their syncs arrive.
  const shot = await up("prize:9|loot:2|milestone:ghost");
  await sync(t, token, { state: { inventory: inv("2", "51") } });
  await sync(t, token, { state: { flags: flags(9, 10) } });
  // Sync first, shot later; a reward a milestone names is left to that milestone.
  await sync(t, token, { state: { inventory: inv("1", "2", "3"), flags: flags(9) } });
  await sync(t, token, { state: { flags: flags(9, 10) } });
  const later = await up("loot:3");
  // Seen before stays quiet even when held again.
  await sync(t, token, { state: { inventory: inv("1") } });
  const ev = (await events()).sort((a: any, b: any) => (a[1] < b[1] ? -1 : 1));
  assert.deepEqual(ev, [
    ["loot", "2", "Blade 2", "", "Item", shot.json.id],
    ["loot", "3", "Blade 3", "", "Item", later.json.id],
    ["prize", "9", "Ring", "First quest", "Quest prize", shot.json.id],
  ]);
  await t.close();
});

test("an item a reward gives is one reward row, whichever of item and flag syncs first", async () => {
  const { t, cookie, token } = await setup();
  const f = path.join(t.dir, "packs", "auth", "pack.json");
  const pack = JSON.parse(fs.readFileSync(f, "utf8"));
  const gives = { 11: "4", 12: "5", 13: "6" } as Record<number, string>;
  pack.pages = [
    { id: "loot", type: "items", events: { label: "Item" }, groups: [{ id: "w", title: "Weapons" }], entries: ["4", "5", "6"].map((id) => ({ id, title: `Blade ${id}`, group: "w" })) },
    { id: "quests", type: "checklist", events: { kind: "prize", label: "Quest prize", merge_s: 120 }, entries: [{ id: "s1", title: "First quest", rewards: [11, 12, 13].map((flag) => ({ tier: 1, items: [], title: `Gift ${flag}`, flag, link: { page: "loot", id: gives[flag] } })) }] },
  ];
  fs.writeFileSync(f, JSON.stringify(pack));
  t.ctx.packs.load();
  const flags = (...set: number[]) => {
    const b = Buffer.alloc(2);
    for (const n of set) b[n >> 3] |= 1 << (n & 7);
    return { first: 0, bits: b.toString("base64") };
  };
  const inv = (...ids: string[]) => ({ items: Object.fromEntries(ids.map((id) => [id, 1])), worn: {} });
  const up = (trigger: string) => t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { kind: "auto", trigger }) });

  await sync(t, token, { state: { inventory: inv("50"), flags: flags() } });
  // Same sync.
  await sync(t, token, { state: { inventory: inv("4"), flags: flags(11) } });
  // Item first with its shot, flag a sync later: the reward takes the row and the shot.
  await sync(t, token, { state: { inventory: inv("4", "5") } });
  const shot = await up("loot:5|prize:12");
  t.clock.t += 10_000;
  await sync(t, token, { state: { flags: flags(11, 12) } });
  // Found long before the reward gives it again: both rows stay.
  await sync(t, token, { state: { inventory: inv("4", "5", "6") } });
  t.clock.t += 600_000;
  await sync(t, token, { state: { flags: flags(11, 12, 13) } });
  const ev = (await timeline(t, cookie, `?date=${day()}`)).json.events.map((e: any) => [e.kind, e.id, e.shot?.id ?? null]);
  assert.deepEqual(ev.sort((a: any, b: any) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1)), [
    ["loot", "6", null],
    ["prize", "11", null],
    ["prize", "12", shot.json.id],
    ["prize", "13", null],
  ]);
  await t.close();
});

test("day boundaries follow tz_offset_min", async () => {
  const { t, cookie, token } = await setup();
  // 18:00 UTC: at +14h it is already the next local day, at -9h still the same UTC day.
  const T0 = NOW + 10 * 3600;
  t.clock.t = T0 * 1000;
  const east = 14 * 60;
  assert.notEqual(day(east, T0), day(0, T0));
  await sync(t, token, { full: true, tz_offset_min: east, state: { stats: { steps: 10 }, milestones: { intro_done: { done: true, at: T0 } } } });
  t.clock.t += 60_000;
  await sync(t, token, { tz_offset_min: east, state: { stats: { steps: 25 } } });
  const d = (await t.call("GET", "/api/v1/games/auth/days", { cookie })).json;
  assert.deepEqual(d.days.map((x: any) => x.date), [day(east, T0)]);
  assert.equal((await timeline(t, cookie, `?date=${day(0, T0)}`)).json.stats.length, 0);
  const tl = (await timeline(t, cookie, `?date=${day(east, T0)}`)).json;
  assert.equal(tl.events.length, 1);
  assert.deepEqual(tl.stats.map((s: any) => [s.id, s.delta, s.value]), [["steps", 15, 25]]);
  // Moving west puts the next sync on the earlier local day, which gets its own first value.
  t.clock.t += 60_000;
  await sync(t, token, { tz_offset_min: -9 * 60, state: { stats: { steps: 30 } } });
  await sync(t, token, { tz_offset_min: -9 * 60, state: { stats: { steps: 33 } } });
  const west = day(-9 * 60, T0 + 120);
  assert.equal(west, day(0, T0));
  const d2 = (await t.call("GET", "/api/v1/games/auth/days", { cookie })).json.days.map((x: any) => x.date);
  assert.deepEqual(d2, [day(east, T0), west]);
  assert.deepEqual((await timeline(t, cookie, `?date=${west}`)).json.stats.map((s: any) => [s.delta, s.value]), [[3, 33]]);
  await t.close();
});

test("days and timeline shapes, tiers, zero deltas, breakdown order, play seconds", async () => {
  const { t, cookie, token } = await setup();
  await sync(t, token, { full: true, tz_offset_min: 0, state: { stats: { play_time: 100, steps: 50, gold: 7, battles_won: 48, area_time: { "first/harbor": 10, "first/village": 5 } } } });
  t.clock.t += 600_000;
  await sync(t, token, { tz_offset_min: 0, state: { stats: { play_time: 700, steps: 50, battles_won: 52, area_time: { "first/harbor": 20, "replay/village": 400, "first/lighthouse": 6 } } } });
  const days = (await t.call("GET", "/api/v1/games/auth/days?limit=5", { cookie })).json;
  assert.deepEqual(days.days, [{ date: day(), events: 0, play_seconds: 600 }]);
  const tl = (await timeline(t, cookie)).json;
  assert.equal(tl.date, day());
  assert.equal(tl.updated_at, NOW + 600);
  const ids = tl.stats.map((s: any) => s.id).sort();
  assert.deepEqual(ids, ["area_time", "battles_won", "play_time"]);
  const bw = tl.stats.find((s: any) => s.id === "battles_won");
  assert.deepEqual(bw.tier, { prev: 50, next: 100, value: 52 });
  assert.equal(bw.delta, 4);
  const at = tl.stats.find((s: any) => s.id === "area_time");
  assert.equal(at.unit, "seconds");
  assert.deepEqual(at.breakdown.map((b: any) => [b.key, b.group, b.label, b.delta, b.value]), [
    ["village", "replay", "Starting village", 400, 400],
    ["harbor", "first", "Harbor", 10, 20],
    // Keys first seen later in the day count from zero.
    ["lighthouse", "first", "Lighthouse", 6, 6],
  ]);
  assert.equal(at.delta, 416);
  assert.equal(tl.stats.find((s: any) => s.id === "play_time").tier, undefined);
  assert.equal((await t.call("GET", "/api/v1/games/auth/days?limit=0", { cookie })).status, 400);
  assert.equal((await timeline(t, cookie, "?date=nope")).status, 400);
  assert.equal((await t.call("GET", "/api/v1/games/nothing/timeline", { cookie })).status, 404);
  assert.equal((await t.call("GET", "/api/v1/games/auth/days")).status, 401);
  await t.close();
});

test("tier edges: below the first, above the last", async () => {
  const { t, cookie, token } = await setup();
  await sync(t, token, { full: true, state: { stats: { battles_won: 1 } } });
  await sync(t, token, { state: { stats: { battles_won: 3 } } });
  assert.deepEqual((await timeline(t, cookie)).json.stats[0].tier, { prev: null, next: 10, value: 3 });
  await sync(t, token, { state: { stats: { battles_won: 900 } } });
  assert.deepEqual((await timeline(t, cookie)).json.stats[0].tier, { prev: 500, next: null, value: 900 });
  await t.close();
});

test("secrets in the timeline follow the spoiler setting", async () => {
  const { t, cookie, token } = await setup();
  await sync(t, token, { full: true, state: { milestones: { final_boss: { done: true, at: NOW } } } });
  const shown = (await timeline(t, cookie)).json.events[0];
  assert.equal(shown.title, "Defeat the final boss");
  // Un-doing it (a later full sync without it) hides the secret again unless spoilers are on.
  t.clock.t += 1000;
  await sync(t, token, { full: true, state: { milestones: { final_boss: { done: false } } } });
  const hidden = (await timeline(t, cookie)).json.events[0];
  assert.equal(hidden.title, "Secret");
  assert.equal(hidden.description, "");
  assert.equal((await timeline(t, cookie, "?spoilers=1")).json.events[0].title, "Defeat the final boss");
  await t.call("PATCH", "/api/v1/me", { cookie, body: { settings: { spoilers: true } } });
  assert.equal((await timeline(t, cookie)).json.events[0].title, "Defeat the final boss");
  await t.close();
});

test("snapshots older than 365 days are pruned", async () => {
  const { t, cookie, token } = await setup();
  await sync(t, token, { full: true, state: { stats: { steps: 1 } } });
  await sync(t, token, { state: { stats: { steps: 2 } } });
  assert.equal((await t.call("GET", "/api/v1/games/auth/days", { cookie })).json.days.length, 1);
  t.clock.t += 366 * 86400_000;
  const cookie2 = await t.login();
  await sync(t, token, { state: { stats: { steps: 3 } } });
  const days = (await t.call("GET", "/api/v1/games/auth/days", { cookie: cookie2 })).json.days;
  assert.equal(days.length, 0);
  await sync(t, token, { state: { stats: { steps: 9 } } });
  const after = (await t.call("GET", "/api/v1/games/auth/days", { cookie: cookie2 })).json.days;
  assert.equal(after.length, 1);
  assert.equal(after[0].date, day(0, NOW + 366 * 86400));
  await t.close();
});

test("download=1 sets Content-Disposition with game, time and kind", async () => {
  const { t, cookie, token } = await setup();
  const up = await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { kind: "manual", taken_at: 1_764_400_000 }) });
  const url = `/api/v1/screenshots/${up.json.id}/raw`;
  const plain = await t.call("GET", url, { cookie });
  assert.equal(plain.res.headers.get("content-disposition"), null);
  const dl = await t.call("GET", `${url}?download=1`, { cookie });
  assert.equal(dl.status, 200);
  assert.equal(dl.res.headers.get("content-disposition"), 'attachment; filename="auth-20251129-070640-manual.jpg"');
  assert.equal(dl.res.headers.get("content-type"), "image/jpeg");
  await t.close();
});

test("an old database from the previous schema is upgraded in place", { skip: !!TEST_PG && "SQLite only" }, async () => {
  const dir = fs.mkdtempSync(path.join((await import("node:os")).tmpdir(), "rcomp-old-"));
  const db = new DatabaseSync(path.join(dir, "companion.db"));
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, avatar_url TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, settings TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL, game_version TEXT NOT NULL DEFAULT '', platform TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, token_hash TEXT UNIQUE, pair_code TEXT, state TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0, last_sync INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE screenshots (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL, device_id TEXT, kind TEXT NOT NULL, trig TEXT NOT NULL DEFAULT '', variant TEXT NOT NULL DEFAULT '', caption TEXT NOT NULL DEFAULT '', taken_at INTEGER NOT NULL, created_at INTEGER NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, blob_key TEXT NOT NULL UNIQUE, seq INTEGER NOT NULL);
    INSERT INTO users (id, discord_id, name, created_at) VALUES ('u_old', '1', 'old', 1);
    INSERT INTO devices (id, user_id, game_id, name, token_hash, state, created_at) VALUES ('d_old', 'u_old', 'example', 'PC', 'h', '{"milestones":{},"stats":{"steps":{"v":3,"t":1}},"achievements":{}}', 1);
  `);
  db.close();
  const up = openDb(dir);
  const cols = async (tbl: string) => ((await up.prepare(`PRAGMA table_info(${tbl})`).all()) as { name: string }[]).map((c) => c.name);
  assert.ok((await cols("devices")).includes("tz_offset_min"));
  assert.ok((await cols("events")).includes("shot_id"));
  assert.ok((await cols("days")).includes("data"));
  const dev = await up.prepare("SELECT tz_offset_min, state FROM devices WHERE id = 'd_old'").get() as { tz_offset_min: number; state: string };
  assert.equal(dev.tz_offset_min, 0);
  assert.equal(JSON.parse(dev.state).stats.steps.v, 3);
  await up.close();
  // Reopening is idempotent.
  await openDb(dir).close();

  // And the whole app runs on it, old device token included.
  const t = mk({ RCOMP_DATA_DIR: dir });
  const old = await t.call("POST", "/api/v1/device/sync", { body: { device_token: "wrong", game_id: "example" } });
  assert.equal(old.status, 401);
  await t.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
