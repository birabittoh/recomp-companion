import { t } from "./i18n";
import type { Achievement, Catalogue, GameData, GameState, Marker, Milestone, Stat } from "./types";

export interface MilestoneView extends Milestone {
  done: boolean;
  progress: number;
  hidden: boolean;
  at?: number;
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
    return { ...m, done, progress: s?.progress ?? 0, at: s?.at, hidden: !!m.secret && !done && redacted(m) };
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

export const counter = (m: MilestoneView): string | null =>
  m.total && m.total > 0 ? `${m.done ? m.total : Math.min(m.progress, m.total)}/${m.total}` : null;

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

export function milestoneProgress(views: MilestoneView[]): Progress {
  return progressOf(views.filter((v) => v.done).length, views.length);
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
