import assert from "node:assert/strict";
import test from "node:test";
import { SAVE_KEEP, SLOT_KEEP, saveHash } from "../src/cloudsave.js";
import { mk } from "./helpers.js";

test("saveHash is the client's blob_hash (core.c), on a whole save too", () => {
  assert.equal(saveHash(new Uint8Array([])), "14650fb0739d0383");
  assert.equal(saveHash(new Uint8Array([0x61])), "44bd8ad473cd9907");
  // The C client's value for these 64 KiB (an LCG, seed 1).
  const b = new Uint8Array(65536);
  let x = 1;
  for (let i = 0; i < b.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    b[i] = (x >>> 16) & 255;
  }
  assert.equal(saveHash(b), "fb0fc5680223d937");
});

test("cloud saves: an unpaired device no longer holds the save", async () => {
  const t = mk();
  try {
    t.ctx.packs.get("auth")!.cloud_save = true;
    const ck = await t.login();
    const call = (tok: string, op: string, body: object = {}) => t.call("POST", `/api/v1/device/save/${op}`, { body: { device_token: tok, ...body } });
    const data = (x: number) => Buffer.from([x]).toString("base64");
    const pc = (await t.pair(ck, "auth")).token;
    const phone = (await t.pair(ck, "auth")).token;
    assert.equal((await call(pc, "put", { base_rev: 0, data: data(1) })).json.holder.mine, true);
    assert.equal((await call(phone, "put", { base_rev: 1, data: data(2) })).status, 409);

    // Paired again, the PC is another device: its old self is not in its way, nor in the app's list.
    assert.equal((await t.call("POST", "/api/v1/device/unpair", { body: { device_token: pc } })).status, 200);
    const again = (await t.pair(ck, "auth")).token;
    assert.equal((await call(again, "head")).json.holder, null);
    assert.equal((await t.call("GET", "/api/v1/saves", { cookie: ck })).json.games[0].holder, null);
    const r = await call(again, "put", { base_rev: 1, data: data(3) });
    assert.equal(r.status, 200);
    assert.equal(r.json.holder.mine, true);
    // It holds the save as any device does.
    assert.equal((await call(phone, "put", { base_rev: r.json.rev, data: data(4) })).status, 409);
  } finally {
    await t.close();
  }
});

test("cloud saves: head, holder, conflicts, backups, restore", async () => {
  const t = mk();
  try {
    const pack = t.ctx.packs.get("auth")!;
    const ck = await t.login();
    const pc = (await t.pair(ck, "auth")).token;
    const phone = (await t.pair(ck, "auth")).token;
    const call = (tok: string, op: string, body: object = {}) => t.call("POST", `/api/v1/device/save/${op}`, { body: { device_token: tok, ...body } });
    const data = (...x: number[]) => Buffer.from(x).toString("base64");

    // Off until the pack turns it on.
    assert.equal((await call(pc, "head")).status, 404);
    pack.cloud_save = true;
    assert.deepEqual((await call(pc, "head")).json, { ok: true, head: null, holder: null });

    // The first save becomes the head, and its uploader the holder.
    let r = await call(pc, "put", { base_rev: 0, data: data(1, 2, 3), saved_at: 100 });
    assert.equal(r.status, 200);
    assert.equal(r.json.rev, 1);
    assert.equal(r.json.holder.mine, true);
    assert.equal(r.json.head.hash, saveHash(new Uint8Array([1, 2, 3])));
    // The same bytes again are no new revision.
    assert.equal((await call(pc, "put", { base_rev: 1, data: data(1, 2, 3) })).json.rev, 1);
    // The phone is not the holder: its save does not move the head.
    r = await call(phone, "put", { base_rev: 1, data: data(9), saved_at: 50 });
    assert.equal(r.status, 409);
    assert.equal(r.json.holder.mine, false);
    // It claims, with the head it has: now the PC is not the holder.
    r = await call(phone, "claim", { base_rev: 1 });
    assert.equal(r.json.granted, true);
    assert.equal((await call(pc, "head")).json.holder.mine, false);
    assert.equal((await call(phone, "put", { base_rev: 1, data: data(4), saved_at: 200 })).json.rev, 2);
    // The PC's stale save: refused as head, kept as a backup (once).
    assert.equal((await call(pc, "put", { base_rev: 1, data: data(5), saved_at: 210 })).status, 409);
    assert.equal((await call(pc, "put", { as: "backup", base_rev: 1, data: data(5), saved_at: 210 })).json.rev, 3);
    assert.equal((await call(pc, "put", { as: "backup", base_rev: 1, data: data(5) })).json.rev, 3);
    assert.equal((await call(pc, "head")).json.head.rev, 2);
    // A claim from an old revision is not granted, unless the bytes are the head's.
    assert.equal((await call(pc, "claim", { base_rev: 1 })).json.granted, false);
    assert.equal((await call(pc, "claim", { base_rev: 1, hash: saveHash(new Uint8Array([4])) })).json.granted, true);
    // force puts a newer save of the device's own over the head.
    r = await call(phone, "put", { base_rev: 1, data: data(6), saved_at: 300, force: true });
    assert.equal(r.json.rev, 4);
    assert.equal(r.json.holder.mine, true);
    const got = await call(pc, "get", { rev: 4 });
    assert.equal(got.json.data, data(6));
    assert.equal(got.json.saved_at, 300);

    // The app lists them, downloads one and restores one as a new head no device holds.
    const list = (await t.call("GET", "/api/v1/saves", { cookie: ck })).json.games[0];
    assert.equal(list.head, 4);
    assert.deepEqual(list.saves.map((s: { rev: number; kind: string }) => `${s.rev}${s.kind[0]}`), ["4f", "3b", "2s", "1s"]);
    const dl = await t.call("GET", "/api/v1/saves/auth/2", { cookie: ck });
    assert.deepEqual([...new Uint8Array(await dl.res.arrayBuffer())], [4]);
    const origin = new URL(t.ctx.cfg.publicUrl).origin;
    r = await t.call("POST", "/api/v1/saves/auth/2/restore", { cookie: ck, headers: { origin } });
    assert.equal(r.json.rev, 5);
    r = await call(phone, "head");
    assert.equal(r.json.head.hash, saveHash(new Uint8Array([4])));
    assert.equal(r.json.holder, null);
    assert.equal((await t.call("GET", "/api/v1/saves/auth/2", { cookie: await t.login("bob") })).status, 404);

    // Only the newest are kept, and never the head.
    for (let i = 0; i < SAVE_KEEP + 5; i++) await call(pc, "put", { as: "backup", data: data(100 + i) });
    const left = (await t.call("GET", "/api/v1/saves", { cookie: ck })).json.games[0].saves as { rev: number }[];
    assert.equal(left.length, SAVE_KEEP + 1);
    assert.ok(left.some((s) => s.rev === 5));
  } finally {
    await t.close();
  }
});

