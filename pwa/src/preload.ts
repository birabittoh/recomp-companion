import { api, packUrl, prime } from "./api";
import { cacheGet } from "./cache";
import { loadAggregate } from "./community";
import { extension } from "./ext";
import { isGuest } from "./guest";
import { LEGACY_ROUTE, viewAvailable } from "./home";
import { findMap } from "./mapalias";
import { loadOverview, overviewSources } from "./overview";
import { pageById } from "./pages";
import type { Route } from "./router";
import type { GameData, User } from "./types";
import { effectiveVariant } from "./variant";
import { loadMarkers } from "./views/maps";

// What a page needs before it can be drawn, loaded while the page before it stays up. The page then
// asks for the same things itself and finds them here: replies through `prime`, files in their caches.

interface Here {
  gameId: string;
  data: GameData;
  spoilers: boolean;
}
let user: User | null = null;
let here: Here | null = null;
export const setPreloadUser = (u: User | null): void => void (user = u);
/** The game on screen, as its pages get it; null when none is. */
export const setPreloadGame = (h: Here | null): void => void (here = h);

const images = new Map<string, Promise<unknown>>();
/** A picture in the browser's cache and decoded; one that fails is left to the page. */
export function preloadImage(url: string): Promise<unknown> {
  let p = images.get(url);
  if (!p) {
    const i = new Image();
    i.src = url;
    p = (i.decode ? i.decode() : Promise.resolve()).catch(() => void images.delete(url));
    images.set(url, p);
  }
  return p;
}

const all = (l: (Promise<unknown> | null | undefined)[]): Promise<unknown> | null => {
  const wait = l.filter((p): p is Promise<unknown> => !!p);
  return wait.length ? Promise.allSettled(wait) : null;
};

const sameView = (a: Route, b: Route) => a.name === b.name && a.gameId === b.gameId && a.tab === b.tab;

function map(h: Here, next: Route): Promise<unknown> | null {
  const { data, gameId } = h;
  const maps = data.pack?.maps ?? [];
  const sources = overviewSources(data.pack?.overview);
  const world = sources.length ? maps.find((m) => m.world) : undefined;
  const asked = findMap(maps, next.params.get("map"));
  const at = findMap(maps, data.state.location?.map_id);
  const shown = asked ?? at;
  if (sources.length && (next.params.get("world") || !shown || shown === world)) return all(sources.map((s) => loadOverview(gameId, s)));
  const m = shown ?? maps[0];
  return m ? all([loadMarkers(gameId, m, effectiveVariant(data)), preloadImage(packUrl(gameId, m.image))]) : null;
}

/** The loading to wait for before `next` replaces `now`; null when there is none. */
export function preloadRoute(next: Route, now: Route): Promise<unknown> | null {
  if (!user) return null;
  const guest = isGuest(user);
  if (next.name === "settings") return guest || now.name === "settings" ? null : all([prime(api.devices), prime(api.saves)]);
  if (next.name !== "game" || !next.gameId) return null;
  const gameId = next.gameId;
  if (here?.gameId !== gameId) {
    const spoilers = !!user.settings?.spoilers;
    return guest || cacheGet(`game:${gameId}:${spoilers ? "s" : "n"}`) ? null : all([prime(() => api.game(gameId, spoilers))]);
  }
  const h = here;
  const view = LEGACY_ROUTE[next.tab ?? ""] ?? next.tab ?? "";
  if (!view || !viewAvailable(view, h.data)) return null;
  const date = next.params.get("date") ?? undefined;
  const days = () => all([prime(() => api.days(gameId)), prime(() => api.timeline(gameId, date))]);
  const stays = sameView(next, now) && date === (now.params.get("date") ?? undefined);
  switch (view) {
    case "timeline":
      return stays ? null : days();
    case "goals": {
      // Its Recent tab is the timeline; opened without a choice, it may be that one.
      const show = next.params.get("show");
      const recent = show === "recent" || (!show && !next.params.has("category") && !next.params.has("focus"));
      return !h.data.pack?.goals_recent || h.data.guest || !recent || (stays && now.params.get("show") === show) ? null : days();
    }
    case "photos":
      return stays ? null : all([prime(() => api.screenshots(gameId))]);
    case "community":
      return all([loadAggregate(gameId)]);
    case "map":
      return map(h, next);
  }
  const page = pageById(h.data, view);
  if (page?.type !== "custom") return null;
  return extension.preload?.({ ...h, page, sub: next.sub, params: next.params, user }) ?? null;
}
