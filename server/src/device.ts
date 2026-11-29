import type { Hono } from "hono";
import { tx } from "./db.js";
import {
  type Ctx, type DeviceRow, authDevice, clientIp, readJson, loadBase, nowS, publicUser, removeDevice, saveBase, type UserRow,
} from "./ctx.js";
import { GAME_RE, HttpError, ID_RE, newPairCode, normalizePairCode, randomB64u, randomHex, safeEqual, sha256Hex } from "./util.js";
import { emptyState, type AS, type Defs, type MS, type StateDoc } from "./state.js";
import { shotQuota, storeShot } from "./shots.js";
import { pendingFor, storeResponses } from "./live.js";
import type { Entry } from "./packs.js";

const PAIR_TTL_S = 600;
const MAX_PENDING_PAIRS = 5000;
const LIM = { milestones: 2000, stats: 500, achievements: 500, categories: 200 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number, d = ""): string => (typeof v === "string" ? v.trim().slice(0, max) : d);

function checkId(v: unknown): string {
  if (typeof v !== "string" || !ID_RE.test(v)) throw new HttpError(400, "bad_id");
  return v;
}

function text(v: unknown, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new HttpError(400, "bad_request");
  if (v.length > max) throw new HttpError(413, "too_large");
  return v;
}

function num(v: unknown, d = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : d;
}

function parseList(v: unknown, limit: number, shape: (e: Record<string, unknown>, id: string) => Entry): Entry[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new HttpError(400, "bad_request");
  if (v.length > limit) throw new HttpError(413, "too_many");
  return v.map((e) => {
    if (!isObj(e)) throw new HttpError(400, "bad_request");
    const id = checkId(e.id);
    const title = text(e.title, 128);
    if (!title) throw new HttpError(400, "bad_request");
    return { ...shape(e, id), id, title };
  });
}

function common(e: Record<string, unknown>): Partial<Entry> {
  const o: Partial<Entry> = {};
  const d = text(e.description, 512);
  if (d !== undefined) o.description = d;
  const cat = text(e.category, 64);
  if (cat) o.category = cat;
  if (typeof e.order === "number" && Number.isFinite(e.order)) o.order = e.order;
  if (typeof e.secret === "boolean") o.secret = e.secret;
  return o;
}

function parseDefs(v: unknown): Defs | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  return {
    categories: parseList(v.categories, LIM.categories, (e) => ({ ...common(e), id: "", title: "" })),
    milestones: parseList(v.milestones, LIM.milestones, (e) => ({
      ...common(e), id: "", title: "", ...(typeof e.total === "number" && e.total > 0 ? { total: Math.floor(e.total) } : {}),
    })),
    stats: parseList(v.stats, LIM.stats, (e) => ({ ...common(e), id: "", title: "", unit: str(e.unit, 16) || "raw" })),
    achievements: parseList(v.achievements, LIM.achievements, (e) => ({
      ...common(e), id: "", title: "", ...(typeof e.gamerscore === "number" ? { gamerscore: Math.floor(e.gamerscore) } : {}),
    })),
  };
}

function mergeDefs(base: Defs, add: Defs): Defs {
  const m = (a: Entry[], b: Entry[]): Entry[] => {
    const map = new Map(a.map((e) => [e.id, e]));
    for (const e of b) map.set(e.id, e);
    return [...map.values()];
  };
  return {
    categories: m(base.categories, add.categories).slice(0, LIM.categories),
    milestones: m(base.milestones, add.milestones).slice(0, LIM.milestones),
    stats: m(base.stats, add.stats).slice(0, LIM.stats),
    achievements: m(base.achievements, add.achievements).slice(0, LIM.achievements),
  };
}

function applyState(cur: StateDoc, v: unknown, full: boolean, t: number): StateDoc {
  const out: StateDoc = full ? emptyState() : { ...cur, milestones: { ...cur.milestones }, stats: { ...cur.stats }, achievements: { ...cur.achievements } };
  if (v === undefined || v === null) return out;
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  const section = (k: string, limit: number): [string, unknown][] => {
    const s = v[k];
    if (s === undefined) return [];
    if (!isObj(s)) throw new HttpError(400, "bad_request");
    const ent = Object.entries(s);
    if (ent.length > limit) throw new HttpError(413, "too_many");
    for (const [id] of ent) checkId(id);
    return ent;
  };
  for (const [id, m] of section("milestones", LIM.milestones)) {
    if (!isObj(m)) throw new HttpError(400, "bad_request");
    const ms: MS = { done: m.done === true, progress: Math.max(0, Math.floor(num(m.progress))), at: Math.max(0, Math.floor(num(m.at))) };
    out.milestones[id] = ms;
  }
  for (const [id, s] of section("stats", LIM.stats)) {
    if (typeof s !== "number" || !Number.isFinite(s)) throw new HttpError(400, "bad_request");
    out.stats[id] = { v: s, t };
  }
  for (const [id, a] of section("achievements", LIM.achievements)) {
    if (!isObj(a)) throw new HttpError(400, "bad_request");
    const as: AS = { unlocked: a.unlocked === true, at: Math.max(0, Math.floor(num(a.at))) };
    out.achievements[id] = as;
  }
  if (v.location === null) delete out.location;
  else if (v.location !== undefined) {
    const l = v.location;
    if (!isObj(l) || typeof l.map_id !== "string") throw new HttpError(400, "bad_request");
    // An empty map_id is a label-only location; coordinates are then irrelevant.
    const labelOnly = l.map_id === "";
    if (!labelOnly && (typeof l.x !== "number" || typeof l.y !== "number")) throw new HttpError(400, "bad_request");
    out.location = { map_id: l.map_id.slice(0, 64), x: labelOnly ? 0 : (l.x as number), y: labelOnly ? 0 : (l.y as number), t, ...(typeof l.label === "string" ? { label: l.label.slice(0, 128) } : {}) };
  }
  if (v.session === null) delete out.session;
  else if (v.session !== undefined) {
    const s = v.session;
    if (!isObj(s)) throw new HttpError(400, "bad_request");
    out.session = { playing: s.playing === true, t, ...(typeof s.label === "string" ? { label: s.label.slice(0, 128) } : {}) };
  }
  return out;
}

