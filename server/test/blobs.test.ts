import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readOk, readValue, type Read } from "../src/derive.js";
import { validatePack } from "../src/packs.js";
import { fixGoalShots } from "../src/shots.js";
import { mk, shotBody } from "./helpers.js";

const b = new Uint8Array([0x05, 0x00, 0xff, 0x01, 1, 0, 3, 0, 9, 0]);
const rd = (r: Omit<Read, "blob">) => readValue({ s: b }, { blob: "s", ...r });

test("readValue: integers, fields, bit counts and records", () => {
  assert.equal(rd({ at: 2, type: "u16" }), 0x1ff);
  assert.equal(rd({ at: 2, type: "u16", shift: 4, bits: 5 }), 0x1f);
  assert.equal(rd({ at: 0, type: "bits", shift: 1, bits: 23 }), 9);
  assert.equal(rd({ at: 4, type: "u16", count: 3, stride: 2, min: 3 }), 2);
  assert.equal(rd({ at: 4, type: "u16", count: 3, stride: 2, agg: "max" }), 9);
  assert.equal(rd({ at: 4, type: "u16", count: 3, stride: 2, agg: "sum", count_from: { at: 4 } }), 1);
  assert.equal(rd({ at: 4, type: "u16", count: 3, stride: 2, agg: "sum", count_from: [{ at: 4 }, { at: 4 }] }), 1 + rd({ at: 6, type: "u16" })!);
  assert.ok(readOk({ blob: "s", at: 0, count: 2, count_from: [{ at: 0 }, { at: 1 }] }) && !readOk({ blob: "s", at: 0, count: 2, count_from: [] }));
  assert.equal(rd({ at: 0, scale: 60, plus: [{ blob: "s", at: 4 }] }), 301);
  assert.equal(rd({ at: 0, min: 5, max: 5 }), 1);
  assert.equal(rd({ at: 9, type: "u16" }), undefined);
  assert.equal(readValue({}, { blob: "s", at: 0 }), undefined);
  assert.ok(readOk({ blob: "s", at: 0 }) && !readOk({ blob: "s", at: -1 }) && !readOk({ at: 0 }) && !readOk({ blob: "s", at: 0, type: "i8" }));
});

test("the server and the PWA share one derive.ts", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8").replace(/\r/g, "");
  assert.equal(read("pwa/src/derive.ts"), read("server/src/derive.ts"));
});

test("packs: custom pages, marker kinds and reads are validated", () => {
  const base = { schema: 1, id: "g", title: "G" };
  const errs = (x: object) => validatePack({ ...base, ...x }, "g").errors;
  assert.deepEqual(errs({ pages: [{ id: "a", type: "custom", component: "x", data: { any: 1 } }], marker_kinds: [{ id: "tree", label: "Trees", color: "#0f0", spoiler: "plain" }], flags_read: { blob: "s", at: 0, bytes: 4, first: 0 } }), []);
  assert.equal(errs({ pages: [{ id: "a", type: "custom" }] }).length, 1);
  const spot = (shown: unknown) => errs({ maps: [{ id: "a", image: "a.png", width: 1, height: 1, markers: [{ x: 0, y: 0, shown }] }] }).filter((e) => e.includes("bad shown")).length;
  assert.deepEqual([spot([{ blob: "s", at: 0, max: 0 }]), spot([]), spot([{ at: 0 }]), spot("x")], [0, 1, 1, 1]);
  assert.equal(errs({ marker_kinds: [{ id: "T", label: "x" }] }).length, 1);
  assert.equal(errs({ milestones: [{ id: "m", title: "m", read: { blob: "s" } }] }).length, 1);
  assert.deepEqual(errs({ milestones: [{ id: "m", title: "m", start: 1, link: { page: "monsters", id: "1" } }] }), []);
  assert.equal(errs({ milestones: [{ id: "m", title: "m", start: "1" }] }).length, 1);
  assert.deepEqual(errs({ milestones: [{ id: "m", title: "m", link: { page: "monsters", id: "1", params: { version: "2" } } }] }), []);
  assert.equal(errs({ milestones: [{ id: "m", title: "m", link: { page: "monsters", id: "1", params: { version: 2 } } }] }).length, 1);
  assert.equal(errs({ milestones: [{ id: "m", title: "m", link: { page: "Monsters!", id: "1" } }] }).length, 1);
  assert.equal(errs({ milestones: [{ id: "m", title: "m", link: { page: "monsters" } }] }).length, 1);
});

