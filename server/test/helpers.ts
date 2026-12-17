import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp, type AppDeps, type Built } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PACKS = path.resolve(here, "../../../packs");

/**
 * Temp packs dir: "example" is the shipped pack minus the authoritative flag (the
 * non-authoritative test pack), "auth" is the shipped pack as is.
 */
function testPacks(dir: string): string {
  const out = path.join(dir, "packs");
  for (const [name, auth] of [["example", false], ["auth", true]] as const) {
    fs.cpSync(path.join(PACKS, "example"), path.join(out, name), { recursive: true });
    const f = path.join(out, name, "pack.json");
    const pack = JSON.parse(fs.readFileSync(f, "utf8"));
    pack.id = name;
    if (auth) pack.authoritative = true;
    else delete pack.authoritative;
    fs.writeFileSync(f, JSON.stringify(pack));
  }
  return out;
}

export interface T extends Built {
  dir: string;
  clock: { t: number };
  call(method: string, url: string, opts?: { body?: unknown; cookie?: string; headers?: Record<string, string> }): Promise<{ status: number; json: any; res: Response }>;
  login(name?: string): Promise<string>;
  pair(cookie: string, game?: string): Promise<{ token: string; code: string }>;
  close(): Promise<void>;
}

/** Set to a Postgres URL to run the tests there, each app in a schema of its own. */
export const TEST_PG = process.env.RCOMP_TEST_DATABASE_URL ?? "";

export function mk(env: Record<string, string> = {}, deps: AppDeps = {}): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rcomp-"));
  const cfg = loadConfig({
    RCOMP_DATA_DIR: path.join(dir, "data"),
    RCOMP_PACKS_DIR: testPacks(dir),
    RCOMP_DEV_LOGIN: "1",
    RCOMP_LOG_LEVEL: "silent",
    RCOMP_SESSION_SECRET: "test-secret",
    RCOMP_PUBLIC_URL: "http://localhost:8787",
    ...(TEST_PG ? { RCOMP_DATABASE_URL: TEST_PG, RCOMP_DATABASE_SCHEMA: `t_${path.basename(dir).replace(/[^a-z0-9]/gi, "").toLowerCase()}` } : {}),
    ...env,
  });
  const clock = { t: 1_800_000_000_000 };
  const b = buildApp(cfg, { now: () => clock.t, ...deps });
  const t: T = {
    ...b,
    dir,
    clock,
    close: async () => {
      if (cfg.databaseUrl && cfg.databaseSchema) await b.ctx.db.exec(`DROP SCHEMA ${cfg.databaseSchema} CASCADE`).catch(() => {});
      await b.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
    async call(method, url, opts = {}) {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.cookie) {
        headers.cookie = opts.cookie;
        headers["sec-fetch-site"] ??= "same-origin";
      }
      let body: string | undefined;
      if (opts.body !== undefined) {
        body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
        headers["content-type"] = "application/json";
      }
      const res = await b.app.request(url, { method, headers, body });
      const text = await res.clone().text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not json */
      }
      return { status: res.status, json, res };
    },
    async login(name = "alice") {
      const r = await t.call("GET", `/auth/dev/login?name=${name}`);
      const sc = r.res.headers.getSetCookie().find((c) => c.startsWith("rcomp_sid="));
      if (!sc) throw new Error("no session cookie");
      return sc.split(";")[0];
    },
    async pair(cookie, game = "example") {
      const s = await t.call("POST", "/api/v1/device/pair/start", { body: { game_id: game, device_name: "PC", platform: "win-amd64" } });
      const code = s.json.pair_code as string;
      const cl = await t.call("POST", "/api/v1/pair/claim", { cookie, body: { pair_code: code } });
      if (cl.status !== 200) throw new Error(`claim failed ${cl.status}`);
      const p = await t.call("POST", "/api/v1/device/pair/poll", { body: { pair_code: code, pair_secret: s.json.pair_secret } });
      return { token: p.json.device_token as string, code };
    },
  };
  return t;
}

/** Minimal JPEG header (SOF0) with the given dimensions. */
export function jpeg(w: number, h: number, pad = 0): Buffer {
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]), sof, Buffer.alloc(pad), Buffer.from([0xff, 0xd9])]);
}

export function shotBody(token: string, o: Record<string, unknown> = {}, img = jpeg(64, 36)) {
  return { device_token: token, kind: "manual", caption: "c", mime: "image/jpeg", width: 64, height: 36, data: img.toString("base64"), ...o };
}
