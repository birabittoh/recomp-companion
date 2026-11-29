import type { BreakdownRow, Stat, StatValue, Tier } from "./types";

/** A stat's total: the number itself, or the sum of a breakdown object. */
export const statTotal = (v: StatValue | undefined): number | undefined =>
  v === undefined ? undefined : typeof v === "number" ? v : Object.values(v).reduce((a, b) => a + b, 0);

export const splitKey = (k: string): { group: string; key: string } => {
  const i = k.indexOf("/");
  return i < 0 ? { group: "", key: k } : { group: k.slice(0, i), key: k.slice(i + 1) };
};

/** Rows for a breakdown stat value, largest first. Labels come from the pack's label tables. */
export function breakdownRows(
  value: StatValue | undefined,
  stat: Stat,
  labels: Record<string, Record<string, string>> | undefined,
): BreakdownRow[] {
  if (!value || typeof value === "number") return [];
  const table = stat.breakdown?.labels ? labels?.[stat.breakdown.labels] : undefined;
  return Object.entries(value)
    .map(([k, v]) => {
      const { group, key } = splitKey(k);
      return { key, group, label: table?.[key] ?? key, value: v };
    })
    .sort((a, b) => b.value - a.value || a.label!.localeCompare(b.label!));
}

export interface GroupInfo {
  id: string;
  title: string;
}

/** Groups present in the rows, in the order the pack declares them. */
export function groupsOf(rows: { group?: string | null }[], titles: Record<string, string> | undefined): GroupInfo[] {
  const present = new Set(rows.map((r) => r.group || ""));
  const declared = Object.keys(titles ?? {}).filter((g) => present.has(g));
  const extra = [...present].filter((g) => !declared.includes(g) && g !== "");
  return [...declared, ...extra].map((id) => ({ id, title: titles?.[id] ?? id }));
}

/** The group with the largest total, so the toggle opens on what matters. */
export function busiestGroup(rows: { group?: string | null; delta?: number; value: number }[], groups: GroupInfo[]): string {
  let best = groups[0]?.id ?? "";
  let max = -Infinity;
  for (const g of groups) {
    const t = rows.filter((r) => (r.group || "") === g.id).reduce((a, r) => a + (r.delta ?? r.value), 0);
    if (t > max) {
      max = t;
      best = g.id;
    }
  }
  return best;
}

/** Thresholds around a value; `next` is null once every tier is reached. */
export function tierOf(tiers: number[] | undefined, value: number): Tier | undefined {
  if (!tiers || tiers.length === 0) return undefined;
  const sorted = [...tiers].sort((a, b) => a - b);
  const prev = [...sorted].reverse().find((t) => t <= value) ?? 0;
  const next = sorted.find((t) => t > value) ?? null;
  return { prev, next, value };
}

export interface TierBar {
  /** Fractions of the bar (0..1): progress before today, today's gain, the rest. */
  base: number;
  gain: number;
  left: number;
  remaining: number | null;
}

export function tierBar(t: Tier, delta = 0): TierBar {
  if (t.next === null) return { base: 1, gain: 0, left: 0, remaining: null };
  const prev = t.prev ?? 0;
  const span = Math.max(1, t.next - prev);
  const done = Math.min(span, Math.max(0, t.value - prev));
  const gain = Math.min(done, Math.max(0, delta));
  return { base: (done - gain) / span, gain: gain / span, left: 1 - done / span, remaining: t.next - t.value };
}
