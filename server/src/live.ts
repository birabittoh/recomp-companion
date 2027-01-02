import { tx } from "./db.js";
import type { Context, Hono } from "hono";
import { type Ctx, type DeviceRow, authDevice, mergedState, nowS, readJson, requireUser } from "./ctx.js";
import { HttpError, ID_RE, randomHex } from "./util.js";
import type { Loc, StateDoc } from "./state.js";
import { parseLocation } from "./device.js";
import { goalShot } from "./shots.js";
import { relayStatus } from "./relay.js";

export const REQUEST_TTL_S = 60;
const ONLINE_S = 90;
const MAX_PENDING = 10;
const MAX_RESULT_BYTES = 4096;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface Presence {
  online: boolean;
  playing: boolean;
  last_seen: number;
}

/** online = some device of the user talked to us recently; playing = it also says so. */
export async function presence(c: Ctx, userId: string, gameId: string): Promise<Presence> {
  const rows = await c.db
    .prepare("SELECT last_seen, state FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL")
    .all(userId, gameId) as { last_seen: number; state: string }[];
  const t = nowS(c);
  let last = 0;
  let playing = false;
  for (const r of rows) {
    last = Math.max(last, r.last_seen);
    if (t - r.last_seen <= ONLINE_S && (JSON.parse(r.state) as StateDoc).session?.playing) playing = true;
  }
  return { online: t - last <= ONLINE_S && last > 0, playing, last_seen: last };
}

/** Marks pending requests as sent to this device and returns them. */
async function takeRequests(c: Ctx, d: DeviceRow): Promise<{ id: string; type: string; params: unknown }[]> {
  const t = nowS(c);
  // Two pings at once must not both take a request.
  const rows = await tx(c.db, async () => {
    const rows = await c.db
      .prepare("SELECT id, type, params FROM requests WHERE user_id = ? AND game_id = ? AND status = 'pending' AND created_at > ? ORDER BY created_at LIMIT 10")
      .all(d.user_id, d.game_id, t - REQUEST_TTL_S) as { id: string; type: string; params: string }[];
    for (const r of rows) await c.db.prepare("UPDATE requests SET status = 'sent', device_id = ? WHERE id = ?").run(d.id, r.id);
    return rows;
  });
  return rows.map((r) => ({ id: r.id, type: r.type, params: JSON.parse(r.params) }));
}

/** At most this many goals in one sync get a server asked shot; more is a save loaded, not play. */
export const EVENT_SHOT_MAX = 10;

/**
 * Asks the device for a screenshot of goals the server found done (`event_shots` packs: goals read
 * from blobs, which the game itself does not know about). The request carries the goals in
 * `params.for`; the shot it answers with is an automatic one, attached to their events.
 */
