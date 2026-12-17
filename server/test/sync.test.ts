import { test } from "node:test";
import assert from "node:assert/strict";
import { mk } from "./helpers.js";

const sync = (t: ReturnType<typeof mk>, token: string, body: Record<string, unknown>, bearer = false) =>
  t.call("POST", "/api/v1/device/sync", bearer
    ? { headers: { authorization: `Bearer ${token}` }, body: { game_id: "example", ...body } }
    : { body: { device_token: token, game_id: "example", ...body } });

test("sync full, delta, and merge across two devices", async () => {
  const t = mk();
  const cookie = await t.login();
  const a = await t.pair(cookie);
  const b = await t.pair(cookie);

  const r = await sync(t, a.token, {
    full: true,
    state: {
      milestones: { intro_done: { done: true, at: 200 }, find_shards: { done: false, progress: 3 } },
      stats: { steps: 100, gold: 5 },
      achievements: { "1": { unlocked: true, at: 300 } },
      location: { map_id: "world", x: 10, y: 20, label: "Here" },
      session: { playing: true, label: "Chapter 1" },
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.next_sync_in, 15);
  assert.deepEqual(Object.keys(r.json.screenshots).sort(), ["auto_left", "manual_left", "max_bytes", "max_dim", "max_ui_bytes"]);
  assert.equal(r.json.screenshots.auto_left, 12);

  t.clock.t += 5000;
  await sync(t, b.token, {
    full: true,
    state: {
      milestones: { intro_done: { done: true, at: 100 }, ch1_clear: { done: true, at: 400 }, find_shards: { progress: 7 } },
      stats: { steps: 250 },
    },
  });
  // Delta on A: only gold changes; steps from B (newer) must still win.
  t.clock.t += 5000;
  await sync(t, a.token, { full: false, state: { stats: { gold: 9 } } });

  const g = await t.call("GET", "/api/v1/games/example", { cookie });
  assert.equal(g.status, 200);
  const s = g.json.state;
  assert.equal(s.milestones.intro_done.at, 100);
  assert.equal(s.milestones.ch1_clear.done, true);
  assert.equal(s.milestones.find_shards.progress, 7);
  assert.equal(s.stats.steps, 250);
  assert.equal(s.stats.gold, 9);
  assert.equal(s.achievements["1"].unlocked, true);
  assert.equal(s.location.label, "Here");
  assert.equal(g.json.summary.milestones_done, 2);
  assert.equal(g.json.summary.achievements_done, 1);

  // Full replaces this device's own state (A drops everything but gold), B and OR semantics keep done items.
  await sync(t, a.token, { full: true, state: { stats: { gold: 1 } } });
  const g2 = await t.call("GET", "/api/v1/games/example", { cookie });
  assert.equal(g2.json.state.achievements["1"], undefined);
  assert.equal(g2.json.state.milestones.ch1_clear.done, true);

  // Bearer auth works too.
  assert.equal((await sync(t, a.token, { full: false }, true)).status, 200);
  await t.close();
});

test("unpairing keeps the device's progress", async () => {
  const t = mk();
  const cookie = await t.login();
  const a = await t.pair(cookie);
  await sync(t, a.token, { full: true, state: { milestones: { cave: { done: true, at: 5 } } } });
  await t.call("POST", "/api/v1/device/unpair", { body: { device_token: a.token } });
  const g = await t.call("GET", "/api/v1/games/example", { cookie });
  assert.equal(g.json.state.milestones.cave.done, true);
  await t.close();
});

test("limits return 413, bad ids return 400, game mismatch 403", async () => {
  const t = mk();
  const cookie = await t.login();
  const a = await t.pair(cookie);
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, { done: true }]));
  assert.equal((await sync(t, a.token, { full: true, state: { milestones: many(2000) } })).status, 200);
  assert.equal((await sync(t, a.token, { full: true, state: { milestones: many(2001) } })).status, 413);
  const stats = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`s${i}`, 1]));
  assert.equal((await sync(t, a.token, { full: true, state: { stats } })).status, 413);
  const defs = (title: string, description = "") => ({ definitions: { milestones: [{ id: "x", title, description }] } });
  assert.equal((await sync(t, a.token, { full: true, ...defs("t".repeat(129)) })).status, 413);
  assert.equal((await sync(t, a.token, { full: true, ...defs("t", "d".repeat(513)) })).status, 413);
  assert.equal((await sync(t, a.token, { full: true, ...defs("t".repeat(128), "d".repeat(512)) })).status, 200);
  assert.equal((await sync(t, a.token, { full: true, state: { stats: { "Bad ID": 1 } } })).status, 400);
  const big = await t.call("POST", "/api/v1/device/sync", { body: JSON.stringify({ device_token: a.token, game_id: "example", pad: "x".repeat(520 * 1024) }) });
  assert.equal(big.status, 413);
  assert.equal(big.json.ok, false);
  const mismatch = await sync(t, a.token, { game_id: "other" });
  assert.equal(mismatch.status, 403);
  await t.close();
});

