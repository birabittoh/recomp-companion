import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Config } from "./config.js";
import type { BlobStore } from "./blob.js";
import type { PackRegistry } from "./packs.js";
import { tx } from "./db.js";
import { type Gate, HttpError, RateLimiter, randomB64u, randomHex, rateLimited, sha256Hex } from "./util.js";
import { emptyDefs, emptyState, mergeStates, type Defs, type StateDoc } from "./state.js";

export const SESSION_COOKIE = "rcomp_sid";

/**
 * A mounted app names its own cookies: the path alone would let one left at the host's root, by
 * whatever lived there before, stand in for this app's.
 */
export const cookieName = (c: Ctx, name: string): string => name + c.cfg.basePath.replace(/[^a-z0-9]+/gi, "_");
const SESSION_TTL_S = 30 * 24 * 3600;

export interface Ctx {
  cfg: Config;
  db: DatabaseSync;
  blobs: BlobStore;
  packs: PackRegistry;
  now: () => number; // ms
  fetch: typeof fetch;
  limiter: RateLimiter;
  /** Screenshot and album uploads being processed. */
  uploads: Gate;
  secret: string;
  log: (level: "info" | "warn" | "error", msg: string) => void;
  /** user:game -> last time a PWA viewed it (ms); makes devices ping faster. */
  watch: Map<string, number>;
  /** user:game -> open live sockets (as send functions); non empty means a viewer is watching live. */
  live: Map<string, Set<(msg: string) => void>>;
}

export const nowS = (c: Ctx): number => Math.floor(c.now() / 1000);

export interface UserRow {
  id: string;
  name: string;
  avatar_url: string;
}
export interface DeviceRow {
  id: string;
  user_id: string;
  game_id: string;
  game_version: string;
  platform: string;
  name: string;
  state: string;
  created_at: number;
  last_seen: number;
  last_sync: number;
  tz_offset_min: number;
}

export function resolveSecret(cfg: Config): string {
  if (cfg.sessionSecret) return cfg.sessionSecret;
  const f = path.join(cfg.dataDir, "session_secret");
  try {
    return fs.readFileSync(f, "utf8").trim();
  } catch {
    const s = randomB64u(48);
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(f, s, { mode: 0o600 });
    return s;
  }
}

export const publicUser = (u: UserRow) => ({ id: u.id, name: u.name, avatar_url: u.avatar_url });

const cookieOpts = (c: Ctx, maxAge: number) =>
  ({ path: c.cfg.basePath || "/", httpOnly: true, sameSite: "Lax", secure: c.cfg.publicUrl.startsWith("https://"), maxAge }) as const;

export const setTempCookie = (c: Ctx, h: Context, name: string, value: string): Promise<void> =>
  setSignedCookie(h, cookieName(c, name), value, c.secret, cookieOpts(c, 600));
export const readTempCookie = async (c: Ctx, h: Context, name: string): Promise<string | null> =>
  (await getSignedCookie(h, c.secret, cookieName(c, name))) || null;
export const clearCookie = (c: Ctx, h: Context, name: string): void => void deleteCookie(h, cookieName(c, name), { path: c.cfg.basePath || "/" });