test("cloud saves: a game with several slots keeps a head and revisions per slot, held by no device", async () => {
  const t = mk({ RCOMP_BUILD_APP: "0123456789abcdef0123+", RCOMP_BUILD_MODULE: "nonsense" });
  try {
    t.ctx.packs.get("auth")!.cloud_save = { slots: 3, ext: "zip" };
    const ck = await t.login();
    const pc = (await t.pair(ck, "auth")).token;
    const phone = (await t.pair(ck, "auth")).token;
    const call = (tok: string, op: string, body: object = {}) => t.call("POST", `/api/v1/device/save/${op}`, { body: { device_token: tok, ...body } });
    const data = (x: number) => Buffer.from([x]).toString("base64");

    for (const slot of [3, -1, 1.5, "1"]) assert.equal((await call(pc, "head", { slot })).json.error, "bad_slot");
    assert.deepEqual((await call(pc, "heads")).json.slots, []);
    assert.equal((await call(pc, "put", { slot: 0, base_rev: 0, data: data(1) })).json.rev, 1);
    assert.equal((await call(pc, "put", { slot: 2, base_rev: 0, data: data(2) })).json.rev, 2);
    assert.deepEqual((await call(phone, "heads")).json.slots.map((s: { slot: number; holder: unknown; head: { rev: number } }) => [s.slot, s.head.rev, s.holder]), [[0, 1, null], [2, 2, null]]);
    assert.equal((await call(phone, "head", { slot: 1 })).json.head, null);
    // A slot's revision is not another slot's.
    assert.equal((await call(phone, "get", { slot: 0, rev: 2 })).status, 404);
    assert.equal((await call(phone, "get", { slot: 2, rev: 2 })).json.data, data(2));

    // Any device moves a slot on from its head, and only from it; the other slots stay.
    assert.equal((await call(phone, "put", { slot: 2, base_rev: 2, data: data(3) })).json.rev, 3);
    assert.equal((await call(pc, "put", { slot: 2, base_rev: 2, data: data(4) })).status, 409);
    assert.equal((await call(pc, "put", { slot: 2, base_rev: 2, data: data(4), force: true })).json.rev, 4);
    assert.equal((await call(pc, "head", { slot: 0 })).json.head.rev, 1);

    // The app: one entry per slot in use, restored in its own slot, files named by slot.
    const list = async () => (await t.call("GET", "/api/v1/saves", { cookie: ck })).json.games as { slot: number; slots: number; head: number; saves: { rev: number }[] }[];
    assert.deepEqual((await list()).map((g) => [g.slot, g.slots, g.head, g.saves.length]), [[0, 3, 1, 1], [2, 3, 4, 3]]);
    const dl = await t.call("GET", "/api/v1/saves/auth/3", { cookie: ck });
    assert.match(dl.res.headers.get("content-disposition")!, /"auth-slot03-\d{8}-\d{6}\.zip"/);
    const origin = new URL(t.ctx.cfg.publicUrl).origin;
    assert.equal((await t.call("POST", "/api/v1/saves/auth/2/restore", { cookie: ck, headers: { origin } })).json.rev, 5);
    assert.deepEqual((await list()).map((g) => g.head), [1, 5]);

    // One slot's backups never push out another's.
    for (let i = 0; i < SLOT_KEEP + 5; i++) await call(pc, "put", { slot: 2, as: "backup", data: data(100 + i) });
    assert.deepEqual((await list()).map((g) => g.saves.length), [1, SLOT_KEEP + 1]);

    assert.deepEqual((await t.call("GET", "/api/v1/config")).json.build, { app: "0123456789ab+", module: "" });
  } finally {
    await t.close();
  }
});
