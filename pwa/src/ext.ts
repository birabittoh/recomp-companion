import type { ComponentType } from "preact";
import ext from "virtual:rcomp-ext";
import type { CustomPage, GameData, GameMap, Shot, User } from "./types";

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
  /** The signed-in player, or the guest user when browsing (`isGuest` from ./guest tells). */
  user: User;
  /** Whether a goal was new on this page when it opened (its home tile had a dot). */
  isNew?: (goal: string) => boolean;
}

/** A part of a map to colour in: an SVG path in the map's pixels, or the overview's units for a `world` map. */
export interface MapArea { path: string; color: string; /** Less of a match than the others. */ faint?: boolean;
  /** Drawn as a line this many screen pixels wide at any zoom, not filled; a piece of no length ("M4 5h0") is a dot. */ line?: number }

/** What the component under the open map gets. */
export interface MapInfoProps {
  data: GameData;
  gameId: string;
  map: GameMap;
  spoilers: boolean;
  /** The id a link to this map asked for (?focus=). */
  focus: string | null;
  /** Colours areas of the map, under its markers; an empty list clears them. */
  shade: (areas: MapArea[]) => void;
}

/** A game's own code, built in from RCOMP_EXT_DIR (docs/pwa.md, "Extensions"). */
export interface Extension {
  /** Components of `custom` pages, by the page's `component`. */
  pages?: Record<string, ComponentType<PageProps>>;
  /** Loads what a page (or its detail `sub`) needs, while the page before it is still up; null when all is here. */
  preload?: (p: Omit<PageProps, "online" | "isNew">) => Promise<unknown> | null;
  /** Title of a detail screen in the top bar; the page's own title otherwise. */
  subTitle?: (p: Omit<PageProps, "params" | "online" | "spoilers" | "user"> & { sub: string; spoilers: boolean }) => string | undefined;
  /** A hook, called on the game's home: ids of pages with something new that no goal tells; their tiles get a dot. */
  useNewViews?: (p: { data: GameData; gameId: string }) => string[];
  /** Shown in the settings by the way to pair, while no game is: another way to one's progress (opening a save file). */
  unpaired?: ComponentType<{ gameId: string }>;
  /** Shown under the open map (what can be met there, say). */
  mapInfo?: ComponentType<MapInfoProps>;
  /** Shown at the top of the Goals page (where the story is, say). */
  goalsTop?: ComponentType<{ data: GameData; gameId: string; spoilers: boolean }>;
  /** Shares one screenshot from the photo viewer (its tags first); closed by `onClose`. */
  /** `tags`: the ids the pack allows for showcase entries. */
  photoShare?: ComponentType<{ gameId: string; shot: Shot; tags: string[]; onClose: () => void }>;
}

export const extension: Extension = ext;
