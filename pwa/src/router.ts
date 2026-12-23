import { useEffect, useState } from "preact/hooks";
import { BASE, inBase, withBase } from "./base";
import { begin, track } from "./progress";

export interface Route {
  name: "home" | "pair" | "settings" | "game" | "notfound";
  gameId?: string;
  tab?: string;
  /** Third segment, e.g. the character of /games/:id/<roster page>/:character. */
  sub?: string;
  params: URLSearchParams;
}

/** The app's own pages, which a scoped app keeps under its base next to the game's views. */
const APP_PAGES = ["pair", "settings"];

export function parseRoute(path: string, search: string, base = BASE): Route {
  const params = new URLSearchParams(search);
  let seg = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (base && path.startsWith(`${base}/`)) {
    const rest = path.slice(base.length + 1).split("/").filter(Boolean).map(decodeURIComponent);
    if (APP_PAGES.includes(rest[0])) seg = rest;
  }
  if (seg.length === 0) return { name: "home", params };
  if (seg[0] === "pair") return { name: "pair", params };
  if (seg[0] === "settings") return { name: "settings", params };
  if (seg[0] === "games" && seg[1]) return { name: "game", gameId: seg[1], tab: seg[2], sub: seg[3], params };
  return { name: "notfound", params };
}

const EVT = "rcomp:navigate";

const depth = (): number => (history.state as { depth?: number } | null)?.depth ?? 0;

/** True when the previous history entry is a page of this app. */
export const canGoBack = (): boolean => depth() > 0;

/** Loads what a route needs before it replaces the one shown; null when nothing is missing (preload.ts). */
type Preload = (next: Route, now: Route) => Promise<unknown> | null;
let preload: Preload | null = null;
export const setPreload = (f: Preload | null): void => void (preload = f);
/** A page that takes longer opens anyway, and shows its own loading. */
const WAIT_MS = 8_000;

const current = () => parseRoute(location.pathname, location.search);
/** The route on screen: behind the address while Back waits for its page. */
let shown: Route = current();
/** Counts the moves; one that is overtaken by the next never happens. */
let turn = 0;
let backWaits = false;

/** Opens `next` once it is loaded, at once when it is; false when it has to wait. */
function open(next: Route, commit: () => void): boolean {
  const mine = ++turn;
  backWaits = false;
  const wait = preload?.(next, shown) ?? null;
  const go = () => {
    backWaits = false;
    shown = next;
    commit();
  };
  if (!wait) {
    go();
    return true;
  }
  void track(Promise.race([wait, new Promise((r) => setTimeout(r, WAIT_MS))])).then(
    () => mine === turn && go(),
    () => mine === turn && go(),
  );
  return false;
}

/** Where each page of the history was scrolled to when it was left, by depth. */
const scrolled = new Map<number, number>();

export function navigate(path: string, replace = false): void {
  const to = withBase(path);
  const url = new URL(to, location.href);
  const now = open(parseRoute(url.pathname, url.search), () => {
    scrolled.set(depth(), window.scrollY);
    if (replace) history.replaceState({ depth: depth() }, "", to);
    else history.pushState({ depth: depth() + 1 }, "", to);
    window.dispatchEvent(new Event(EVT));
    window.scrollTo(0, 0);
  });
  // A click always shows in the bar, also when there is nothing to load.
  if (now && !replace) begin()();
}

function onPop(): void {
  let waited = false;
  const now = open(current(), () => {
    window.dispatchEvent(new Event(EVT));
    // The browser scrolled the page that was still up, not this one.
    if (waited) requestAnimationFrame(() => window.scrollTo(0, scrolled.get(depth()) ?? 0));
  });
  waited = backWaits = !now;
  if (now) begin()();
}

/** Changes the query of the address shown, so it can be copied or reloaded; the page stays as it is. */
export function showQuery(q: URLSearchParams): void {
  // The address is already the next page's.
  if (backWaits) return;
  const to = `${location.pathname}?${q}`;
  if (to !== location.pathname + location.search) history.replaceState(history.state, "", to);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => (shown = current()));
  useEffect(() => {
    const on = () => setRoute(shown);
    window.addEventListener("popstate", onPop);
    window.addEventListener(EVT, on);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener(EVT, on);
    };
  }, []);
  return route;
}

/** Turns same-origin anchor clicks into history navigation. */
export function interceptLinks(root: HTMLElement): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const a = (e.target as HTMLElement).closest?.("a");
    if (!a || a.target || a.hasAttribute("download") || a.hasAttribute("data-native")) return;
    const url = new URL(a.href, location.href);
    // Outside the base lives another app: the browser opens it.
    const rest = url.pathname.slice(BASE.length);
    if (url.origin !== location.origin || !inBase(url.pathname) || rest.startsWith("/auth/") || rest.startsWith("/packs/")) return;
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  };
  root.addEventListener("click", onClick);
  return () => root.removeEventListener("click", onClick);
}
