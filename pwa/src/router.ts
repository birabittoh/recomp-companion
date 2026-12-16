import { useEffect, useState } from "preact/hooks";
import { BASE, inBase, withBase } from "./base";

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

export function navigate(path: string, replace = false): void {
  const to = withBase(path);
  if (replace) history.replaceState({ depth: depth() }, "", to);
  else history.pushState({ depth: depth() + 1 }, "", to);
  window.dispatchEvent(new Event(EVT));
  window.scrollTo(0, 0);
}

/** Changes the query of the address shown, so it can be copied or reloaded; the page stays as it is. */
export function showQuery(q: URLSearchParams): void {
  const to = `${location.pathname}?${q}`;
  if (to !== location.pathname + location.search) history.replaceState(history.state, "", to);
}

export function useRoute(): Route {
  const read = () => parseRoute(location.pathname, location.search);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("popstate", on);
    window.addEventListener(EVT, on);
    return () => {
      window.removeEventListener("popstate", on);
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
