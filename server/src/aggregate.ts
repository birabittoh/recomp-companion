import { type Ctx, mergedState, nowS } from "./ctx.js";

export interface Aggregate {
  available: boolean;
  players: number;
  computed_at: number;
  milestones: Record<string, number>;
  achievements: Record<string, number>;
  stats: Record<string, { p25: number; median: number; p75: number; mean: number; sum: number; n: number }>;
}

export function parseSettings(c: Ctx, raw: string | undefined): { spoilers: boolean; share_stats: boolean } {
  let s: { spoilers?: unknown; share_stats?: unknown } = {};
  try {
    s = JSON.parse(raw ?? "{}");
  } catch {
    /* defaults */
  }
  return { spoilers: s.spoilers === true, share_stats: typeof s.share_stats === "boolean" ? s.share_stats : c.cfg.aggDefaultShare };
}

export async function settingsFor(c: Ctx, userId: string): Promise<{ spoilers: boolean; share_stats: boolean }> {
  const r = await c.db.prepare("SELECT settings FROM users WHERE id = ?").get(userId) as { settings: string } | undefined;
  return parseSettings(c, r?.settings);
}

const ACTIVE_WINDOW_S = 90 * 86400;
const MAX_PLAYERS = 5000;
const inflight = new Map<string, Promise<Aggregate>>();

const pct = (n: number, d: number): number => Math.round((n / d) * 1000) / 10;
function quantile(sorted: number[], q: number): number {
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

async function compute(c: Ctx, gameId: string): Promise<Aggregate> {
  const t = nowS(c);
  const users = (
    await c.db
      .prepare("SELECT DISTINCT d.user_id AS id, u.settings FROM devices d JOIN users u ON u.id = d.user_id WHERE d.game_id = ? AND d.token_hash IS NOT NULL AND d.last_seen > ? LIMIT ?")
      .all(gameId, t - ACTIVE_WINDOW_S, MAX_PLAYERS) as { id: string; settings: string }[]
  ).filter((u) => parseSettings(c, u.settings).share_stats);

  const ms: Record<string, number> = {};
  const ach: Record<string, number> = {};
  const vals: Record<string, number[]> = {};
  let i = 0;
  for (const u of users) {
    const s = await mergedState(c, u.id, gameId);
    for (const [id, m] of Object.entries(s.milestones)) if (m.done) ms[id] = (ms[id] ?? 0) + 1;
    for (const [id, a] of Object.entries(s.achievements)) if (a.unlocked) ach[id] = (ach[id] ?? 0) + 1;
    for (const [id, v] of Object.entries(s.stats)) (vals[id] ??= []).push(v.v);
    // Yield regularly so a recompute never monopolises the event loop.
    if (++i % 100 === 0) await new Promise((r) => setImmediate(r));
  }
  const n = users.length;
  const available = n >= c.cfg.aggMinPlayers;
  const out: Aggregate = { available, players: available ? n : 0, computed_at: t, milestones: {}, achievements: {}, stats: {} };
  if (available) {
    for (const [id, k] of Object.entries(ms)) out.milestones[id] = pct(k, n);
    for (const [id, k] of Object.entries(ach)) out.achievements[id] = pct(k, n);
    for (const [id, v] of Object.entries(vals)) {
      // A distribution over a handful of people identifies them; stay conservative.
      if (v.length < c.cfg.aggMinPlayers) continue;
      v.sort((a, b) => a - b);
      // Timers and counters get a mean and a community total; no min or max, which single out one player.
      const sum = v.reduce((a, b) => a + b, 0);
      out.stats[id] = { p25: quantile(v, 0.25), median: quantile(v, 0.5), p75: quantile(v, 0.75), mean: sum / v.length, sum, n: v.length };
    }
  }
  return out;
}

/** Cached per game; recomputed lazily (only when someone asks) at most once per TTL. */
export async function aggregateFor(c: Ctx, gameId: string): Promise<Aggregate> {
  const row = await c.db.prepare("SELECT data, computed_at FROM aggregates WHERE game_id = ?").get(gameId) as { data: string; computed_at: number } | undefined;
  if (row && nowS(c) - row.computed_at < c.cfg.aggTtlS) return JSON.parse(row.data) as Aggregate;
  const key = `${gameId}`;
  let p = inflight.get(key);
  if (!p) {
    p = compute(c, gameId)
      .then(async (a) => {
        await c.db.prepare("INSERT INTO aggregates (game_id, data, computed_at) VALUES (?, ?, ?) ON CONFLICT(game_id) DO UPDATE SET data = excluded.data, computed_at = excluded.computed_at").run(gameId, JSON.stringify(a), a.computed_at);
        return a;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}
