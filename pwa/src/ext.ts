import type { ComponentType } from "preact";
import ext from "virtual:rcomp-ext";
import type { CustomPage, GameData, GameMap } from "./types";

/** What a page component of an extension gets. */
export interface PageProps {
  data: GameData;
  gameId: string;
  page: CustomPage;
  /** Segment after the page in the URL (/games/:id/:page/:sub), for a detail screen. */
  sub?: string;
  params: URLSearchParams;
  spoilers: boolean;
  /** The game is running and connected. */
  online: boolean;
}

/** A game's own code, built in from RCOMP_EXT_DIR (docs/pwa.md, "Extensions"). */
export interface Extension {
  /** Components of `custom` pages, by the page's `component`. */
  pages?: Record<string, ComponentType<PageProps>>;
  /** Title of a detail screen in the top bar; the page's own title otherwise. */
  subTitle?: (p: Omit<PageProps, "params" | "online" | "spoilers"> & { sub: string; spoilers: boolean }) => string | undefined;
  /** Shown under the tiles of the game's home (a guest's "open a save", a party summary). */
  home?: ComponentType<{ data: GameData; gameId: string; spoilers: boolean }>;
  /** Shown under the open map (what can be met there, say). */
  mapInfo?: ComponentType<{ data: GameData; gameId: string; map: GameMap; spoilers: boolean }>;
}

export const extension: Extension = ext;
