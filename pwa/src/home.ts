import { t } from "./i18n";
import { tileTitle } from "./packstrings";
import type { GameData, Home, HomeTile } from "./types";
import { effectiveVariant, matchesVariant } from "./variant";
import { albumInPhotos, albumTitle, hasAlbum } from "./album";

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
  challenges: "challenges",
  equipment: "equipment",
  album: "album",
};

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
    party: t("Party"),
    challenges: t("Challenges"),
    equipment: t("Equipment"),
    album: t("Album"),
    settings: t("Settings"),
  }[view];

/** Route segments that are views. */
export const ROUTES = new Set(Object.values(VIEW_ROUTE));

/** Route segment back to a display title (for the page header). */
export const routeTitle = (route: string): string | undefined => {
  const view = Object.keys(VIEW_ROUTE).find((v) => VIEW_ROUTE[v] === route);
  return view ? viewTitle(view) : undefined;
};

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
  const variant = effectiveVariant(data);
  const hasMaps = (data.pack?.maps?.length ?? 0) > 0;
  const hasChallenges = (data.pack?.challenges?.entries.length ?? 0) > 0;
  const hasEquipment = (data.pack?.equipment?.entries.length ?? 0) > 0;
  const withAlbum = hasAlbum(data);
  let tiles: HomeTile[] = (home?.tiles ?? []).filter((t) => known(t.view));
  if (tiles.length === 0) {
    tiles = [{ view: "overview" }, { view: "timeline" }];
    if (cat.milestones.length) tiles.push({ view: "goals" });
    if (cat.stats.length) tiles.push({ view: "stats" });
    if (cat.achievements.length) tiles.push({ view: "trophies" });
    tiles.push({ view: "photos" });
    if (hasMaps) tiles.push({ view: "map" });
    if (hasChallenges) tiles.push({ view: "challenges" });
    if (hasEquipment) tiles.push({ view: "equipment" });
    if (withAlbum && !albumInPhotos(data)) tiles.push({ view: "album" });
    if (data.pack?.community !== false) tiles.push({ view: "community" });
    tiles.push({ view: "settings" });
  }
  return tiles
    .filter((t) => t.view !== "map" || hasMaps)
    .filter((t) => t.view !== "challenges" || hasChallenges)
    .filter((t) => t.view !== "equipment" || hasEquipment)
    .filter((t) => t.view !== "album" || withAlbum)
    .filter((t) => t.view !== "community" || data.pack?.community !== false)
    .filter((t) => matchesVariant(t.variants, variant))
    .map((t, i) => ({
      view: t.view,
      title:
        t.title ||
        (t.view === "album" && albumTitle(data)) ||
        (t.params?.category && cat.categories.find((c) => c.id === t.params!.category)?.title) ||
        (viewTitle(t.view) ?? t.view),
      icon: t.icon,
      style: t.style ?? (i % 3 === 2 ? "dark" : "light"),
      href: tileHref(gameId, t),
    }));
}
