import type { PartyCharacter } from "./types";

export interface Member {
  /** The game's character id, used for the portrait path. */
  id?: string;
  name: string;
  level?: number;
  hp?: number;
  hp_max?: number;
  /** Total EXP. */
  exp?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Returns the member list when the answer looks like one, else null (render as JSON). */
export function partyMembers(data: unknown): Member[] | null {
  const list = Array.isArray(data) ? data : isObj(data) ? (data.party ?? data.members) : null;
  if (!Array.isArray(list) || list.length === 0) return null;
  const out: Member[] = [];
  for (const m of list) {
    if (!isObj(m)) return null;
    const id = typeof m.id === "string" ? m.id : undefined;
    const name = typeof m.name === "string" ? m.name : id ? id[0].toUpperCase() + id.slice(1) : null;
    if (name === null) return null;
    const num = (v: unknown) => (typeof v === "number" ? v : undefined);
    out.push({ id, name, level: num(m.level), hp: num(m.hp), hp_max: num(m.hp_max), exp: num(m.exp) });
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

// Remember whether a game answers "party" so we do not wait 60 s on every visit.
const support = new Map<string, { yes: boolean; at: number }>();
const NO_TTL = 5 * 60_000;
export const partySupport = {
  get(gameId: string, now = Date.now()): boolean | undefined {
    const s = support.get(gameId);
    if (!s) return undefined;
    if (!s.yes && now - s.at > NO_TTL) return undefined;
    return s.yes;
  },
  set(gameId: string, yes: boolean, now = Date.now()) {
    support.set(gameId, { yes, at: now });
  },
  clear() {
    support.clear();
  },
};

/** One character of the release, with what the game last said about them. */
export interface RosterRow {
  character: PartyCharacter;
  /** False greys the row; true when nothing is known about the party. */
  inParty: boolean;
  member?: Member;
}

const norm = (s: string | undefined): string => (s ?? "").trim().toLowerCase();

/** A game answer's member for a roster character: by id first, then by name. */
export function memberFor(c: PartyCharacter, members: Member[], names: string[]): Member | undefined {
  return members.find((m) => norm(m.id) === c.id) ?? members.find((m) => !m.id && names.some((n) => norm(n) === norm(m.name)));
}

/**
 * Every character of the roster, in pack order. `members` is the live answer, else the cached one;
 * null means the party was never learned, so nobody is greyed.
 */
export function mergeRoster(characters: PartyCharacter[], members: Member[] | null, display: (name: string) => string = (n) => n): RosterRow[] {
  return characters.map((character) => {
    const member = members ? memberFor(character, members, [character.name, display(character.name)]) : undefined;
    return { character, inParty: !members || !!member, member };
  });
}

export const partyCacheKey = (gameId: string): string => `party:${gameId}`;
