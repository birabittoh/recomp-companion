import type { Context, Hono } from "hono";
import { type Ctx, type DeviceRow, defsFor, mergedState, nowS, requireUser } from "./ctx.js";
import { GAME_RE, HttpError } from "./util.js";
import { mergeCatalogue, redact, splitKey, type StateDoc } from "./state.js";
import { settingsFor } from "./aggregate.js";
import type { Touched } from "./device.js";
import type { Pack } from "./packs.js";

const YEAR_S = 365 * 86400;
const MIN_PLAUSIBLE = 946684800; // 2000-01-01

/** Local calendar day (YYYY-MM-DD) of a Unix time for a UTC offset in minutes. */
export const dayKey = (sec: number, tzMin: number): string => new Date((sec + tzMin * 60) * 1000).toISOString().slice(0, 10);

interface DayData {
  f: Record<string, number>;
  l: Record<string, number>;
  bf: Record<string, Record<string, number>>;
  bl: Record<string, Record<string, number>>;
}

type EventKind = "milestone" | "achievement" | "equipment" | "reward";
const GOAL_RE = /^(milestone|achievement|equipment|reward):(.+)$/;

/**
 * First time a milestone is done, an achievement unlocked, an equipment piece held or a session
 * reward collected: one event, kept forever.
 */
export function recordEvents(c: Ctx, d: DeviceRow, tz: number, doc: StateDoc, touched: Touched): void {
  const now = nowS(c);
  const ins = c.db.prepare("INSERT OR IGNORE INTO events (user_id, game_id, kind, id, at, day) VALUES (?, ?, ?, ?, ?, ?)");
  // An auto shot's trigger names every goal it shows, separated by "|".
  const link = c.db.prepare(
    `UPDATE events SET shot_id = (SELECT id FROM screenshots WHERE user_id = ? AND game_id = ? AND kind = 'auto'
       AND instr('|' || trig || '|', '|' || ? || '|') > 0 ORDER BY seq DESC LIMIT 1)
     WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ? AND shot_id IS NULL`,
  );
  const one = (kind: EventKind, id: string, at: number): void => {
    const when = at >= MIN_PLAUSIBLE && at <= now + 86400 ? at : now;
    if (ins.run(d.user_id, d.game_id, kind, id, when, dayKey(when, tz)).changes) link.run(d.user_id, d.game_id, `${kind}:${id}`, d.user_id, d.game_id, kind, id);
  };
  for (const id of touched.milestones) if (doc.milestones[id]?.done) one("milestone", id, doc.milestones[id].at);
  for (const id of touched.achievements) if (doc.achievements[id]?.unlocked) one("achievement", id, doc.achievements[id].at);
  // Gear a session gives shows as the reward alone, which also names the session.
  const gift = sessionGear(c.packs.get(d.game_id));
  const rewarded = new Set(touched.rewards);
  for (const id of touched.equipment) if (!gift.flagsOf.get(id)?.some((f) => rewarded.has(f))) one("equipment", id, now);
  const take = c.db.prepare("SELECT shot_id FROM events WHERE user_id = ? AND game_id = ? AND kind = 'equipment' AND id = ? AND at >= ?");
  const drop = c.db.prepare("DELETE FROM events WHERE user_id = ? AND game_id = ? AND kind = 'equipment' AND id = ?");
  const adopt = c.db.prepare("UPDATE events SET shot_id = ? WHERE user_id = ? AND game_id = ? AND kind = 'reward' AND id = ? AND shot_id IS NULL");
  for (const flag of touched.rewards) {
    one("reward", String(flag), now);
    // The item can land a sync or two before its flag; only a recent row is the same pickup.
    const item = gift.itemOf.get(flag);
    const prev = item && (take.get(d.user_id, d.game_id, item, now - GIFT_WINDOW_S) as { shot_id: string | null } | undefined);
    if (!item || !prev) continue;
    drop.run(d.user_id, d.game_id, item);
    if (prev.shot_id) adopt.run(prev.shot_id, d.user_id, d.game_id, String(flag));
  }
}

const GIFT_WINDOW_S = 120;

/** Equipment given by session rewards, from the equipment sources of kind "session". */
function sessionGear(pack: Pack | undefined): { flagsOf: Map<string, number[]>; itemOf: Map<number, string> } {
  const flagsOf = new Map<string, number[]>();
  const itemOf = new Map<number, string>();
  for (const e of pack?.equipment?.entries ?? [])
    for (const s of e.sources ?? []) {
      if (s.kind !== "session" || typeof s.flag !== "number") continue;
      flagsOf.set(e.id, [...(flagsOf.get(e.id) ?? []), s.flag]);
      itemOf.set(s.flag, e.id);
    }
  return { flagsOf, itemOf };
}

