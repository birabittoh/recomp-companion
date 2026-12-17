import { test } from "node:test";
import assert from "node:assert/strict";
import { mk } from "./helpers.js";
import { validatePack } from "../src/packs.js";

async function player(t: ReturnType<typeof mk>, name: string, state: Record<string, unknown>) {
  const cookie = await t.login(name);
  const { token } = await t.pair(cookie);
  await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", full: true, state } });
  return cookie;
}

test("aggregates need a minimum number of sharing players and are cached", async () => {
  const t = mk({ RCOMP_AGG_MIN_PLAYERS: "5", RCOMP_AGG_TTL: "3600" });
  const cookies: string[] = [];
  for (let i = 0; i < 4; i++)
    cookies.push(await player(t, `p${i}`, { milestones: { ch1_clear: { done: i < 2 } }, achievements: { "4": { unlocked: i === 0 }, "1": { unlocked: true } }, stats: { steps: (i + 1) * 100 } }));
  assert.deepEqual((await t.call("GET", "/api/v1/games/example/aggregate", { cookie: cookies[0] })).json, { ok: true, available: false, min_players: 5 });

  t.clock.t += 3_600_000 + 1000;
  cookies.push(await player(t, "p4", { milestones: { ch1_clear: { done: false } }, achievements: { "1": { unlocked: true } }, stats: { steps: 500 } }));
  const a = (await t.call("GET", "/api/v1/games/example/aggregate", { cookie: cookies[0] })).json;
  assert.equal(a.available, true);
  assert.equal(a.players, 5);
  assert.equal(a.milestones.ch1_clear, 40);
  assert.equal(a.achievements["1"], 100);
  assert.equal(a.achievements["4"], 20);
  assert.equal(a.stats.steps.median, 300);
  assert.equal(a.stats.steps.p25, 200);
  assert.equal(a.stats.steps.mean, 300);
  assert.equal(a.stats.steps.sum, 1500);

  // Secret achievement "4": p0 unlocked it, p1 did not.
  const other = (await t.call("GET", "/api/v1/games/example/aggregate", { cookie: cookies[1] })).json;
  assert.equal(other.achievements["4"], undefined);
  const spoil = (await t.call("GET", "/api/v1/games/example/aggregate?spoilers=1", { cookie: cookies[1] })).json;
  assert.equal(spoil.achievements["4"], 20);

  // Cached: new data does not change it until the TTL passes.
  const before = a.computed_at;
  await player(t, "p5", { milestones: { ch1_clear: { done: true } } });
  assert.equal((await t.call("GET", "/api/v1/games/example/aggregate", { cookie: cookies[0] })).json.computed_at, before);
  t.clock.t += 3_601_000;
  assert.equal((await t.call("GET", "/api/v1/games/example/aggregate", { cookie: cookies[0] })).json.players, 6);
  await t.close();
});

test("opted-out players are excluded and unauthenticated access is refused", async () => {
  const t = mk({ RCOMP_AGG_MIN_PLAYERS: "2" });
  const a = await player(t, "a", { milestones: { cave: { done: true } } });
  await player(t, "b", { milestones: { cave: { done: true } } });
  const c = await player(t, "c", { milestones: { cave: { done: false } } });
  await t.call("PATCH", "/api/v1/me", { cookie: c, body: { settings: { share_stats: false } } });
  const r = (await t.call("GET", "/api/v1/games/example/aggregate", { cookie: a })).json;
  assert.equal(r.players, 2);
  assert.equal(r.milestones.cave, 100);
  assert.equal((await t.call("GET", "/api/v1/games/example/aggregate")).status, 401);
  await t.close();
});

