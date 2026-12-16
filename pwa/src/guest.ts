import { BASE } from "./base";
import { brand } from "./brand";
import { anyLocalBlobs } from "./local";
import type { User } from "./types";

// Browsing without an account: preferences live in this browser only.
const KEY = `rcomp:guest${BASE}`;

interface Prefs {
  on?: boolean;
  spoilers?: boolean;
  variants?: Record<string, string>;
}

function read(): Prefs {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Prefs;
  } catch {
    return {};
  }
}

function write(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode: the choice lasts this page only */
  }
}

let mem: Prefs = read();
const save = (patch: Prefs) => write((mem = { ...mem, ...patch }));

export const GUEST_ID = "guest";
export const isGuest = (u: User | null | undefined): boolean => u?.id === GUEST_ID;

export const guestOn = (): boolean => mem.on ?? !!brand.browse;
export const setGuestOn = (on: boolean): void => save({ on });

export const guestUser = (): User => ({ id: GUEST_ID, name: "", settings: { spoilers: mem.spoilers ?? (!!brand.browse && !anyLocalBlobs()) } });
export const setGuestSpoilers = (spoilers: boolean): void => save({ spoilers });

/** The release a guest picked for a game; undefined lets the server use the pack's default. */
export const guestVariant = (gameId: string): string | undefined => mem.variants?.[gameId];
export const setGuestVariant = (gameId: string, v: string): void => save({ variants: { ...mem.variants, [gameId]: v } });

/** Built-in views that only show a player's own progress or live data. */
export const GUEST_HIDDEN_VIEWS = ["overview", "timeline", "stats", "trophies", "photos", "community"];
