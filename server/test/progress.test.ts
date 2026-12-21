import { test } from "node:test";
import assert from "node:assert/strict";
import { mk, shotBody, type T } from "./helpers.js";

const NOW = 1_800_000_000;
const sync = (t: T, token: string, body: Record<string, unknown>) =>
  t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "example", ...body } });

test("erasing progress needs a session and is idempotent", async () => {
  const t = mk();
  try {
    assert.equal((await t.call("DELETE", "/api/v1/me/progress", { headers: { "sec-fetch-site": "same-origin" } })).status, 401);
    const cookie = await t.login();
    // Nothing stored: still ok, and does not turn the game into a stored one.
    for (let i = 0; i < 2; i++) {
      const r = await t.call("DELETE", "/api/v1/me/progress", { cookie });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true });
    }
    const games = (await t.call("GET", "/api/v1/games", { cookie })).json.games;
    assert.deepEqual(games, []);
    const g = await t.call("GET", "/api/v1/games/example", { cookie });
    assert.equal(g.json.guest, true);
  } finally {
    await t.close();
  }
});

test("erasing progress clears all stored progress but keeps content, votes, devices, saves and shots", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("example")!;
    pack.cloud_save = true;
    const cookie = await t.login();
    const { token } = await t.pair(cookie, "example");
    t.ctx.cfg.shotRatePerMin = 1000;
    const state = {
      milestones: {
        intro_done: { done: true, at: NOW - 400 },
        ch1_clear: { done: true, at: NOW - 300 },
        mod_boss: { done: true, at: NOW - 200 },
      },
      stats: { steps: 100, gold: 5 },
      achievements: { "1": { unlocked: true, at: NOW - 100 } },
    };
    let r = await sync(t, token, {
      full: true,
      definitions: { milestones: [{ id: "mod_boss", title: "Mod boss" }] },
      state,
    });
    assert.equal(r.status, 200);
    const shot = await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token) });
    assert.equal(shot.status, 200);
    const save = await t.call("POST", "/api/v1/device/save/put", {
      body: { device_token: token, base_rev: 0, data: Buffer.from([1, 2, 3]).toString("base64"), saved_at: 100 },
    });
    assert.equal(save.status, 200);
    assert.equal(save.json.rev, 1);
    const creation = await t.call("POST", "/api/v1/games/example/creations", {
      cookie,
      body: { kind: "look", data: { v: 1, look: {} } },
    });
    assert.equal(creation.status, 200);
    const cid = creation.json.item.id;
    assert.equal((await t.call("POST", `/api/v1/games/example/creations/${cid}/publish`, { cookie, body: { tags: ["a"] } })).status, 200);

    // Another player's published creation, upvoted by this account; their account also upvotes ours.
    const other = await t.login("other");
    const otherCreation = await t.call("POST", "/api/v1/games/example/creations", {
      cookie: other,
      body: { kind: "look", data: { v: 1, look: {} } },
    });
    const otherCid = otherCreation.json.item.id;
    assert.equal((await t.call("POST", `/api/v1/games/example/creations/${otherCid}/publish`, { cookie: other, body: { tags: ["a"] } })).status, 200);
    assert.equal((await t.call("POST", `/api/v1/games/example/showcase/${otherCid}/vote`, { cookie, body: { value: 1 } })).status, 200);
    assert.equal((await t.call("POST", `/api/v1/games/example/showcase/${cid}/vote`, { cookie: other, body: { value: 1 } })).status, 200);

    const seenPatch = { base: { intro_done: 1 }, places: { goals: { intro_done: 1 } } };
    assert.equal((await t.call("PATCH", "/api/v1/games/example/seen", { cookie, body: seenPatch })).status, 200);

    // Before: progress, history, seen, defs and summaries all there.
    let g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
    assert.equal(g.state.milestones.ch1_clear.done, true);
    assert.equal(g.catalogue.milestones.at(-1).id, "mod_boss");
    assert.ok(g.summary.milestones_done > 0);
    assert.equal((await t.call("GET", "/api/v1/games/example/days", { cookie })).json.days.length > 0, true);
    assert.ok((await t.call("GET", "/api/v1/games/example/timeline", { cookie })).json.events.length >= 3);
    assert.ok((await t.call("GET", "/api/v1/games/example/seen", { cookie })).json.seen);

    r = await t.call("DELETE", "/api/v1/me/progress", { cookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    // Idempotent.
    assert.deepEqual((await t.call("DELETE", "/api/v1/me/progress", { cookie })).json, { ok: true });

    // Progress, history and seen are gone; defs stay.
    g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
    assert.deepEqual(g.state.milestones, {});
    assert.deepEqual(g.state.stats, {});
    assert.deepEqual(g.state.achievements, {});
    assert.equal(g.catalogue.milestones.at(-1).id, "mod_boss");
    assert.equal(g.catalogue.milestones.at(-1).title, "Mod boss");
    assert.equal(g.summary.milestones_done, 0);
    assert.equal(g.guest, undefined, "still paired");
    assert.deepEqual((await t.call("GET", "/api/v1/games/example/days", { cookie })).json.days, []);
    const tl = (await t.call("GET", "/api/v1/games/example/timeline", { cookie })).json;
    assert.deepEqual([tl.events, tl.stats], [[], []]);
    assert.equal((await t.call("GET", "/api/v1/games/example/seen", { cookie })).json.seen, null);

    // Devices, cloud saves, screenshots, creations and votes are kept.
    const devices = (await t.call("GET", "/api/v1/devices", { cookie })).json.devices;
    assert.equal(devices.length, 1);
    const devState = await t.call("POST", "/api/v1/device/state", { body: { device_token: token } });
    assert.equal(devState.status, 200);
    assert.deepEqual(devState.json.state.milestones, {});
    assert.deepEqual(devState.json.state.stats, {});
    const saves = (await t.call("GET", "/api/v1/saves", { cookie })).json.games;
    assert.equal(saves[0].game_id, "example");
    assert.equal(saves[0].head, 1);
    assert.equal((await t.call("GET", "/api/v1/saves/example/1", { cookie })).status, 200);
    const shots = (await t.call("GET", "/api/v1/games/example/screenshots", { cookie })).json.screenshots;
    assert.equal(shots.length, 1);
    assert.equal((await t.call("GET", shots[0].url, { cookie })).status, 200);
    const mine = (await t.call("GET", "/api/v1/games/example/creations", { cookie })).json.items;
    assert.deepEqual(mine.map((x: { id: string }) => x.id), [cid]);
    const minePub = await t.call("GET", `/api/v1/games/example/showcase/${cid}`, { cookie: other });
    assert.equal(minePub.status, 200);
    assert.equal(minePub.json.item.score, 2);
    const otherPub = await t.call("GET", `/api/v1/games/example/showcase/${otherCid}`, { cookie });
    assert.equal(otherPub.status, 200);
    assert.equal(otherPub.json.item.my_vote, 1);
    assert.equal(otherPub.json.item.score, 2);

    // The next full sync (a game open) rebuilds the progress from the save.
    r = await sync(t, token, { full: true, state });
    assert.equal(r.status, 200);
    g = (await t.call("GET", "/api/v1/games/example", { cookie })).json;
    assert.equal(g.state.milestones.ch1_clear.done, true);
    assert.equal(g.state.milestones.mod_boss.done, true);
    assert.equal(g.catalogue.milestones.at(-1).id, "mod_boss");
    assert.ok(g.summary.milestones_done > 0);
    assert.ok((await t.call("GET", "/api/v1/games/example/timeline", { cookie })).json.events.length >= 3);
  } finally {
    await t.close();
  }
});

