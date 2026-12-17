import type { Context, Hono } from "hono";
import { type Ctx, type DeviceRow, defsFor, heavy, mergedState, nowS, requireUser } from "./ctx.js";
import { GAME_RE, HttpError } from "./util.js";
import { mergeCatalogue, redact, splitKey, type StateDoc } from "./state.js";
import { settingsFor } from "./aggregate.js";
import type { Touched } from "./device.js";
import type { Pack } from "./packs.js";
import { eventKind } from "./pages.js";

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

// A shot trigger names goals as "<kind>:<id>"; several are separated by "|".
const GOAL_RE = /^([a-z0-9_]{1,32}):(.+)$/;

interface EventRules {
  /** Items pages that record events: their kind and entry ids. */
  items: { kind: string; ids: Set<string> }[];
  /** Watched reward flag to the kind it records under. */
  flags: Map<number, string>;
  /** Reward flag to the item event it folds in (the item it gives), with the merge window. */
  folds: Map<number, { kind: string; id: string; merge_s: number }>;
}

/** The pack's event rules, from the `events` of its items and checklist pages. */
function eventRules(pack: Pack | undefined): EventRules {
  const out: EventRules = { items: [], flags: new Map(), folds: new Map() };
  const pages = pack?.pages ?? [];
  for (const p of pages) if (p.type === "items" && p.events) out.items.push({ kind: eventKind(p)!, ids: new Set(p.entries.map((e) => e.id)) });
  for (const p of pages) {
    if (p.type !== "checklist" || !p.events) continue;
    const kind = eventKind(p)!;
    for (const e of p.entries)
      for (const r of e.rewards) {
        if (typeof r.flag !== "number" || r.milestone) continue;
        out.flags.set(r.flag, kind);
        const target = r.link && pages.find((x) => x.id === r.link!.page);
        if (target?.type === "items" && target.events) out.folds.set(r.flag, { kind: eventKind(target)!, id: r.link!.id, merge_s: p.events.merge_s ?? 0 });
      }
  }
  return out;
}

/**
 * First time a milestone is done, an achievement unlocked, an item of an items page held or a
 * watched checklist flag set: one event, kept forever. An item a reward gives is shown as the
 * reward alone when both arrive together, or folded into it within the page's merge window.
 */