test("blobs drive milestones, stats and flags, and are fetched apart", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("auth")!;
    pack.milestones.push({ id: "kills", title: "Kills", total: 10, read: { blob: "save", at: 0 } }, { id: "key", title: "Key", read: { blob: "save", at: 1, bits: 1 } });
    pack.stats.push({ id: "gold", title: "Gold", read: { blob: "save", at: 2, type: "u16" } });
    pack.flags_read = { blob: "save", at: 4, bytes: 1, first: 100 };
    const ck = await t.login();
    const { token } = await t.pair(ck, "auth");
    const sync = (state: object, full = false) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", full, state } });
    const blob = (...x: number[]) => ({ blobs: { save: Buffer.from(x).toString("base64") } });
    assert.equal((await sync(blob(4, 1, 0x10, 1, 2), true)).status, 200);
    let g = (await t.call("GET", "/api/v1/games/auth", { cookie: ck })).json;
    assert.deepEqual(g.state.milestones.kills, { done: false, progress: 4, at: 0 });
    assert.equal(g.state.milestones.key.done, true);
    assert.equal(g.state.stats.gold, 0x110);
    assert.deepEqual(g.state.flags, { first: 100, bits: "Ag==" });
    assert.equal(g.state.blobs.save.size, 5);
    assert.equal(g.state.blobs.save.data, undefined);
    // The first blob is the baseline; what changes later is an event.
    const events = async () => (await t.call("GET", "/api/v1/games/auth/timeline", { cookie: ck })).json.events.map((e: { id: string }) => e.id);
    assert.deepEqual(await events(), []);
    await sync(blob(12, 0, 0, 0, 0));
    assert.deepEqual(await events(), ["kills"]);
    // Loading an older save lowers stats, not milestones; a full sync with no save keeps both.
    await sync({}, true);
    g = (await t.call("GET", "/api/v1/games/auth", { cookie: ck })).json;
    assert.ok(g.state.milestones.kills.done && g.state.milestones.key.done);
    assert.equal(g.state.stats.gold, 0);
    const raw = await t.call("GET", `/api/v1/games/auth/blobs/save?v=${g.state.blobs.save.hash}`, { cookie: ck });
    assert.deepEqual([...new Uint8Array(await raw.res.arrayBuffer())], [12, 0, 0, 0, 0]);
    assert.equal((await t.call("GET", "/api/v1/games/auth/blobs/constructor", { cookie: ck })).status, 404);
    assert.equal((await t.call("GET", "/api/v1/games/auth/blobs/save", { cookie: await t.login("bob") })).status, 404);
    assert.equal((await sync({ blobs: { save: "!!" } })).status, 400);
    assert.equal((await sync({ blobs: { save: Buffer.alloc(200_000).toString("base64") } })).status, 413);
  } finally {
    await t.close();
  }
});

test("a milestone tells what the newest blob says where the kept progress is higher", async () => {
  const t = mk();
  try {
    t.ctx.packs.get("auth")!.milestones.push({ id: "kills", title: "Kills", total: 10, read: { blob: "save", at: 0 } });
    const ck = await t.login();
    const pc = await t.pair(ck, "auth");
    const phone = await t.pair(ck, "auth");
    const sync = (token: string, x: number) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", state: { blobs: { save: Buffer.from([x]).toString("base64") } } } });
    const kills = async () => (await t.call("GET", "/api/v1/games/auth", { cookie: ck })).json.state.milestones.kills;
    await sync(pc.token, 6);
    assert.deepEqual(await kills(), { done: false, progress: 6, at: 0 });
    t.clock.t += 60_000;
    await sync(phone.token, 5);
    assert.deepEqual(await kills(), { done: false, progress: 6, at: 0, now: { done: false, progress: 5 } });
  } finally {
    await t.close();
  }
});