test("erasing progress leaves other players alone and invalidates the community cache", async () => {
  const t = mk({ RCOMP_AGG_MIN_PLAYERS: "2" });
  try {
    const player = async (name: string) => {
      const cookie = await t.login(name);
      const { token } = await t.pair(cookie, "example");
      await sync(t, token, { full: true, state: { milestones: { cave: { done: true, at: NOW - 10 } } } });
      return cookie;
    };
    const a = await player("a");
    const b = await player("b");
    const before = (await t.call("GET", "/api/v1/games/example/aggregate", { cookie: a })).json;
    assert.equal(before.available, true);
    assert.equal(before.players, 2);
    assert.equal(before.milestones.cave, 100);

    assert.equal((await t.call("DELETE", "/api/v1/me/progress", { cookie: a })).status, 200);
    // The cached aggregate was dropped, so the erased progress no longer counts at once.
    const after = (await t.call("GET", "/api/v1/games/example/aggregate", { cookie: b })).json;
    assert.equal(after.players, 2);
    assert.equal(after.milestones.cave, 50);
    // The other player's own progress is untouched.
    const otherGame = (await t.call("GET", "/api/v1/games/example", { cookie: b })).json;
    assert.equal(otherGame.state.milestones.cave.done, true);
  } finally {
    await t.close();
  }
});
