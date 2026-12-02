import type { RosterCharacter } from "./types";

/** One member of the game's answer; `values` holds every other number it sent, which the page's gauges read. */
export interface Member {
  /** The game's character id. */
  id?: string;
  name: string;
  level?: number;
  /** Total experience. */
  exp?: number;
  values: Record<string, number>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Returns the member list when the answer looks like one (a list, or `{members: [...]}`), else null (render as JSON). */
export function rosterMembers(data: unknown): Member[] | null {
  const list = Array.isArray(data) ? data : isObj(data) ? data.members : null;
  if (!Array.isArray(list) || list.length === 0) return null;
  const out: Member[] = [];
  for (const m of list) {
    if (!isObj(m)) return null;
    const id = typeof m.id === "string" ? m.id : undefined;
    const name = typeof m.name === "string" ? m.name : id ? id[0].toUpperCase() + id.slice(1) : null;
    if (name === null) return null;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const values = Object.fromEntries(Object.entries(m).filter(([k, v]) => k !== "level" && k !== "exp" && num(v) !== undefined)) as Record<string, number>;
    out.push({ id, name, level: num(m.level), exp: num(m.exp), values });
  }
  return out;
}

export function asLocation(data: unknown): { map_id: string; x: number; y: number; label?: string } | null {
  if (!isObj(data)) return null;
  const label = typeof data.label === "string" ? data.label : undefined;
  const xy = typeof data.x === "number" && typeof data.y === "number";
  if (!label && !xy) return null;
  return { map_id: typeof data.map_id === "string" ? data.map_id : "", x: xy ? (data.x as number) : 0, y: xy ? (data.y as number) : 0, label };
}

// Remember whether a game answers a roster request so we do not wait 60 s on every visit.
const support = new Map<string, { yes: boolean; at: number }>();
const NO_TTL = 5 * 60_000;
export const rosterSupport = {
  get(key: string, now = Date.now()): boolean | undefined {
    const s = support.get(key);
    if (!s) return undefined;
    if (!s.yes && now - s.at > NO_TTL) return undefined;
    return s.yes;
  },
  set(key: string, yes: boolean, now = Date.now()) {
    support.set(key, { yes, at: now });
  },
  clear() {
    support.clear();
  },
};

/** One character of the release, with what the game last said about them. */
export interface RosterRow {
  character: RosterCharacter;
  /** False greys the row; true when nothing is known about the members. */
  isMember: boolean;
  member?: Member;
}

const norm = (s: string | undefined): string => (s ?? "").trim().toLowerCase();

/** A game answer's member for a roster character: by id first, then by name. */
export function memberFor(c: RosterCharacter, members: Member[], names: string[]): Member | undefined {
  return members.find((m) => norm(m.id) === c.id) ?? members.find((m) => !m.id && names.some((n) => norm(n) === norm(m.name)));
}

/**
 * Every character of the roster, in pack order. `members` is the live answer, else the cached one;
 * null means the members were never learned, so nobody is greyed.
 */
export function mergeRoster(characters: RosterCharacter[], members: Member[] | null, display: (name: string) => string = (n) => n): RosterRow[] {
  return characters.map((character) => {
    const member = members ? memberFor(character, members, [character.name, display(character.name)]) : undefined;
    return { character, isMember: !members || !!member, member };
  });
}

/** The last answer this browser saw, per game and request kind. */
export const rosterCacheKey = (gameId: string, request: string): string => `roster:${gameId}:${request}`;