test("event_shots: goals read from a blob ask the device for a picture, attached to their events", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("auth")!;
    pack.milestones.push({ id: "kills", title: "Kills", total: 10, read: { blob: "save", at: 0 } });
    const ck = await t.login();
    const { token } = await t.pair(ck, "auth");
    const sync = async (x: number, more: object = {}) =>
      (await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", state: { blobs: { save: Buffer.from([x]).toString("base64") } }, ...more } })).json;
    const asks = (r: { requests: { type: string; params: { for?: string } }[] }) => r.requests.filter((q) => q.type === "screenshot");
    assert.deepEqual(asks(await sync(1)), []);
    assert.deepEqual(asks(await sync(12)), [], "off unless the pack asks");
    pack.event_shots = true;
    pack.milestones.push({ id: "more", title: "More", total: 20, read: { blob: "save", at: 0 } });
    assert.deepEqual(asks(await sync(1)), [], "the baseline was set");
    const [q] = asks(await sync(25)) as unknown as { id: string; params: { for: string } }[];
    assert.equal(q.params.for, "milestone:more");
    const shot = (await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { kind: "manual", trigger: "remote" }) })).json.id;
    await sync(25, { responses: [{ id: q.id, ok: true, data: { shot_id: shot } }] });
    const evs = (await t.call("GET", "/api/v1/games/auth/timeline", { cookie: ck })).json.events;
    assert.equal(evs.find((e: { id: string }) => e.id === "more").shot.id, shot);
    const gallery = async () => (await t.call("GET", "/api/v1/games/auth/screenshots", { cookie: ck })).json.screenshots;
    assert.deepEqual((await gallery()).map((s: { kind: string; trigger: string }) => [s.kind, s.trigger]), [["auto", "milestone:more"]], "a goal's shot is an automatic one");
    assert.deepEqual(evs.find((e: { id: string }) => e.id === "more").shot, (await gallery())[0], "the timeline gives the shot the gallery does");
    // One the player asks for stays manual, also while a goal's request is open.
    pack.milestones.push({ id: "both", title: "Both", total: 30, read: { blob: "save", at: 0 } });
    await t.call("POST", "/api/v1/games/auth/requests", { cookie: ck, body: { type: "screenshot", params: {} } });
    const two = asks(await sync(35)) as unknown as { id: string; params: { for?: string } }[];
    assert.equal(two.length, 2);
    const ids: Record<string, string> = {};
    for (const r of two) ids[r.params.for ?? "own"] = (await t.call("POST", "/api/v1/device/screenshot", { body: shotBody(token, { kind: "manual", trigger: "remote" }) })).json.id;
    await sync(35, { responses: two.map((r) => ({ id: r.id, ok: true, data: { shot_id: ids[r.params.for ?? "own"] } })) });
    const kindOf = async (id: string) => (await gallery()).find((s: { id: string }) => s.id === id).kind;
    assert.equal(await kindOf(ids["milestone:both"]!), "auto");
    assert.equal(await kindOf(ids.own!), "manual");
    // Stored by an older server: put right at startup.
    await t.ctx.db.prepare("UPDATE screenshots SET kind = 'manual', trig = 'remote'").run();
    assert.equal(await fixGoalShots(t.ctx), 2);
    assert.equal(await kindOf(shot), "auto");
    assert.equal(await kindOf(ids.own!), "manual");
    assert.equal(evs.find((e: { id: string }) => e.id === "kills").shot, undefined);
    assert.ok(validatePack({ schema: 1, id: "p", title: "P", event_shots: 1 }, "p").errors.includes("event_shots must be a boolean"));
  } finally {
    await t.close();
  }
});

test("steps: one goal, an event per step passed, titled with the step", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("auth")!;
    pack.milestones.push({ id: "medals", title: "Medals", total: 10, steps: [1, 4, 10], read: { blob: "save", at: 0 } });
    const ck = await t.login();
    const { token } = await t.pair(ck, "auth");
    const sync = (x: number) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", state: { blobs: { save: Buffer.from([x]).toString("base64") } } } });
    const events = async () => (await t.call("GET", "/api/v1/games/auth/timeline", { cookie: ck })).json.events.map((e: { id: string; title: string }) => `${e.id}=${e.title}`);
    await sync(2);
    assert.deepEqual(await events(), [], "what the first save holds is the baseline");
    await sync(12);
    assert.deepEqual((await events()).sort(), ["medals@10=Medals: 10", "medals@4=Medals: 4"]);
    await sync(3);
    await sync(12);
    assert.equal((await events()).length, 2, "milestones are sticky: no step comes twice");
    const errs = (steps: unknown, total?: number) => validatePack({ schema: 1, id: "p", title: "P", milestones: [{ id: "m", title: "M", steps, total }] }, "p").errors;
    assert.deepEqual(errs([1, 5], 5), []);
    assert.equal(errs([5, 1]).length, 1);
    assert.equal(errs([1, 5], 4).length, 1);
  } finally {
    await t.close();
  }
});

test("a blob can be sent as what changed in it", async () => {
  const t = mk();
  try {
    const ck = await t.login();
    const { token } = await t.pair(ck, "auth");
    const sync = (save: unknown) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", state: { blobs: { save } } } });
    const now = async () => (await t.call("GET", "/api/v1/games/auth", { cookie: ck })).json.state.blobs.save;
    const b64 = (...x: number[]) => Buffer.from(x).toString("base64");
    const first = await sync(b64(1, 2, 3, 4, 5));
    assert.equal(first.json.blob_patch, true);
    const from = (await now()).hash;
    assert.equal((await sync({ from, patch: [1, b64(9), 3, b64(7, 8)] })).status, 200);
    const after = await now();
    await sync(b64(1, 9, 3, 7, 8));
    assert.equal((await now()).hash, after.hash);
    assert.deepEqual([after.size, after.hash === from], [5, false]);
    assert.equal((await sync({ from, patch: [0, b64(1)] })).status, 409);
    for (const patch of [[4, b64(1, 2)], [-1, b64(1)], [0], [], ["0", b64(1)], [0, "?"]]) assert.equal((await sync({ from: after.hash, patch })).status, 400);
    assert.equal((await now()).hash, after.hash);
  } finally {
    await t.close();
  }
});

