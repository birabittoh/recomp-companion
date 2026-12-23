import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api";
import { BASE } from "./base";
import type { MilestoneView } from "./catalogue";
import type { GameData } from "./types";

// Progress the player has not looked at yet (spec 4, milestone `pages`). Each goal has a level (its
// count, or "done"); a place where the progress shows (the goal list, a page a goal names) remembers
// the level it last showed. A goal whose level went up since is new there: a dot on the goal, on the
// home tile of that place, until the place is opened. A player's record lives on the server, shared
// by their browsers; a save opened in the browser keeps its own here. A page can also keep the
// level of each of its entries (an enemy defeated, a quest done): opening it tours the entries that
// went up since, one after the other.

type Levels = Record<string, number>;
export interface SeenStore {
  /** Levels when the record started, and of goals seen since in no place yet. */
  base: Levels;
  places: Record<string, Levels>;
  /** Per page, its entries' levels when it was last shown (0 left out); no key until first shown. */
  entries?: Record<string, Levels>;
}
/** A change: base levels only go down (or start), place levels are set, a page's entries replaced. */
export interface SeenPatch {
  base?: Levels;
  places?: Record<string, Levels>;
  entries?: Record<string, Levels>;
}

/** The goal list's place; a page's is its id. */
export const GOALS = "goals";
const DONE = Number.MAX_SAFE_INTEGER;
const LOCAL = `rcomp:seen${BASE}:`;

interface Owner {
  gameId: string;
  /** A player's id, or "local" for a save opened in the browser. */
  who: string;
}
let owner: Owner | null = null;
/** Null until loaded; then the record, empty (no `base` entries) until it starts. */
let store: SeenStore | null = null;
/** Sent and not yet answered: put back over a fresh copy from the server. */
let pending: SeenPatch[] = [];
let loadSeq = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

const empty = (): SeenStore => ({ base: {}, places: {} });
const started = (s: SeenStore | null): s is SeenStore => !!s && Object.keys(s.base).length > 0;

function apply(s: SeenStore, p: SeenPatch): void {
  for (const [id, v] of Object.entries(p.base ?? {})) if (s.base[id] === undefined || v < s.base[id]) s.base[id] = v;
  for (const [place, lv] of Object.entries(p.places ?? {})) Object.assign((s.places[place] ??= {}), lv);
  for (const [place, lv] of Object.entries(p.entries ?? {})) (s.entries ??= {})[place] = { ...lv };
}

function readLocal(o: Owner): SeenStore {
  try {
    const s = JSON.parse(localStorage.getItem(`${LOCAL}${o.gameId}:${o.who}`) ?? "null") as SeenStore | null;
    return s && typeof s.base === "object" && typeof s.places === "object" ? s : empty();
  } catch {
    return empty();
  }
}

/** (Re)reads the owner's record. */
async function load(): Promise<void> {
  const o = owner;
  if (!o) return;
  const seq = ++loadSeq;
  if (o.who === "local") {
    store = readLocal(o);
    return changed();
  }
  try {
    const r = await api.seen(o.gameId);
    if (seq !== loadSeq || owner !== o) return;
    const s = r.seen ? { base: r.seen.base ?? {}, places: r.seen.places ?? {}, entries: r.seen.entries ?? {} } : empty();
    for (const p of pending) apply(s, p);
    store = s;
    changed();
  } catch {
    /* offline: no dots until it loads */
  }
}

/** Drops the cached record after progress was erased; the next view loads it again. */
export function resetSeen(): void {
  loadSeq++;
  owner = null;
  store = null;
  pending = [];
  changed();
}

function send(p: SeenPatch): void {
  const o = owner;
  if (!o || !store) return;
  apply(store, p);
  if (o.who === "local") {
    try {
      localStorage.setItem(`${LOCAL}${o.gameId}:${o.who}`, JSON.stringify(store));
    } catch {
      /* full or blocked: dots just stay */
    }
    return;
  }
  pending.push(p);
  api.setSeen(o.gameId, p).then(
    () => void (pending = pending.filter((x) => x !== p)),
    () => void (pending = pending.filter((x) => x !== p)),
  );
}

/**
 * Whose record is shown: a game and a player ("local" for a save opened in the browser), or none.
 * Read again each time the page comes back into view, for what another browser saw meanwhile.
 * Returns a counter that changes when the record does, to draw again.
 */
