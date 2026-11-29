import type { GameData, Home, HomeTile } from "./types";

/** Home tile view name to the route segment under /games/:id (identical today; kept as the single place to change it). */
export const VIEW_ROUTE: Record<string, string> = {
  overview: "overview",
  timeline: "timeline",
  goals: "goals",
  stats: "stats",
  trophies: "trophies",
  photos: "photos",
  map: "map",
  community: "community",
  party: "party",
};

export const VIEW_TITLE: Record<string, string> = {
  overview: "Overview",
  timeline: "Daily progress",
  goals: "Goals",
  stats: "Stats",
  trophies: "Trophies",
  photos: "Photos",
  map: "Map",
  community: "Community",
  party: "Party",
  settings: "Settings",
};

/** Route segment back to a display title (for the page header). */
export const ROUTE_TITLE: Record<string, string> = Object.fromEntries(
  Object.entries(VIEW_ROUTE).map(([v, r]) => [r, VIEW_TITLE[v]]),
);

export interface Tile {
  view: string;
  title: string;
  icon?: string;
  style: "light" | "dark";
  href: string;
}

/** Segments used by earlier builds keep working. */
export const LEGACY_ROUTE: Record<string, string> = { milestones: "goals", achievements: "trophies", shots: "photos", maps: "map" };

const known = (v: string) => v === "settings" || v in VIEW_ROUTE;

export function tileHref(gameId: string, t: HomeTile): string {
  if (t.view === "settings") return "/settings";
  const base = `/games/${encodeURIComponent(gameId)}/${VIEW_ROUTE[t.view]}`;
  return t.view === "goals" && t.params?.category ? `${base}?category=${encodeURIComponent(t.params.category)}` : base;
}

/** The pack's tiles, or a sensible default set from the views that have data. */
export function resolveTiles(gameId: string, home: Home | null | undefined, data: GameData): Tile[] {
  const cat = data.catalogue;
  const hasMaps = (data.pack?.maps?.length ?? 0) > 0;
  let tiles: HomeTile[] = (home?.tiles ?? []).filter((t) => known(t.view));
  if (tiles.length === 0) {
    tiles = [{ view: "overview" }, { view: "timeline" }];
    if (cat.milestones.length) tiles.push({ view: "goals" });
    if (cat.stats.length) tiles.push({ view: "stats" });
    if (cat.achievements.length) tiles.push({ view: "trophies" });
    tiles.push({ view: "photos" });
    if (hasMaps) tiles.push({ view: "map" });
    tiles.push({ view: "community" }, { view: "settings" });
  }
  return tiles
    .filter((t) => t.view !== "map" || hasMaps)
    .map((t, i) => ({
      view: t.view,
      title:
        t.title ||
        (t.params?.category && cat.categories.find((c) => c.id === t.params!.category)?.title) ||
        VIEW_TITLE[t.view],
      icon: t.icon,
      style: t.style ?? (i % 3 === 2 ? "dark" : "light"),
      href: tileHref(gameId, t),
    }));
}
