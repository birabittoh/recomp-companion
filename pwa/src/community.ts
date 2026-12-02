import { api } from "./api";
import { cacheGet, cacheSet } from "./cache";
import { formatStat } from "./format";
import { t } from "./i18n";
import type { Aggregate, StatDist } from "./types";

const TTL_MS = 60 * 60 * 1000; // the server recomputes hourly at most
export const RARE_BELOW = 10;

const inflight = new Map<string, Promise<Aggregate | null>>();

/** Cached for an hour; falls back to older cached numbers when offline. */
export function loadAggregate(gameId: string, now = Date.now()): Promise<Aggregate | null> {
  const key = `agg:${gameId}`;
  const hit = cacheGet<Aggregate>(key);
  if (hit && now - hit.at < TTL_MS) return Promise.resolve(hit.data);
  const running = inflight.get(key);
  if (running) return running;
  const p = api
    .aggregate(gameId)
    .then((a) => {
      cacheSet(key, a);
      return a;
    })
    .catch(() => hit?.data ?? null)
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export const pctText = (p: number) => `${p >= 10 || Number.isInteger(p) ? Math.round(p) : p.toFixed(1)}%`;

export const communityLine = (p: number) => t("{pct} of players", { pct: pctText(p) });

export const isRare = (p: number | undefined) => p !== undefined && p < RARE_BELOW;

export interface StatBar {
  band: [number, number];
  median: number;
  you: number;
  verdict: "below" | "typical" | "above";
}

/** Positions (0..1) of the community band, median and the player on one axis. */
export function statBar(value: number, d: StatDist): StatBar | null {
  const max = Math.max(d.p75 * 1.25, value * 1.08, d.p75 + 1e-9);
  if (!(max > 0)) return null;
  const f = (v: number) => Math.min(1, Math.max(0, v / max));
  return {
    band: [f(d.p25), f(d.p75)],
    median: f(d.median),
    you: f(value),
    verdict: value < d.p25 ? "below" : value > d.p75 ? "above" : "typical",
  };
}

export const bandText = (d: StatDist, unit?: string) =>
  t("Typical {lo} to {hi}, median {mid}", { lo: formatStat(d.p25, unit), hi: formatStat(d.p75, unit), mid: formatStat(d.median, unit) });
