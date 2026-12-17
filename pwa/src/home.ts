import { GUEST_HIDDEN_VIEWS } from "./guest";
import { t } from "./i18n";
import { tileTitle } from "./packstrings";
import { pageHasContent, pageTitle, pagesOf } from "./pages";
import type { GameData, Home, HomeTile } from "./types";
import { effectiveVariant, matchesVariant } from "./variant";

/** Built-in views; everything else under /games/:id/ is one of the pack's pages. */
export const BUILTIN_VIEWS = ["overview", "timeline", "goals", "stats", "trophies", "photos", "map", "community"];

/** Built-in title of a view in the current language; a pack can override it through its `tiles` strings. */
export const viewTitle = (view: string, category?: string): string | undefined =>
  tileTitle(view, category) ??
  {
    overview: t("Overview"),
    timeline: t("Daily progress"),
    goals: t("Goals"),
    stats: t("Stats"),
    trophies: t("Trophies"),
    photos: t("Photos"),
    map: t("Map"),
    community: t("Community"),
    settings: t("Settings"),
  }[view];

/** Display title of a route under /games/:id: a built-in view or a page. */
export const routeTitle = (route: string, data?: GameData | null): string | undefined => {
  const page = pagesOf(data).find((p) => p.id === route);
  return page ? pageTitle(page) : BUILTIN_VIEWS.includes(route) ? viewTitle(route) : undefined;
};

export interface Tile {
  view: string;
  title: string;
  icon?: string;
  style: "light" | "dark";
  href: string;
  /** A goals tile kept to one category. */
  category?: string;
}

/** Segments used by earlier builds keep working. */
export const LEGACY_ROUTE: Record<string, string> = { milestones: "goals", achievements: "trophies", shots: "photos", maps: "map" };

export function tileHref(gameId: string, t: HomeTile): string {
  if (t.view === "settings") return "/settings";
  const base = `/games/${encodeURIComponent(gameId)}/${encodeURIComponent(t.view)}`;
  return t.view === "goals" && t.params?.category ? `${base}?category=${encodeURIComponent(t.params.category)}` : base;
}

const LOCAL_VIEWS = ["overview", "stats"];

/** Whether a route can show anything for this game: a built-in view with data, or a page with content. */
export function viewAvailable(view: string, data: GameData): boolean {
  if (view === "settings") return true;
  // A save opened in the browser has progress and numbers, but no history or pictures.
  if (data.guest && GUEST_HIDDEN_VIEWS.includes(view) && !(data.local && LOCAL_VIEWS.includes(view))) return false;
  if (view === "map") return (data.pack?.maps?.length ?? 0) > 0;
  if (view === "community") return data.pack?.community !== false;
  if (BUILTIN_VIEWS.includes(view)) return true;
  const page = pagesOf(data).find((p) => p.id === view);
  // An album holds the player's own pictures.
  if (data.guest && page?.type === "album") return false;
  return !!page && pageHasContent(page);
}

/** The pack's tiles, or a sensible default set from the views and pages that have data. */
export function resolveTiles(gameId: string, home: Home | null | undefined, data: GameData): Tile[] {
  const cat = data.catalogue;
  const variant = effectiveVariant(data);
  let tiles: HomeTile[] = home?.tiles ?? [];
  if (tiles.length === 0) {
    tiles = [{ view: "overview" }, { view: "timeline" }];
    if (cat.milestones.length) tiles.push({ view: "goals" });
    if (cat.stats.length) tiles.push({ view: "stats" });
    if (cat.achievements.length) tiles.push({ view: "trophies" });
    tiles.push({ view: "photos" }, { view: "map" });
    for (const p of pagesOf(data)) tiles.push({ view: p.id });
    tiles.push({ view: "community" }, { view: "settings" });
  }
  return tiles
    .filter((t) => viewAvailable(t.view, data))
    .filter((t) => matchesVariant(t.variants, variant))
    .map((t, i) => ({
      view: t.view,
      title:
        t.title ||
        (t.params?.category && cat.categories.find((c) => c.id === t.params!.category)?.title) ||
        (routeTitle(t.view, data) ?? viewTitle(t.view) ?? t.view),
      icon: t.icon,
      style: t.style ?? (i % 3 === 2 ? "dark" : "light"),
      href: tileHref(gameId, t),
      category: t.view === "goals" ? t.params?.category : undefined,
    }));
}