export function registerDevice(app: Hono, c: Ctx): void {
  
  app.post("/api/v1/device/pair/start", async (h) => {
    if (!c.limiter.allow(`pairstart:${clientIp(c, h)}`, c.cfg.pairStartPerMin)) throw new HttpError(429, "rate_limited");
    const b = await readJson(h);
    if (typeof b.game_id !== "string" || !GAME_RE.test(b.game_id)) throw new HttpError(400, "bad_game_id");
    const t = nowS(c);
    c.db.prepare("DELETE FROM pairs WHERE expires_at < ? AND device_id IS NULL").run(t);
    const pending = (c.db.prepare("SELECT COUNT(*) AS n FROM pairs").get() as { n: number }).n;
    if (pending >= MAX_PENDING_PAIRS) throw new HttpError(503, "busy");
    const secret = randomHex(32);
    let code = "";
    for (let i = 0; i < 5; i++) {
      code = newPairCode();
      try {
        c.db
          .prepare("INSERT INTO pairs (code, secret_hash, game_id, game_version, platform, device_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(code, sha256Hex(secret), b.game_id, str(b.game_version, 32), str(b.platform, 32), str(b.device_name, 64) || "Unknown device", t, t + PAIR_TTL_S);
        break;
      } catch (e) {
        if (i === 4) throw e;
      }
    }
    return h.json({
      ok: true,
      pair_code: code,
      pair_secret: secret,
      pair_url: `${c.cfg.publicUrl}/pair?code=${code}`,
      expires_in: PAIR_TTL_S,
      poll_interval: 3,
    });
  });

  app.post("/api/v1/device/pair/poll", async (h) => {
    if (!c.limiter.allow(`pairpoll:${clientIp(c, h)}`, 240)) throw new HttpError(429, "rate_limited");
    const b = await readJson(h);
    const code = normalizePairCode(b.pair_code);
    if (!code || typeof b.pair_secret !== "string") throw new HttpError(400, "bad_request");
    const p = c.db.prepare("SELECT * FROM pairs WHERE code = ?").get(code) as
      | { secret_hash: string; expires_at: number; device_id: string | null }
      | undefined;
    if (!p) return h.json({ ok: true, status: "expired" });
    if (!safeEqual(sha256Hex(b.pair_secret), p.secret_hash)) throw new HttpError(403, "forbidden");
    if (!p.device_id) {
      if (p.expires_at < nowS(c)) {
        c.db.prepare("DELETE FROM pairs WHERE code = ?").run(code);
        return h.json({ ok: true, status: "expired" });
      }
      return h.json({ ok: true, status: "pending" });
    }
    // Claimed: mint the token now so it only ever exists in plain form in this response.
    const token = randomB64u(32);
    const user = tx(c.db, () => {
      c.db.prepare("UPDATE devices SET token_hash = ?, last_seen = ? WHERE id = ?").run(sha256Hex(token), nowS(c), p.device_id);
      c.db.prepare("DELETE FROM pairs WHERE code = ?").run(code);
      return c.db
        .prepare("SELECT u.id, u.name, u.avatar_url FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ?")
        .get(p.device_id) as unknown as UserRow;
    });
    return h.json({ ok: true, status: "claimed", device_token: token, user: publicUser(user) });
  });

  app.post("/api/v1/device/sync", async (h) => {
    const b = await readJson(h);
    const d = authDevice(c, h, b);
    if (typeof b.game_id !== "string" || b.game_id !== d.game_id) throw new HttpError(403, "game_mismatch");
    const full = b.full === true;
    const defs = parseDefs(b.definitions);
    const t = nowS(c);
    const next = applyState(JSON.parse(d.state) as StateDoc, b.state, full, t);
    tx(c.db, () => {
      c.db
        .prepare("UPDATE devices SET state = ?, last_sync = ?, game_version = ? WHERE id = ?")
        .run(JSON.stringify(next), t, str(b.game_version, 32) || d.game_version, d.id);
      if (defs) saveBase(c, d.user_id, d.game_id, undefined, mergeDefs(loadBase(c, d.user_id, d.game_id).defs, defs));
    });
    storeResponses(c, d, b.responses);
    return h.json({ ok: true, next_sync_in: 15, screenshots: shotQuota(c, d.user_id, d.game_id), ...pendingFor(c, d) });
  });

  app.post("/api/v1/device/screenshot", async (h) => {
    const b = await readJson(h);
    const d = authDevice(c, h, b);
    return h.json({ ok: true, ...(await storeShot(c, d, b)) });
  });

  app.post("/api/v1/device/unpair", async (h) => {
    const d: DeviceRow = authDevice(c, h, await readJson(h));
    removeDevice(c, d);
    return h.json({ ok: true });
  });
}
