import { t } from "./i18n";
import type { Achievement, Catalogue, GameData, GameState, Marker, Milestone, Stat } from "./types";

export interface MilestoneView extends Milestone {
  done: boolean;
  progress: number;
  hidden: boolean;
  at?: number;
  /** What the newest blob says, where it differs: the pages show that one. */
  now?: { done: boolean; progress: number };
}

export interface Group<T> {
  id: string;
  title: string;
  items: T[];
}

const byOrder = <T extends { order?: number; title?: string | null; id: string }>(a: T, b: T) =>
  (a.order ?? 0) - (b.order ?? 0) || (a.title ?? a.id).localeCompare(b.title ?? b.id);

/** The server sends secrets as a bare "Secret" stub unless spoilers are on. */
const redacted = (e: { title?: string | null; description?: string | null }) =>
  !e.description && (!e.title || e.title === "Secret");

export const OTHER = "_other";

function group<T extends { category?: string | null }>(
  items: T[],
  catalogue: Catalogue,
  fallback: string,
): Group<T>[] {
  const cats = [...catalogue.categories].sort(byOrder);
  const known = new Set(cats.map((c) => c.id));
  const out: Group<T>[] = cats.map((c) => ({ id: c.id, title: c.title, items: [] as T[] }));
  const idx = new Map(out.map((g) => [g.id, g]));
  const other: Group<T> = { id: OTHER, title: fallback, items: [] };
  for (const it of items) {
    const g = it.category && known.has(it.category) ? idx.get(it.category)! : other;
    g.items.push(it);
  }
  if (other.items.length) out.push(other);
  return out.filter((g) => g.items.length);
}

export function milestoneViews(cat: Catalogue, state: GameState): MilestoneView[] {
  return [...cat.milestones].sort(byOrder).map((m) => {
    const s = state.milestones?.[m.id];
    const done = !!s?.done;
    return { ...m, done, progress: s?.progress ?? 0, at: s?.at, now: s?.now, hidden: !!m.secret && !done && redacted(m) };
  });
}

/** A milestone's map markers: `markers` when present, else the single `marker`. */
export const milestoneMarkers = (m: { marker?: Marker | null; markers?: Marker[] }): Marker[] =>
  m.markers ?? (m.marker ? [m.marker] : []);

export function groupMilestones(views: MilestoneView[], cat: Catalogue): Group<MilestoneView>[] {
  return group(views, cat, t("Other"));
}

export function groupStats(cat: Catalogue): Group<Stat>[] {
  return group([...cat.stats].filter((s) => !s.collection).sort(byOrder), cat, t("General"));
}

/** The count a goal's bar runs to: its next step for a goal with steps, else its total. */
export function goalTarget(m: MilestoneView): number | undefined {
  const total = m.total ?? m.steps?.[m.steps.length - 1];
  if (!m.steps || m.done) return total;
  return m.steps.find((s) => s > m.progress) ?? total;
}

export const counter = (m: MilestoneView): string | null => {
  if (m.per_day) return m.done ? t("Days: {n}", { n: m.progress }) : null;
  const target = goalTarget(m);
  return target && target > 0 ? `${m.done ? target : Math.min(m.progress, target)}/${target}` : null;
};

/** A step event's id is "<goal>@<step>". */
export function splitStep(id: string): { id: string; step?: string } {
  const at = id.lastIndexOf("@");
  return at < 0 ? { id } : { id: id.slice(0, at), step: id.slice(at + 1) };
}

export function milestoneTitle(m: MilestoneView): string {
  return m.hidden ? t("Secret milestone") : m.title || m.id;
}

export interface Progress {
  done: number;
  total: number;
  /** Whole percent; 100 only when everything is done. */
  percent: number;
}

export function progressOf(done: number, total: number): Progress {
  if (total <= 0) return { done, total, percent: 0 };
  return { done, total, percent: Math.min(100, done === total ? 100 : Math.floor((done / total) * 100)) };
}

/** A goal the totals count: a per_day one never ends. */
export const counted = (m: { per_day?: boolean }): boolean => !m.per_day;

export function milestoneProgress(views: MilestoneView[]): Progress {
  const goals = views.filter(counted);
  return progressOf(goals.filter((v) => v.done).length, goals.length);
}

export interface AchievementTotals {
  unlocked: number;
  total: number;
  score: number;
  scoreTotal: number;
}

export interface AchievementView extends Achievement {
  unlocked: boolean;
  at?: number;
  hidden: boolean;
}

export function achievementViews(cat: Catalogue, state: GameState): AchievementView[] {
  return cat.achievements
    .map((a) => {
      const s = state.achievements?.[a.id];
      const unlocked = !!s?.unlocked;
      return { ...a, unlocked, at: s?.at, hidden: !!a.secret && !unlocked && redacted(a) };
    })
    .sort((a, b) => Number(b.unlocked) - Number(a.unlocked) || (b.at ?? 0) - (a.at ?? 0) || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export function achievementTotals(views: AchievementView[]): AchievementTotals {
  let score = 0;
  let scoreTotal = 0;
  let unlocked = 0;
  for (const a of views) {
    scoreTotal += a.gamerscore ?? 0;
    if (a.unlocked) {
      unlocked++;
      score += a.gamerscore ?? 0;
    }
  }
  return { unlocked, total: views.length, score, scoreTotal };
}

export function overall(data: GameData): Progress {
  const s = data.summary;
  if (s?.milestones_total !== undefined && s.milestones_done !== undefined && s.percent !== undefined) {
    // Milestones, trophies and the pages with a collection (equipment, session rewards) in one figure.
    const done = s.milestones_done + (s.achievements_done ?? 0) + (s.collected_done ?? 0);
    const total = s.milestones_total + (s.achievements_total ?? 0) + (s.collected_total ?? 0);
    return { done, total, percent: Math.round(s.percent) };
  }
  return milestoneProgress(milestoneViews(data.catalogue, data.state));
}