test("catalogue merge, runtime entries and secret redaction", async () => {
  const t = mk();
  const cookie = await t.login();
  const a = await t.pair(cookie);
  await sync(t, a.token, {
    full: true,
    definitions: {
      milestones: [
        { id: "ch1_clear", title: "RUNTIME TITLE", description: "rd" },
        { id: "mod_boss", title: "Mod boss", description: "added by a mod", category: "story", total: 3 },
        { id: "mod_secret", title: "Hidden thing", description: "spoiler", secret: true },
      ],
      stats: [{ id: "mod_stat", title: "Mod stat", unit: "count" }],
      achievements: [{ id: "99", title: "Mod ach", gamerscore: 5 }],
    },
    state: { milestones: { final_boss: { done: false }, mod_secret: { done: false } } },
  });
  let g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  const ms = Object.fromEntries(g.catalogue.milestones.map((m: any) => [m.id, m]));
  assert.equal(ms.ch1_clear.title, "Clear Chapter 1");
  assert.equal(ms.ch1_clear.source, "pack");
  assert.equal(ms.mod_boss.source, "runtime");
  assert.equal(ms.mod_boss.total, 3);
  assert.equal(g.catalogue.milestones.at(-1).source, "runtime");
  assert.equal(g.catalogue.stats.at(-1).id, "mod_stat");
  assert.equal(g.catalogue.achievements.at(-1).source, "runtime");
  // Secrets: pack and runtime.
  for (const id of ["final_boss", "mod_secret"]) {
    assert.equal(ms[id].title, "Secret");
    assert.equal(ms[id].description, undefined);
  }
  const ach = Object.fromEntries(g.catalogue.achievements.map((m: any) => [m.id, m]));
  assert.equal(ach["4"].title, "Secret");
  assert.equal(ach["4"].description, undefined);
  assert.equal(g.pack.theme.primary, "#3b4ea8");
  assert.equal(g.pack.maps[0].id, "world");
  // total = 10 pack + 2 runtime milestones, 4 + 1 achievements
  assert.equal(g.summary.milestones_total, 12);
  assert.equal(g.summary.achievements_total, 5);
  assert.equal(g.summary.percent, 0);

  await sync(t, a.token, { state: { milestones: { final_boss: { done: true, at: 9 } }, achievements: { "4": { unlocked: true } } } });
  g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
  assert.equal(g.catalogue.milestones.find((m: any) => m.id === "final_boss").title, "Defeat the final boss");
  assert.equal(g.catalogue.achievements.find((m: any) => m.id === "4").description, "Finish the game.");
  assert.equal(g.summary.percent, Math.round((2 / 17) * 1000) / 10);

  const list = (await t.call("GET", "/api/v1/games", { cookie })).json.games;
  assert.equal(list[0].game_id, "example");
  assert.equal(list[0].title, "Example Game");
  assert.equal(list[0].icon, "/packs/example/icon-512.png");
  assert.equal(list[0].milestones_done, 1);
  assert.equal((await t.call("GET", "/api/v1/games/nothere", { cookie })).status, 404);
  await t.close();
});