export async function startSession(c: Ctx, h: Context, userId: string): Promise<void> {
  const sid = randomB64u(32);
  c.db
    .prepare("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(sha256Hex(sid), userId, nowS(c) + SESSION_TTL_S);
  await setSignedCookie(h, cookieName(c, SESSION_COOKIE), sid, c.secret, cookieOpts(c, SESSION_TTL_S));
}

export async function endSession(c: Ctx, h: Context): Promise<void> {
  const sid = await getSignedCookie(h, c.secret, cookieName(c, SESSION_COOKIE));
  if (sid) c.db.prepare("DELETE FROM sessions WHERE id_hash = ?").run(sha256Hex(sid));
  clearCookie(c, h, SESSION_COOKIE);
}

export function userBySid(c: Ctx, sid: string | false | undefined | null): UserRow | undefined {
  return sid
    ? (c.db
        .prepare(
          "SELECT u.id, u.name, u.avatar_url FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?",
        )
        .get(sha256Hex(sid), nowS(c)) as UserRow | undefined)
    : undefined;
}

/**
 * Counts a failed credential against the IP and returns the error to throw: the
 * given one, or a 429 once the IP is over budget. Keyed by IP, never by the
 * account, so a stranger cannot lock out a real device; valid credentials are
 * checked first and always pass.
 */
export function authFailure(c: Ctx, ip: string, err: HttpError): HttpError {
  const w = c.limiter.take(`fail:${ip}`, c.cfg.authFailMax, c.cfg.authFailWindowS * 1000);
  return w ? rateLimited(w) : err;
}

export async function requireUser(c: Ctx, h: Context): Promise<UserRow> {
  const sid = await getSignedCookie(h, c.secret, cookieName(c, SESSION_COOKIE));
  const u = userBySid(c, sid);
  // A bad signature is forged or from a rotated secret; an expired session is not an attack.
  if (!u) throw sid === false ? authFailure(c, clientIp(c, h), new HttpError(401, "unauthorized")) : new HttpError(401, "unauthorized");
  c.limiter.budget(`user:${u.id}`, c.cfg.rateUserPerMin);
  return u;
}

/** Extra budget for the routes that rebuild merged state or list blobs. */
export const heavy = (c: Ctx, u: UserRow): void => c.limiter.budget(`heavy:${u.id}`, c.cfg.rateUserHeavyPerMin);

/** X-Forwarded-For is only believed behind a trusted proxy (last hop wins). */
export function ipOf(cfg: Config, xff: string | undefined, remote: string | undefined): string {
  if (cfg.trustProxy) {
    const last = xff?.split(",").pop()?.trim();
    if (last) return last;
  }
  return remote || "unknown";
}

export function clientIp(c: Ctx, h: Context): string {
  let remote: string | undefined;
  try {
    remote = getConnInfo(h).remote.address;
  } catch {
    /* no socket (tests) */
  }
  return ipOf(c.cfg, h.req.header("x-forwarded-for"), remote);
}

export async function readJson(h: Context): Promise<Record<string, unknown>> {
  const t = (await h.req.text()).trim();
  if (!t) return {};
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    throw new HttpError(400, "bad_json");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new HttpError(400, "bad_request");
  return v as Record<string, unknown>;
}

/** `metered` false for routes with their own per device limit. */
export function authDevice(c: Ctx, h: Context, body: Record<string, unknown>, metered = true): DeviceRow {
  let tok: unknown = body.device_token;
  const ah = h.req.header("authorization");
  if (typeof tok !== "string" && ah && /^Bearer /i.test(ah)) tok = ah.slice(7).trim();
  if (typeof tok !== "string" || !tok) throw authFailure(c, clientIp(c, h), new HttpError(401, "unauthorized"));
  const d = c.db.prepare("SELECT * FROM devices WHERE token_hash = ?").get(sha256Hex(tok)) as DeviceRow | undefined;
  if (!d) throw authFailure(c, clientIp(c, h), new HttpError(401, "unpaired"));
  if (metered) c.limiter.budget(`dev:${d.id}`, c.cfg.rateDevicePerMin);
  c.db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(nowS(c), d.id);
  return d;
}

export function userByDiscord(c: Ctx, discordId: string, name: string, avatar: string): UserRow {
  const ex = c.db.prepare("SELECT id FROM users WHERE discord_id = ?").get(discordId) as { id: string } | undefined;
  if (ex) {
    c.db.prepare("UPDATE users SET name = ?, avatar_url = ? WHERE id = ?").run(name, avatar, ex.id);
    return { id: ex.id, name, avatar_url: avatar };
  }
  const id = `u_${randomHex(8)}`;
  c.db
    .prepare("INSERT INTO users (id, discord_id, name, avatar_url, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, discordId, name, avatar, nowS(c));
  return { id, name, avatar_url: avatar };
}

export function loadBase(c: Ctx, userId: string, gameId: string): { state: StateDoc; defs: Defs } {
  const r = c.db.prepare("SELECT state, defs FROM game_state WHERE user_id = ? AND game_id = ?").get(userId, gameId) as
    | { state: string; defs: string }
    | undefined;
  return {
    state: r ? (JSON.parse(r.state) as StateDoc) : emptyState(),
    defs: r ? { ...emptyDefs(), ...(JSON.parse(r.defs) as Defs) } : emptyDefs(),
  };
}

/** Runtime definitions are ignored for authoritative packs. */
export function defsFor(c: Ctx, userId: string, gameId: string): Defs {
  return c.packs.get(gameId)?.authoritative ? emptyDefs() : loadBase(c, userId, gameId).defs;
}

export function saveBase(c: Ctx, userId: string, gameId: string, state?: StateDoc, defs?: Defs): void {
  const cur = loadBase(c, userId, gameId);
  c.db
    .prepare(
      `INSERT INTO game_state (user_id, game_id, state, defs) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, game_id) DO UPDATE SET state = excluded.state, defs = excluded.defs`,
    )
    .run(userId, gameId, JSON.stringify(state ?? cur.state), JSON.stringify(defs ?? cur.defs));
}

export function mergedState(c: Ctx, userId: string, gameId: string): StateDoc {
  const rows = c.db
    .prepare("SELECT state FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL")
    .all(userId, gameId) as { state: string }[];
  return mergeStates([loadBase(c, userId, gameId).state, ...rows.map((r) => JSON.parse(r.state) as StateDoc)]);
}

/** Deletes a device but keeps its progress by folding it into the archived base. */
export function removeDevice(c: Ctx, d: DeviceRow): void {
  tx(c.db, () => {
    const base = loadBase(c, d.user_id, d.game_id);
    saveBase(c, d.user_id, d.game_id, mergeStates([base.state, JSON.parse(d.state) as StateDoc]));
    c.db.prepare("DELETE FROM devices WHERE id = ?").run(d.id);
  });
}
