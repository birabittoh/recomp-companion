import { extension } from "./ext";
import { tileTitle } from "./packstrings";
import type { GameData, Page, PageLink, RosterPage } from "./types";

/** The pack's pages for the effective variant (spec 4.3). */
export const pagesOf = (data: GameData | null | undefined): Page[] => data?.pack?.pages ?? [];

export const pageById = (data: GameData | null | undefined, id: string | undefined): Page | undefined =>
  id ? pagesOf(data).find((p) => p.id === id) : undefined;

/** The roster the other pages name characters from: the pack's first roster page. */
export const rosterOf = (data: GameData | null | undefined): RosterPage | undefined =>
  pagesOf(data).find((p): p is RosterPage => p.type === "roster");

/** Title of a page: the pack's tile translation, else its own title, else its id. */
export const pageTitle = (p: Page): string => tileTitle(p.id) ?? p.title ?? p.id;

/** A page is worth a tile when it has something to show. */
export function pageHasContent(p: Page): boolean {
  switch (p.type) {
    case "checklist":
    case "items":
      return p.entries.length > 0;
    case "roster":
      return p.characters.length > 0 || !!p.request;
    case "album":
      return true;
    case "custom":
      return !!extension.pages?.[p.component];
  }
}

export const pageHref = (gameId: string, page: string, focus?: string): string =>
  `/games/${encodeURIComponent(gameId)}/${encodeURIComponent(page)}${focus ? `?focus=${encodeURIComponent(focus)}` : ""}`;

/** A pack link: a custom page has a screen for the entry, the other types show it in their list. */
export function linkHref(data: GameData, gameId: string, l: PageLink): string {
  if (pageById(data, l.page)?.type !== "custom") return pageHref(gameId, l.page, l.id);
  const q = l.params ? `?${new URLSearchParams(l.params)}` : "";
  return `${pageHref(gameId, l.page)}/${encodeURIComponent(l.id)}${q}`;
}