export async function recordEvents(c: Ctx, d: DeviceRow, tz: number, doc: StateDoc, touched: Touched): Promise<string[]> {
  /** Goals ("<kind>:<id>") first recorded now that no auto shot names: a server asked shot may serve them. */
  const bare: string[] = [];
  const now = nowS(c);
  const ins = c.db.prepare("INSERT INTO events (user_id, game_id, kind, id, at, day) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
  const link = c.db.prepare(
    `UPDATE events SET shot_id = (SELECT id FROM screenshots WHERE user_id = ? AND game_id = ? AND kind = 'auto'
       AND ${c.db.dialect === "postgres" ? "strpos" : "instr"}('|' || trig || '|', '|' || ? || '|') > 0 ORDER BY seq DESC LIMIT 1)
     WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ? AND shot_id IS NULL`,
  );
  const shotOf = c.db.prepare("SELECT shot_id FROM events WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ?");
  const one = async (kind: string, id: string, at: number, day?: string): Promise<boolean> => {
    const when = at >= MIN_PLAUSIBLE && at <= now + 86400 ? at : now;
    if (!(await ins.run(d.user_id, d.game_id, kind, id, when, day ?? dayKey(when, tz))).changes) return false;
    await link.run(d.user_id, d.game_id, `${kind}:${id}`, d.user_id, d.game_id, kind, id);
    return !((await shotOf.get(d.user_id, d.game_id, kind, id)) as { shot_id: string | null }).shot_id;
  };
  for (const id of touched.milestones) if (doc.milestones[id]?.done && (await one("milestone", id, doc.milestones[id].at))) bare.push(`milestone:${id}`);
  for (const id of touched.achievements) if (doc.achievements[id]?.unlocked && (await one("achievement", id, doc.achievements[id].at))) bare.push(`achievement:${id}`);
  // A step of a goal is the milestone event "<id>@<step>".
  for (const { id, step } of touched.steps) if (await one("milestone", `${id}@${step}`, now)) bare.push(`milestone:${id}@${step}`);
  // A day a per_day goal was reported is the milestone event "<id>@<YYYY-MM-DD>"; its progress is the number of them.
  const today = Math.floor((now + tz * 60) / 86400);
  const count = c.db.prepare("SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND game_id = ? AND kind = 'milestone' AND substr(id, 1, ?) = ?");
  for (const { id, day } of touched.days) {
    // The device's own calendar day, so a resend after midnight is still the day it was played.
    if (Math.abs(day - today) > 1) continue;
    const date = new Date(day * 86400000).toISOString().slice(0, 10);
    if (await one("milestone", `${id}@${date}`, now, date)) bare.push(`milestone:${id}@${date}`);
    const n = ((await count.get(d.user_id, d.game_id, id.length + 1, `${id}@`)) as { n: number }).n;
    doc.milestones[id] = { done: true, progress: n, at: doc.milestones[id]?.at || now };
  }
  const rules = eventRules(c.packs.get(d.game_id));
  const folded = new Set(touched.flags.flatMap((f) => (rules.folds.has(f) ? [`${rules.folds.get(f)!.kind}:${rules.folds.get(f)!.id}`] : [])));
  for (const id of touched.items) for (const r of rules.items) if (r.ids.has(id) && !folded.has(`${r.kind}:${id}`)) await one(r.kind, id, now);
  const take = c.db.prepare("SELECT shot_id FROM events WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ? AND at >= ?");
  const drop = c.db.prepare("DELETE FROM events WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ?");
  const adopt = c.db.prepare("UPDATE events SET shot_id = ? WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ? AND shot_id IS NULL");
  for (const flag of touched.flags) {
    const kind = rules.flags.get(flag);
    if (!kind) continue;
    await one(kind, String(flag), now);
    // The item can land a sync or two before its flag; only a recent row is the same pickup.
    const f = rules.folds.get(flag);
    const prev = f && f.merge_s > 0 && ((await take.get(d.user_id, d.game_id, f.kind, f.id, now - f.merge_s)) as { shot_id: string | null } | undefined);
    if (!f || !prev) continue;
    await drop.run(d.user_id, d.game_id, f.kind, f.id);
    if (prev.shot_id) await adopt.run(prev.shot_id, d.user_id, d.game_id, kind, String(flag));
  }
  return bare;
}

/** A milestone event's entry; a step ("<id>@<step>") is its goal titled "<title>: <step>", a day of a per_day goal just the goal. */
function stepDef<T extends { title: string; per_day?: boolean }>(ms: Map<string, T>, id: string): T | undefined {
  const at = id.lastIndexOf("@");
  if (at < 0) return ms.get(id);
  const m = ms.get(id.slice(0, at));
  if (m?.per_day) return m;
  return m && { ...m, title: m.title === "Secret" ? m.title : `${m.title}: ${id.slice(at + 1)}` };
}

/** An auto shot arriving after its events were recorded gets attached to each goal its trigger names. */
export async function attachShot(c: Ctx, d: DeviceRow, shotId: string, trigger: string): Promise<void> {
  const upd = c.db.prepare("UPDATE events SET shot_id = ? WHERE user_id = ? AND game_id = ? AND kind = ? AND id = ? AND shot_id IS NULL");
  for (const part of trigger.split("|")) {
    const m = GOAL_RE.exec(part);
    if (m) await upd.run(shotId, d.user_id, d.game_id, m[1], m[2]);
  }
}

/** Title, description and label of an event a page records; undefined when no page names it. */
function pageEventText(pack: Pack | undefined, kind: string, id: string, milestoneTitle: (id: string) => string | undefined): { title: string; description: string; label: string } | undefined {
  for (const p of pack?.pages ?? []) {
    if (!p.events || eventKind(p) !== kind) continue;
    if (p.type === "items") {
      const e = p.entries.find((x) => x.id === id);
      if (e) return { title: e.title, description: "", label: p.events.label };
    } else if (p.type === "checklist") {
      for (const e of p.entries) {
        const r = e.rewards.find((x) => String(x.flag) === id);
        if (r) return { title: (r.milestone && milestoneTitle(r.milestone)) || r.title || id, description: e.title, label: p.events.label };
      }
    }
  }
  return undefined;
}

/** Keeps the first and last value seen per stat (and per breakdown key) for the device's local day. */
export async function recordSnapshot(c: Ctx, d: DeviceRow, tz: number): Promise<void> {
  const merged = await mergedState(c, d.user_id, d.game_id);
  const now = nowS(c);
  const date = dayKey(now, tz);
  const row = await c.db.prepare("SELECT data FROM days WHERE user_id = ? AND game_id = ? AND date = ?").get(d.user_id, d.game_id, date) as { data: string } | undefined;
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
  await c.db
    .prepare(
      `INSERT INTO days (user_id, game_id, date, data, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, game_id, date) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    )
    .run(d.user_id, d.game_id, date, json, now);
  if (!row) await c.db.prepare("DELETE FROM days WHERE user_id = ? AND game_id = ? AND date < ?").run(d.user_id, d.game_id, dayKey(now - YEAR_S, tz));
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

async function activeDays(c: Ctx, userId: string, gameId: string): Promise<DayRow[]> {
  const play = c.packs.get(gameId)?.play_time_stat;
  const byDate = new Map<string, DayRow>();
  const get = (date: string): DayRow => {
    let r = byDate.get(date);
    if (!r) byDate.set(date, (r = { date, events: 0, play_seconds: 0 }));
    return r;
  };
  for (const e of await c.db.prepare("SELECT day, COUNT(*) AS n FROM events WHERE user_id = ? AND game_id = ? GROUP BY day").all(userId, gameId) as { day: string; n: number }[])
    get(e.day).events = e.n;
  const rows = await c.db.prepare("SELECT date, data FROM days WHERE user_id = ? AND game_id = ?").all(userId, gameId) as { date: string; data: string }[];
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
    heavy(c, u);
    const gid = h.req.param("game_id") ?? "";
    if (!GAME_RE.test(gid)) throw new HttpError(400, "bad_game_id");
    const ok = await c.db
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
    return h.json({ ok: true, days: (await activeDays(c, u.id, gid)).slice(0, limit) });
  });

  app.get("/api/v1/games/:game_id/timeline", async (h) => {
    const { u, gid } = await known(h);
    let date = h.req.query("date");
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "bad_request");
    date ??= (await activeDays(c, u.id, gid))[0]?.date ?? dayKey(nowS(c), 0);
    const q = h.req.query("spoilers");
    const spoilers = q === undefined ? (await settingsFor(c, u.id)).spoilers : q === "1" || q === "true";

    const pack = c.packs.get(gid);
    const state = await mergedState(c, u.id, gid);
    const full = mergeCatalogue(pack, await defsFor(c, u.id, gid));
    const cat = spoilers ? full : redact(full, state);
    const byId = (list: { id: string }[]) => new Map(list.map((e) => [e.id, e as { id: string; title: string; description?: string; unit?: string; tiers?: number[]; breakdown?: { labels?: string }; daily?: boolean; daily_total?: boolean }]));
    const ms = byId(cat.milestones);
    const ach = byId(cat.achievements);
    const stats = byId(cat.stats);

    const evs = await c.db
      .prepare(
        `SELECT e.kind, e.id, e.at, s.id AS sid, s.blob_key, s.ui_key, s.width, s.height, s.variant
         FROM events e LEFT JOIN screenshots s ON s.id = e.shot_id
         WHERE e.user_id = ? AND e.game_id = ? AND e.day = ? ORDER BY e.at, e.kind, e.id`,
      )
      .all(u.id, gid, date) as { kind: string; id: string; at: number; sid: string | null; blob_key: string | null; ui_key: string | null; width: number; height: number; variant: string }[];
    const events = [];
    for (const e of evs) {
      const def = e.kind === "milestone" ? stepDef(ms, e.id) : e.kind === "achievement" ? ach.get(e.id) : pageEventText(pack, e.kind, e.id, (id) => ms.get(id)?.title);
      // Milestones dropped from the pack or its variant would show as raw ids.
      if (!def && (e.kind === "milestone" || e.kind === "achievement")) continue;
      const out: Record<string, unknown> = { at: e.at, kind: e.kind, id: e.id, title: def?.title ?? e.id, description: def?.description ?? "", ...(def && "label" in def ? { label: def.label } : {}) };
      if (e.sid && e.blob_key) {
        const url = (await c.blobs.signedGetUrl(e.blob_key)) ?? `/api/v1/screenshots/${e.sid}/raw`;
        const uiUrl = e.ui_key ? ((await c.blobs.signedGetUrl(e.ui_key)) ?? `/api/v1/screenshots/${e.sid}/raw?layer=ui`) : undefined;
        out.shot = { id: e.sid, url, width: e.width, height: e.height, variant: e.variant, has_ui: !!e.ui_key, ...(uiUrl && { ui_url: uiUrl }) };
      }
      events.push(out);
    }

    const row = await c.db.prepare("SELECT data, updated_at FROM days WHERE user_id = ? AND game_id = ? AND date = ?").get(u.id, gid, date) as { data: string; updated_at: number } | undefined;
    const outStats = [];
    for (const s of row ? deltas(JSON.parse(row.data) as DayData) : []) {
      const def = stats.get(s.id);
      if (def?.daily === false) continue;
      const o: Record<string, unknown> = { id: s.id, title: def?.title ?? s.id, unit: def?.unit ?? "raw", value: s.value, delta: s.delta, ...(def?.daily_total ? { daily_total: true } : {}) };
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