export async function queueEventShot(c: Ctx, d: DeviceRow, goals: string[]): Promise<void> {
  if (goals.length === 0 || goals.length > EVENT_SHOT_MAX) return;
  const t = nowS(c);
  const pend = (await c.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND status IN ('pending','sent') AND created_at > ?").get(d.user_id, t - REQUEST_TTL_S) as { n: number }).n;
  if (pend >= MAX_PENDING) return;
  let trigger = "";
  for (const g of goals) if (trigger.length + g.length + 1 <= 255) trigger = trigger ? `${trigger}|${g}` : g;
  await c.db.prepare("INSERT INTO requests (id, user_id, game_id, type, params, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(`r_${randomHex(8)}`, d.user_id, d.game_id, "screenshot", JSON.stringify({ for: trigger }), t);
}

/** Stores responses the game sent for requests assigned to it. */
export async function storeResponses(c: Ctx, d: DeviceRow, v: unknown): Promise<void> {
  if (v === undefined) return;
  if (!Array.isArray(v) || v.length > 10) throw new HttpError(400, "bad_request");
  for (const r of v) {
    if (!isObj(r) || typeof r.id !== "string") throw new HttpError(400, "bad_request");
    const body = JSON.stringify({ ok: r.ok !== false, data: r.data ?? null });
    if (body.length > MAX_RESULT_BYTES) throw new HttpError(413, "too_large");
    const done = (
      await c.db
        .prepare("UPDATE requests SET status = 'done', result = ? WHERE id = ? AND device_id = ? AND status = 'sent'")
        .run(body, r.id, d.id)
    ).changes;
    // A shot the server asked for goals belongs to their events.
    const shot = isObj(r.data) && typeof r.data.shot_id === "string" ? r.data.shot_id : undefined;
    if (!done || r.ok === false || !shot) continue;
    const req = await c.db.prepare("SELECT type, params FROM requests WHERE id = ?").get(r.id) as { type: string; params: string };
    const goals = req.type === "screenshot" ? (JSON.parse(req.params) as { for?: unknown }).for : undefined;
    const own = await c.db.prepare("SELECT 1 FROM screenshots WHERE id = ? AND user_id = ? AND game_id = ?").get(shot, d.user_id, d.game_id);
    if (typeof goals === "string" && own) await goalShot(c, d, shot, goals);
  }
}

const WATCH_REST_MS = 8000;

/** A live socket is open, or a viewer without one fetched the game a moment ago. */
export function isWatching(c: Ctx, userId: string, gameId: string): boolean {
  const k = `${userId}:${gameId}`;
  return (c.live.get(k)?.size ?? 0) > 0 || c.now() - (c.watch.get(k) ?? 0) < WATCH_REST_MS;
}

export const locationMsg = (l: Loc): string => {
  const { t, ...rest } = l;
  return JSON.stringify({ type: "location", location: { ...rest, updated_at: t } });
};

/** Blobs up to this size are pushed to the sockets as they change; the viewer fetches larger ones. */
export const PUSH_BLOB_BYTES = 4096;
const QUICK_MS = 60_000;

/**
 * After a sync: the small blobs it changed go to the viewers at once (null: gone), and a device whose
 * small blob changed is asked to report every second for a while, as long as someone is watching.
 */
export async function pushBlobs(c: Ctx, d: DeviceRow, before: StateDoc["blobs"], after: StateDoc["blobs"]): Promise<void> {
  const names = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter(
    (n) => before?.[n]?.h !== after?.[n]?.h && (after?.[n] ?? before![n]).size <= PUSH_BLOB_BYTES,
  );
  if (!names.length) return;
  for (const [id, until] of c.quick) if (until <= c.now()) c.quick.delete(id);
  if (names.some((n) => after?.[n])) c.quick.set(d.id, c.now() + QUICK_MS);
  const to = c.live.get(`${d.user_id}:${d.game_id}`);
  if (!to?.size) return;
  // What the viewer would read: another device may hold a newer one.
  const all = (await mergedState(c, d.user_id, d.game_id)).blobs ?? {};
  const blobs = Object.fromEntries(
    names.filter((n) => !all[n] || all[n].size <= PUSH_BLOB_BYTES).map((n) => [n, all[n] ? { hash: all[n].h, size: all[n].size, updated_at: all[n].t, data: all[n].data } : null]),
  );
  const msg = JSON.stringify({ type: "blobs", blobs });
  for (const send of to) send(msg);
}

/** Fast polling while a viewer is watching or a request waits, slow heartbeat otherwise. */
export async function pollHint(c: Ctx, d: DeviceRow): Promise<{ live: boolean; watching: boolean; next_ping_in: number }> {
  const watched = c.now() - (c.watch.get(`${d.user_id}:${d.game_id}`) ?? 0) < 60_000;
  const pending = await c.db
    .prepare("SELECT 1 FROM requests WHERE user_id = ? AND game_id = ? AND status IN ('pending','sent') AND created_at > ?")
    .get(d.user_id, d.game_id, nowS(c) - REQUEST_TTL_S);
  const live = watched || !!pending;
  const watching = isWatching(c, d.user_id, d.game_id);
  const quick = watching && (c.quick.get(d.id) ?? 0) > c.now();
  return { live, watching, next_ping_in: live ? (quick ? 1 : 3) : 30 };
}

export async function pendingFor(c: Ctx, d: DeviceRow) {
  const r = { blob_patch: true, requests: await takeRequests(c, d), ...(await pollHint(c, d)), catalogue_version: c.packs.get(d.game_id)?.catalogue_version ?? "", relay: relayStatus(c, d) };
  return { ...r, now: c.now() };
}

export function registerLive(app: Hono, c: Ctx): void {
  // The one clock a game and its viewers can both count by: theirs may be minutes apart.
  app.get("/api/v1/time", (h) => h.json({ ok: true, now: c.now() }));

  // Lightweight heartbeat from the client's worker thread: presence, requests in, responses out.
  app.post("/api/v1/device/ping", async (h: Context) => {
    const b = await readJson(h);
    const d = await authDevice(c, h, b);
    if (typeof b.playing === "boolean") {
      const st = JSON.parse(d.state) as StateDoc;
      st.session = { ...(st.session ?? { playing: false, t: 0 }), playing: b.playing, t: nowS(c) };
      await c.db.prepare("UPDATE devices SET state = ? WHERE id = ?").run(JSON.stringify(st), d.id);
    }
    await storeResponses(c, d, b.responses);
    return h.json({ ok: true, ...(await pendingFor(c, d)) });
  });

  // High rate location stream; the response tells the game whether to keep sending.
  app.post("/api/v1/device/live", async (h: Context) => {
    const b = await readJson(h);
    const d = await authDevice(c, h, b, false);
    c.limiter.check(`live:${d.id}`, 20, 1000);
    const loc = parseLocation({ map_id: b.map_id, x: b.x, y: b.y, heading: b.heading, label: b.label, actors: b.actors }, nowS(c));
    // Patch only the location: the device state document can be large.
    await c.db
      .prepare(
        c.db.dialect === "postgres"
          ? "UPDATE devices SET state = jsonb_set(state::jsonb, '{location}', ?::jsonb)::text WHERE id = ?"
          : "UPDATE devices SET state = json_set(state, '$.location', json(?)) WHERE id = ?",
      )
      .run(JSON.stringify(loc), d.id);
    const key = `${d.user_id}:${d.game_id}`;
    const msg = locationMsg(loc);
    for (const send of c.live.get(key) ?? []) send(msg);
    return h.json({ ok: true, watching: isWatching(c, d.user_id, d.game_id) });
  });

  app.post("/api/v1/games/:game_id/requests", async (h) => {
    const u = await requireUser(c, h);
    const gid = h.req.param("game_id");
    const b = await readJson(h);
    if (typeof b.type !== "string" || !ID_RE.test(b.type) || b.type.length > 32) throw new HttpError(400, "bad_type");
    const params = b.params === undefined ? {} : b.params;
    if (!isObj(params) || JSON.stringify(params).length > 1024) throw new HttpError(400, "bad_request");
    c.limiter.check(`req:${u.id}`, 30);
    const t = nowS(c);
    const pend = (await c.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND status IN ('pending','sent') AND created_at > ?").get(u.id, t - REQUEST_TTL_S) as { n: number }).n;
    if (pend >= MAX_PENDING) throw new HttpError(429, "too_many_pending", 5);
    const dev = await c.db.prepare("SELECT 1 FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL").get(u.id, gid);
    if (!dev) throw new HttpError(404, "not_found");
    if (!(await presence(c, u.id, gid)).online) throw new HttpError(409, "offline");
    const id = `r_${randomHex(8)}`;
    await c.db.prepare("INSERT INTO requests (id, user_id, game_id, type, params, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, u.id, gid, b.type, JSON.stringify(params), t);
    c.watch.set(`${u.id}:${gid}`, c.now());
    return h.json({ ok: true, id, expires_in: REQUEST_TTL_S });
  });

  app.get("/api/v1/games/:game_id/requests/:id", async (h) => {
    const u = await requireUser(c, h);
    const r = await c.db.prepare("SELECT type, status, result, created_at FROM requests WHERE id = ? AND user_id = ? AND game_id = ?").get(h.req.param("id"), u.id, h.req.param("game_id")) as
      | { type: string; status: string; result: string | null; created_at: number }
      | undefined;
    if (!r) throw new HttpError(404, "not_found");
    if (r.status === "done") return h.json({ ok: true, status: "done", type: r.type, ...JSON.parse(r.result ?? "{}") });
    const expired = nowS(c) - r.created_at > REQUEST_TTL_S;
    return h.json({ ok: true, status: expired ? "expired" : r.status === "sent" ? "sent" : "pending", type: r.type });
  });
}