test("a pack can turn community numbers off", async () => {
  const t = mk({ RCOMP_AGG_MIN_PLAYERS: "2" });
  const a = await player(t, "a", { milestones: { cave: { done: true } } });
  await player(t, "b", { milestones: { cave: { done: true } } });
  t.ctx.packs.get("example")!.community = false;
  assert.deepEqual((await t.call("GET", "/api/v1/games/example/aggregate", { cookie: a })).json, { ok: true, available: false, disabled: true });
  assert.equal((await t.call("GET", "/api/v1/games/example", { cookie: a })).json.pack.community, false);
  await t.close();
});

test("a pack can put the daily timeline first on the Goals page", async () => {
  assert.deepEqual(validatePack({ schema: 1, id: "p", title: "P", goals_recent: "yes" }, "p").errors, ["goals_recent must be a boolean"]);
  const t = mk();
  const a = await player(t, "a", { milestones: { cave: { done: true } } });
  assert.equal((await t.call("GET", "/api/v1/games/example", { cookie: a })).json.pack.goals_recent, undefined);
  t.ctx.packs.get("example")!.goals_recent = true;
  assert.equal((await t.call("GET", "/api/v1/games/example", { cookie: a })).json.pack.goals_recent, true);
  await t.close();
});

test("a goal can name more pages that show its progress", async () => {
  const errs = (pages: unknown) => validatePack({ schema: 1, id: "p", title: "P", milestones: [{ id: "m", title: "M", pages }] }, "p").errors;
  assert.deepEqual(errs(["quests", "records"]), []);
  assert.deepEqual(errs("quests"), ["milestones[0]: pages must be up to 16 page ids"]);
  assert.deepEqual(errs(["Bad Id"]), ["milestones[0]: pages must be up to 16 page ids"]);
  const t = mk();
  const a = await player(t, "a", { milestones: { cave: { done: true } } });
  t.ctx.packs.get("example")!.milestones!.find((m) => m.id === "cave")!.pages = ["quests"];
  const cave = (await t.call("GET", "/api/v1/games/example", { cookie: a })).json.catalogue.milestones.find((m: { id: string }) => m.id === "cave");
  assert.deepEqual(cave.pages, ["quests"]);
  await t.close();
});

test("the progress a player has seen is kept per game and merged", async () => {
  const t = mk();
  const a = await player(t, "a", { milestones: { cave: { done: true } } });
  const b = await player(t, "b", { milestones: { cave: { done: true } } });
  const url = "/api/v1/games/example/seen";
  assert.deepEqual((await t.call("GET", url, { cookie: a })).json, { ok: true, seen: null });
  await t.call("PATCH", url, { cookie: a, body: { base: { cave: 3, x: 5 } } });
  // A base level only goes down; a place's is set.
  await t.call("PATCH", url, { cookie: a, body: { base: { cave: 4, x: 2, y: 1 }, places: { goals: { cave: 9 } } } });
  await t.call("PATCH", url, { cookie: a, body: { places: { goals: { cave: 7 }, quests: { x: 1 } } } });
  // A page's entries are replaced as a whole.
  await t.call("PATCH", url, { cookie: a, body: { entries: { quests: { "1": 2, "2": 1 } } } });
  await t.call("PATCH", url, { cookie: a, body: { entries: { quests: { "3": 1 } } } });
  assert.deepEqual((await t.call("GET", url, { cookie: a })).json.seen, { base: { cave: 3, x: 2, y: 1 }, places: { goals: { cave: 7 }, quests: { x: 1 } }, entries: { quests: { "3": 1 } } });
  assert.equal((await t.call("GET", url, { cookie: b })).json.seen, null);
  for (const body of [{ base: { cave: -1 } }, { base: { cave: 1.5 } }, { base: [1] }, { places: { "Bad Place": {} } }, { places: { goals: { "Bad Id": 1 } } }])
    assert.equal((await t.call("PATCH", url, { cookie: a, body })).status, 400);
  assert.equal((await t.call("PATCH", "/api/v1/games/nope/seen", { cookie: a, body: { base: {} } })).status, 400);
  assert.equal((await t.call("GET", url, {})).status, 401);
  await t.close();
});