export function useSeenOwner(gameId: string, who: string | null): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    return () => void listeners.delete(bump);
  }, []);
  useEffect(() => {
    if (!who) {
      owner = null;
      store = null;
      return;
    }
    if (owner?.gameId !== gameId || owner.who !== who) {
      owner = { gameId, who };
      store = null;
      pending = [];
      void load();
    }
    const again = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [gameId, who]);
  return version;
}

/**
 * How far a goal is: a per_day goal counts its days, one with a `start` counts from above it. A hidden
 * secret has its level too (isNew keeps quiet about it), so that showing spoilers makes nothing new.
 */
export function level(m: MilestoneView): number {
  if (m.per_day) return m.progress;
  return m.done ? DONE : m.progress > (m.start ?? 0) ? m.progress : 0;
}

/** The level a place shows: the goal list the kept progress, a page what the newest blob holds. */
export const levelAt = (place: string, m: MilestoneView): number => level(place !== GOALS && m.now ? { ...m, ...m.now } : m);

/** The places a goal's progress shows in: the goal list, the page it links to and the pages it names. */
export function placesOf(m: MilestoneView): string[] {
  const out = [GOALS];
  if (m.link?.page) out.push(m.link.page);
  for (const p of m.pages ?? []) if (!out.includes(p)) out.push(p);
  return out;
}

const isNew = (s: SeenStore | null, place: string, m: MilestoneView): boolean => {
  if (!started(s) || m.hidden) return false;
  const seen = s.places[place]?.[m.id] ?? s.base[m.id];
  return seen !== undefined && levelAt(place, m) > seen;
};

/**
 * Brings the record in line with the goals: started at the first state that has any goal (so a
 * fresh record shows nothing as new), a goal new to the pack starts where it is, and a level that
 * went down (another save) lowers what was seen, so the next step up shows again.
 */
export function syncSeen(views: MilestoneView[], hasState: boolean): void {
  if (!store || (!started(store) && !hasState)) return;
  const p: { base: Levels; places: Record<string, Levels> } = { base: {}, places: {} };
  let any = false;
  for (const m of views) {
    const v = level(m);
    const b = store.base[m.id];
    if (b === undefined || b > v) {
      p.base[m.id] = v;
      any = true;
    }
    for (const [place, lv] of Object.entries(store.places)) {
      const shown = levelAt(place, m);
      if (lv[m.id] !== undefined && lv[m.id] > shown) {
        (p.places[place] ??= {})[m.id] = shown;
        any = true;
      }
    }
  }
  if (any) send(p);
}

/** Whether the player's record has loaded (and started). */
export const seenReady = (): boolean => started(store);

/** Whether any of these goals has progress the place has not shown yet. */
export function hasNew(place: string, views: MilestoneView[]): boolean {
  return views.some((m) => placesOf(m).includes(place) && isNew(store, place, m));
}

function markSeen(place: string, views: MilestoneView[]): void {
  if (!started(store)) return;
  const lv: Levels = {};
  let any = false;
  for (const m of views) {
    if (!placesOf(m).includes(place)) continue;
    const v = levelAt(place, m);
    if (store.places[place]?.[m.id] !== v) {
      lv[m.id] = v;
      any = true;
    }
  }
  if (any) send({ places: { [place]: lv } });
}

const copy = (s: SeenStore | null): SeenStore | null => (s ? JSON.parse(JSON.stringify(s)) : null);

/**
 * A place on screen: what it shows counts as seen while the page is visible. Returns whether a goal
 * was new when the place opened (or went up while it is open), so its dot stays for this visit.
 */
