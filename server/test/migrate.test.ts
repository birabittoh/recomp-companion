import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openDb, TABLES } from "../src/db.js";
import { mk, TEST_PG } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Rows as plain values, binary as hex, in a stable order. */
const dump = async (db: ReturnType<typeof openDb>, t: string): Promise<string[]> =>
  ((await db.prepare(`SELECT * FROM ${t}`).all()) as Record<string, unknown>[])
    .map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v]))))
    .sort();

test("a SQLite database is copied into Postgres as it is", { skip: !TEST_PG && "needs RCOMP_TEST_DATABASE_URL" }, async () => {
  const t = mk({ RCOMP_DATABASE_URL: "" });
  const schema = `m_${path.basename(t.dir).replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
  try {
    // Some of everything: a user, a paired device with state, a cloud save, events.
    t.ctx.packs.get("auth")!.cloud_save = true;
    const ck = await t.login();
    const tok = (await t.pair(ck, "auth")).token;
    const save = Buffer.from([0, 1, 2, 250, 255, 0]);
    assert.equal((await t.call("POST", "/api/v1/device/save/put", { body: { device_token: tok, base_rev: 0, data: save.toString("base64"), saved_at: 100 } })).status, 200);
    await t.call("POST", "/api/v1/device/sync", { body: { device_token: tok, game_id: "auth", full: true, state: { milestones: { first_step: { done: true } }, stats: { steps: 7 } } } });
    await t.call("PATCH", "/api/v1/games/auth/seen", { cookie: ck, body: { base: { first_step: 1 } } });

    const file = path.join(t.dir, "data", "companion.db");
    const env = { ...process.env, NODE_OPTIONS: "", RCOMP_DATABASE_URL: TEST_PG, RCOMP_DATABASE_SCHEMA: schema };
    const run = promisify(execFile);
    const out = await run(process.execPath, [path.join(here, "../src/migrate.js"), file], { env });
    assert.match(out.stdout, /done/);

    const pg = openDb({ dataDir: "", url: TEST_PG, schema });
    try {
      for (const tbl of TABLES) assert.deepEqual(await dump(pg, tbl), await dump(t.ctx.db, tbl), tbl);
      const s = (await pg.prepare("SELECT data FROM saves WHERE rev = 1").get()) as { data: Uint8Array };
      assert.deepEqual(Buffer.from(s.data), save);
      // A second copy over the filled database is refused.
      await assert.rejects(run(process.execPath, [path.join(here, "../src/migrate.js"), file], { env }), /not empty/);
    } finally {
      await pg.exec(`DROP SCHEMA ${schema} CASCADE`);
      await pg.close();
    }
  } finally {
    await t.close();
  }
});
