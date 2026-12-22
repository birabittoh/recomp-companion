import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { RELAY_IDLE_MS, RelayStore } from "../src/relay.js";
import { sha256Hex } from "../src/util.js";
import { type T, mk } from "./helpers.js";

const MODS = "left claw of a mod";
const b64 = (s: string) => Buffer.from(s).toString("base64");
const sha = (s: string) => sha256Hex(Buffer.from(s));

function setup(t: T) {
  const file = path.join(t.ctx.cfg.packsDir, "auth", "relay.json");
  let n = 0;
  return {
    write: (text: string) => {
      fs.writeFileSync(file, text);
      fs.utimesSync(file, ++n, n);
    },
    approve(...docs: string[]) {
      this.write(JSON.stringify({ mods: docs.map((d) => ({ sha256: sha(d), title: "x" })) }));
    },
    player: async (name: string) => {
      const cookie = await t.login(name);
      const { token } = await t.pair(cookie, "auth");
      const post = (p: string, body: object) => t.call("POST", `/api/v1/device/${p}`, { body: { device_token: token, ...body } });
      return {
        sync: (relay?: object, more: object = {}, full = false) => post("sync", { game_id: "auth", full, state: { ...more, ...(relay && { relay }) } }),
        /** Says it has the document; what the server makes of it. */
        has: async (doc: string | null) => (await post("sync", { game_id: "auth", full: true, state: { relay: { mods: doc === null ? null : sha(doc) } } })).json.relay.mods,
        send: async (doc: string, name = "mods") => (await post("relay", { name, data: b64(doc) })).status,
        ping: async () => (await post("ping", {})).json.relay,
        unpair: () => post("unpair", {}),
        state: async () => (await t.call("GET", "/api/v1/games/auth", { cookie })).json.state.relay,
        bytes: async () => {
          const r = await t.call("GET", "/api/v1/games/auth/relay/mods", { cookie });
          return r.status === 200 ? Buffer.from(await r.res.arrayBuffer()).toString() : r.status;
        },
      };
    },
  };
}

test("only approved documents are asked for and taken, and no table has them", async () => {
  const t = mk();
  try {
    const s = setup(t);
    const ann = await s.player("ann");
    assert.equal(await ann.has(MODS), "refused", "no list: nothing is approved");
    assert.equal(await ann.send(MODS), 403);
    assert.deepEqual([t.ctx.relay.docs.size, await ann.state(), await ann.bytes()], [0, { mods: null }, 404]);
    // Approved while the game runs: its next ping hears of it.
    s.approve(MODS);
    assert.deepEqual(await ann.ping(), { mods: "send" });
    assert.equal(await ann.state(), undefined, "not here yet: nothing is said");
    assert.equal(await ann.send("anything else"), 403);
    assert.equal(await ann.send(MODS, "other"), 403, "approved for its name only");
    assert.equal(await ann.send(MODS), 200);
    assert.deepEqual(await ann.ping(), { mods: "held" });
    assert.equal((await ann.state()).mods.size, MODS.length);
    assert.equal(await ann.bytes(), MODS);
    await ann.sync(undefined, { blobs: { save: b64("s") } });
    const all = JSON.stringify([await t.ctx.db.prepare("SELECT * FROM devices").all(), await t.ctx.db.prepare("SELECT * FROM game_state").all()]);
    assert.ok(all.includes(b64("s")) && !all.includes(b64(MODS)) && !all.includes(sha(MODS)) && !all.includes("relay"));
    // Taken off the list: gone at once. A broken list keeps the last good one.
    s.write("{");
    assert.equal(await ann.bytes(), MODS);
    s.approve("another");
    assert.deepEqual([await ann.bytes(), await ann.state(), t.ctx.relay.docs.size], [404, { mods: null }, 0]);
  } finally {
    await t.close();
  }
});

test("one player sends a document, the others only its hash", async () => {
  const t = mk();
  try {
    const s = setup(t);
    s.approve(MODS, "other");
    const [ann, bob] = [await s.player("ann"), await s.player("bob")];
    assert.equal(await ann.has(MODS), "send");
    await ann.send(MODS);
    assert.equal(await bob.bytes(), 404, "a player sees what their own game has");
    assert.equal(await bob.has(MODS), "held");
    assert.equal(await bob.bytes(), MODS);
    assert.equal(t.ctx.relay.docs.size, 1);
    assert.equal(await bob.has("other"), "send");
    assert.deepEqual([await ann.bytes(), await bob.bytes()], [MODS, 404]);
    assert.equal(await bob.has(null), "none");
    assert.deepEqual(await bob.state(), { mods: null });
    await bob.sync(undefined, {}, true);
    assert.equal(await bob.state(), undefined);
    // Silent for long, or a server that restarted: the device is told nothing and says it again.
    const now = t.ctx.now;
    t.ctx.now = () => now() + RELAY_IDLE_MS + 1;
    assert.equal(await ann.state(), undefined);
    assert.deepEqual(await ann.ping(), {});
    assert.equal(await ann.has(MODS), "held", "the document outlives the device");
    t.ctx.relay = new RelayStore(t.ctx.cfg.packsDir);
    assert.deepEqual(await ann.ping(), {});
    assert.equal(await ann.has(MODS), "send");
    await ann.unpair();
    assert.equal(t.ctx.relay.devices.size, 0);
  } finally {
    await t.close();
  }
});

test("malformed relay requests are refused", async () => {
  const t = mk();
  try {
    const s = setup(t);
    const big = "x".repeat(130_000);
    s.approve(big);
    const p = await s.player("ann");
    for (const relay of [{ mods: "!!" }, { mods: b64(MODS) }, { mods: 5 }, { "No!": sha(MODS) }, []]) assert.equal((await p.sync(relay)).status, 400);
    assert.equal((await p.sync(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`m${i}`, sha(MODS)])))).status, 413);
    assert.equal(await p.send(big), 200);
    assert.equal(await p.send("x".repeat(132_000)), 413);
    assert.equal((await t.call("POST", "/api/v1/device/relay", { body: { name: "mods", data: b64(MODS) } })).status, 401);
  } finally {
    await t.close();
  }
});