/** An auto shot arriving after its events were recorded gets attached to each goal its trigger names. */
export function attachShot(c: Ctx, d: DeviceRow, shotId: string, trigger: string): void {
  const upd = c.db.prepare("UPDATE events SET shot_id = ? WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ? AND shot_id IS NULL");
  for (const part of trigger.split("|")) {
    const m = GOAL_RE.exec(part);
    if (m) upd.run(shotId, d.user_id, d.game_id, m[1], m[2]);
  }
}

/** Title and description of an equipment or reward event from the pack; undefined when it does not list it. */
function packEventText(pack: Pack | undefined, kind: string, id: string, milestoneTitle: (id: string) => string | undefined): { title: string; description: string } | undefined {
  if (kind === "equipment") {
    const e = pack?.equipment?.entries.find((x) => x.id === id);
    return e && { title: e.title, description: "" };
  }
  if (kind !== "reward") return undefined;
  for (const e of pack?.challenges?.entries ?? []) {
    const r = e.rewards.find((x) => String(x.flag) === id);
    if (r) return { title: (r.milestone && milestoneTitle(r.milestone)) || r.title || id, description: e.title };
  }
  return undefined;
}

/** Keeps the first and last value seen per stat (and per breakdown key) for the device's local day. */
export function recordSnapshot(c: Ctx, d: DeviceRow, tz: number): void {
  const merged = mergedState(c, d.user_id, d.game_id);
  const now = nowS(c);
  const date = dayKey(now, tz);
  const row = c.db.prepare("SELECT data FROM days WHERE user_id = ? AND game_id = ? AND date = ?").get(d.user_id, d.game_id, date) as { data: string } | undefined;
  const data: DayData = row ? JSON.parse(row.data) : { f: {}, l: {}, bf: {}, bl: {} };
  for (const [id, s] of Object.entries(merged.stats)) {
    data.f[id] ??= s.v;
    data.l[id] = s.v;
  }
  for (const [id, keys] of Object.entries(merged.breakdowns ?? {})) {
    // A key that shows up after the stat was already tracked today started from zero.
    const seen = id in data.bf;
    const f = (data.bf[id] ??= {});
    const l = (data.bl[id] ??= {});
    for (const [k, e] of Object.entries(keys)) {
      f[k] ??= seen ? 0 : e.v;
      l[k] = e.v;
    }
  }
  const json = JSON.stringify(data);
  if (row && row.data === json) return;
  c.db
    .prepare(
      `INSERT INTO days (user_id, game_id, date, data, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, game_id, date) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    )
    .run(d.user_id, d.game_id, date, json, now);
  if (!row) c.db.prepare("DELETE FROM days WHERE user_id = ? AND game_id = ? AND date < ?").run(d.user_id, d.game_id, dayKey(now - YEAR_S, tz));
}

const sum = (o: Record<string, number> | undefined): number => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

interface StatDelta {
  id: string;
  delta: number;
  value: number;
  keys?: { key: string; group: string | null; delta: number; value: number }[];
}

function deltas(data: DayData): StatDelta[] {
  const out: StatDelta[] = [];
  for (const [id, last] of Object.entries(data.l)) {
    const delta = last - (data.f[id] ?? last);
    if (delta !== 0) out.push({ id, delta, value: last });
  }
  for (const [id, last] of Object.entries(data.bl)) {
    const first = data.bf[id] ?? {};
    const keys = Object.entries(last)
      .map(([k, v]) => ({ ...splitKey(k), delta: v - (first[k] ?? v), value: v }))
      .filter((k) => k.delta !== 0)
      .sort((a, b) => b.delta - a.delta);
    if (keys.length) out.push({ id, delta: keys.reduce((s, k) => s + k.delta, 0), value: sum(last), keys });
  }
  return out;
}

interface DayRow {
  date: string;
  events: number;
  play_seconds: number;
}

function activeDays(c: Ctx, userId: string, gameId: string): DayRow[] {
  const play = c.packs.get(gameId)?.play_time_stat;
  const byDate = new Map<string, DayRow>();
  const get = (date: string): DayRow => {
    let r = byDate.get(date);
    if (!r) byDate.set(date, (r = { date, events: 0, play_seconds: 0 }));
    return r;
  };
  for (const e of c.db.prepare("SELECT day, COUNT(*) AS n FROM events WHERE user_id = ? AND game_id = ? GROUP BY day").all(userId, gameId) as { day: string; n: number }[])
    get(e.day).events = e.n;
  const rows = c.db.prepare("SELECT date, data FROM days WHERE user_id = ? AND game_id = ?").all(userId, gameId) as { date: string; data: string }[];
  for (const r of rows) {
    const ds = deltas(JSON.parse(r.data) as DayData);
    if (!ds.length) continue;
    const row = get(r.date);
    row.play_seconds = (play && ds.find((s) => s.id === play)?.delta) || 0;
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

function tierOf(tiers: number[], value: number): { prev: number | null; next: number | null; value: number } {
  let prev: number | null = null;
  let next: number | null = null;
  for (const t of tiers) {
    if (t <= value) prev = t;
    else {
      next = t;
      break;
    }
  }
  return { prev, next, value };
}

export function registerHistory(app: Hono, c: Ctx): void {
  const known = async (h: Context) => {
    const u = await requireUser(c, h);
    const gid = h.req.param("game_id") ?? "";
    if (!GAME_RE.test(gid)) throw new HttpError(400, "bad_game_id");
    const ok = c.db
      .prepare("SELECT 1 FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL UNION SELECT 1 FROM game_state WHERE user_id = ? AND game_id = ?")
      .get(u.id, gid, u.id, gid);
    if (!ok) throw new HttpError(404, "not_found");
    return { u, gid };
  };

  app.get("/api/v1/games/:game_id/days", async (h) => {
    const { u, gid } = await known(h);
    const raw = h.req.query("limit");
    const limit = raw === undefined ? 90 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 365) throw new HttpError(400, "bad_request");
    return h.json({ ok: true, days: activeDays(c, u.id, gid).slice(0, limit) });
  });

  app.get("/api/v1/games/:game_id/timeline", async (h) => {
    const { u, gid } = await known(h);
    let date = h.req.query("date");
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "bad_request");
    date ??= activeDays(c, u.id, gid)[0]?.date ?? dayKey(nowS(c), 0);
    const q = h.req.query("spoilers");
    const spoilers = q === undefined ? settingsFor(c, u.id).spoilers : q === "1" || q === "true";

    const pack = c.packs.get(gid);
    const state = mergedState(c, u.id, gid);
    const full = mergeCatalogue(pack, defsFor(c, u.id, gid));
    const cat = spoilers ? full : redact(full, state);
    const byId = (list: { id: string }[]) => new Map(list.map((e) => [e.id, e as { id: string; title: string; description?: string; unit?: string; tiers?: number[]; breakdown?: { labels?: string } }]));
    const ms = byId(cat.milestones);
    const ach = byId(cat.achievements);
    const stats = byId(cat.stats);

    const evs = c.db
      .prepare(
        `SELECT e.kind, e.id, e.at, s.id AS sid, s.blob_key, s.ui_key, s.width, s.height, s.variant
         FROM events e LEFT JOIN screenshots s ON s.id = e.shot_id
         WHERE e.user_id = ? AND e.game_id = ? AND e.day = ? ORDER BY e.at, e.kind, e.id`,
      )
      .all(u.id, gid, date) as { kind: string; id: string; at: number; sid: string | null; blob_key: string | null; ui_key: string | null; width: number; height: number; variant: string }[];
    const events = [];
    for (const e of evs) {
      const def = e.kind === "milestone" ? ms.get(e.id) : e.kind === "achievement" ? ach.get(e.id) : packEventText(pack, e.kind, e.id, (id) => ms.get(id)?.title);
      const out: Record<string, unknown> = { at: e.at, kind: e.kind, id: e.id, title: def?.title ?? e.id, description: def?.description ?? "" };
      if (e.sid && e.blob_key) {
        const url = (await c.blobs.signedGetUrl(e.blob_key)) ?? `/api/v1/screenshots/${e.sid}/raw`;
        const uiUrl = e.ui_key ? ((await c.blobs.signedGetUrl(e.ui_key)) ?? `/api/v1/screenshots/${e.sid}/raw?layer=ui`) : undefined;
        out.shot = { id: e.sid, url, width: e.width, height: e.height, variant: e.variant, has_ui: !!e.ui_key, ...(uiUrl && { ui_url: uiUrl }) };
      }
      events.push(out);
    }

    const row = c.db.prepare("SELECT data, updated_at FROM days WHERE user_id = ? AND game_id = ? AND date = ?").get(u.id, gid, date) as { data: string; updated_at: number } | undefined;
    const outStats = [];
    for (const s of row ? deltas(JSON.parse(row.data) as DayData) : []) {
      const def = stats.get(s.id);
      const o: Record<string, unknown> = { id: s.id, title: def?.title ?? s.id, unit: def?.unit ?? "raw", value: s.value, delta: s.delta };
      if (s.keys) {
        const table = def?.breakdown?.labels ? pack?.labels?.[def.breakdown.labels] : undefined;
        o.breakdown = s.keys.map((k) => ({ key: k.key, group: k.group, label: table?.[k.key] ?? k.key, delta: k.delta, value: k.value }));
      }
      if (def?.tiers) o.tier = tierOf(def.tiers, s.value);
      outStats.push(o);
    }
    const updated = row?.updated_at ?? Math.max(0, ...evs.map((e) => e.at));
    return h.json({ ok: true, date, updated_at: updated, events, stats: outStats });
  });
}