test("lowers: a goal goes down with the newest blob, on any device; its history stays", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("auth")!;
    pack.milestones.push({ id: "titles", title: "Titles", total: 10, steps: [2, 5, 10], lowers: true, read: { blob: "save", at: 0 } });
    pack.milestones.push({ id: "kills", title: "Kills", total: 10, read: { blob: "save", at: 0 } });
    const ck = await t.login();
    const one = (await t.pair(ck, "auth")).token;
    const two = (await t.pair(ck, "auth")).token;
    const sync = (token: string, n: number) => t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", state: { blobs: { save: Buffer.from([n]).toString("base64") } } } });
    const goals = async () => (await t.call("GET", "/api/v1/games/auth", { cookie: ck })).json.state.milestones;
    const events = async () => (await t.call("GET", "/api/v1/games/auth/timeline", { cookie: ck })).json.events.map((e: { id: string }) => e.id).filter((id: string) => id.startsWith("titles"));
    await sync(one, 1);
    await sync(one, 10);
    assert.equal((await goals()).titles.done, true);
    const steps = await events();
    assert.equal(steps.length, 3);
    await sync(one, 3);
    assert.deepEqual((await goals()).titles, { done: false, progress: 3, at: 0 });
    assert.equal((await goals()).kills.done, true);
    await sync(one, 6);
    assert.equal((await goals()).titles.progress, 6);
    assert.deepEqual(await events(), steps);
    // Another device, with the newest save, has fewer.
    t.clock.t += 5000;
    await sync(two, 4);
    assert.equal((await goals()).titles.progress, 4);
    const errs = (x: object) => validatePack({ schema: 1, id: "g", title: "G", milestones: [{ id: "m", title: "m", ...x }] }, "g").errors;
    assert.deepEqual(errs({ lowers: true, read: { blob: "s", at: 0 } }), []);
    assert.equal(errs({ lowers: true }).length, 1);
  } finally {
    await t.close();
  }
});

test("per_day: each day the game reports the goal is one event and a picture; its progress counts the days", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("auth")!;
    pack.event_shots = true;
    pack.milestones.push({ id: "played", title: "Played", per_day: true });
    const ck = await t.login();
    const { token } = await t.pair(ck, "auth");
    const today = () => Math.floor(t.clock.t / 86400000);
    const sync = async (day: number | undefined, full = false) =>
      (await t.call("POST", "/api/v1/device/sync", { body: { device_token: token, game_id: "auth", full, tz_offset_min: 0, state: day === undefined ? {} : { milestones: { played: { done: true, progress: day } } } } })).json;
    const asks = (r: { requests: { type: string; params: { for?: string } }[] }) => r.requests.filter((q) => q.type === "screenshot").map((q) => q.params.for);
    const goal = async () => (await t.call("GET", "/api/v1/games/auth", { cookie: ck })).json.state.milestones.played;
    const date = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10);
    const d0 = today();
    assert.deepEqual(asks(await sync(d0)), [`milestone:played@${date(d0)}`], "the first day is news too");
    assert.deepEqual(asks(await sync(d0)), [], "once a day");
    assert.equal((await goal()).progress, 1);
    await sync(undefined, true);
    assert.equal((await goal()).progress, 1, "a full sync without it keeps it");
    t.clock.t += 86400000;
    assert.deepEqual(asks(await sync(d0)), [], "a resend after midnight is still the day before");
    assert.deepEqual(asks(await sync(d0 + 1)), [`milestone:played@${date(d0 + 1)}`]);
    assert.deepEqual(asks(await sync(d0 + 30)), [], "a day far from the server's is ignored");
    assert.deepEqual(await goal(), { done: true, progress: 2, at: (await goal()).at });
    const evs = (await t.call("GET", "/api/v1/games/auth/timeline", { cookie: ck })).json.events;
    assert.deepEqual(evs.map((e: { id: string; title: string }) => `${e.id}=${e.title}`), [`played@${date(d0 + 1)}=Played`]);
    const errs = (m: object) => validatePack({ schema: 1, id: "p", title: "P", milestones: [{ id: "m", title: "M", ...m }] }, "p").errors;
    assert.deepEqual(errs({ per_day: true }), []);
    assert.equal(errs({ per_day: true, total: 3 }).length, 1);
    assert.equal(errs({ per_day: 1 }).length, 1);
  } finally {
    await t.close();
  }
});