export function useSeen(place: string | null, views: MilestoneView[]): { fresh: (m: MilestoneView) => boolean; ready: boolean } {
  const snap = useRef<{ place: string | null; store: SeenStore | null }>({ place: null, store: null });
  // Taken when the place opens, or once the record has loaded.
  if (snap.current.place !== place || (!started(snap.current.store) && started(store))) snap.current = { place, store: place ? copy(store) : null };
  const sig = views.map((m) => `${m.id}=${level(m)}/${place ? levelAt(place, m) : ""}`).join();
  const ready = started(store);
  useEffect(() => {
    if (!place || !ready) return;
    const mark = () => document.visibilityState === "visible" && markSeen(place, views);
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [place, sig, ready, owner]);
  return { fresh: (m) => !!place && isNew(snap.current.store, place, m), ready: started(snap.current.store) };
}

/**
 * A page's entries on screen, with their levels (0 for none yet; null while they are not known): returns those that went up since
 * the page was last shown (null until the record has loaded), and keeps the new levels as shown.
 * The first time a page is shown nothing is new but `first`, the entries whose own goal is new there.
 */
export function useEntriesSeen(place: string, levels: Levels | null, first: string[] = []): Set<string> | null {
  const snap = useRef<{ place: string; fresh: Set<string> } | null>(null);
  if (snap.current?.place !== place) snap.current = null;
  if (!snap.current && started(store) && levels) {
    const was = store.entries?.[place];
    snap.current = { place, fresh: new Set(Object.keys(levels).filter((id) => (was ? levels[id] > (was[id] ?? 0) : levels[id] > 0 && first.includes(id)))) };
  }
  useKeepEntries(place, snap.current ? levels : null);
  return snap.current?.fresh ?? null;
}

/** The entries' levels a page was last shown with; null when it never was, undefined until the record has loaded. */
export const seenEntries = (place: string): Levels | null | undefined => (started(store) ? (store.entries?.[place] ?? null) : undefined);

/** Keeps these as the levels a page's entries were last shown with, while it is visible; null keeps nothing. */
export function useKeepEntries(place: string, levels: Levels | null): void {
  const kept: Levels = {};
  for (const [id, v] of Object.entries(levels ?? {})) if (v > 0) kept[id] = v;
  const sig = JSON.stringify(kept);
  useEffect(() => {
    if (!store || !levels) return;
    const save = () => {
      if (document.visibilityState !== "visible" || !store) return;
      if (JSON.stringify(store.entries?.[place] ?? null) !== sig) send({ entries: { [place]: kept } });
    };
    save();
    document.addEventListener("visibilitychange", save);
    return () => document.removeEventListener("visibilitychange", save);
  }, [place, sig, !levels, owner]);
}

/** How long a toured entry glows. */
export const GLOW_MS = 1600;

/**
 * Brings each of these elements (tagged data-focus=<id>) into view in turn and makes it glow, once
 * `ids` is known (not null). Returns the one glowing and those already shown, whose dots go. `show`
 * is asked to draw an entry before its turn (a list switches its filter); false ends the tour.
 */
export function useTour(ids: string[] | null, show?: (id: string) => boolean): { glow: string | null; passed: Set<string> } {
  const [glow, setGlow] = useState<string | null>(null);
  const [passed, setPassed] = useState<Set<string>>(() => new Set());
  const ran = useRef(false);
  const asked = useRef(show);
  asked.current = show;
  useEffect(() => {
    if (!ids || ran.current) return;
    ran.current = true;
    if (!ids.length) return;
    let live = true;
    const timers: number[] = [];
    const wait = (ms: number) => new Promise<void>((f) => timers.push(window.setTimeout(f, ms)));
    const find = (id: string) => Array.from(document.querySelectorAll("[data-focus]")).find((e) => e.getAttribute("data-focus") === id);
    void (async () => {
      for (const id of ids) {
        if (!live || asked.current?.(id) === false) return;
        // The list may still be drawing what it was asked to show.
        await wait(id === ids[0] ? 150 : 50);
        if (!live) return;
        let el = find(id);
        for (let i = 0; !el && i < 10 && live; i++) {
          await wait(100);
          el = find(id);
        }
        if (!live) return;
        if (el) {
          el.scrollIntoView?.({ block: "center", behavior: "smooth" });
          await wait(450);
          if (!live) return;
          setGlow(id);
          await wait(GLOW_MS);
        }
        if (!live) return;
        setGlow(null);
        setPassed((p) => new Set(p).add(id));
      }
    })();
    return () => {
      live = false;
      timers.forEach(clearTimeout);
    };
  }, [ids === null]);
  return { glow, passed };
}

/**
 * Whose record a game's data has: the player's own (a paired game), a save opened in the browser
 * (a guest, or a signed-in player with no game paired), or none.
 */
export const seenWho = (data: GameData | null, userId: string): string | null =>
  !data ? null : data.guest ? (data.local ? "local" : null) : userId;
