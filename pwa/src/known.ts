import { useEffect } from "preact/hooks";
import { cacheGet, cacheSet } from "./cache";
import { type Member, memberFor, partyCacheKey, partyMembers } from "./party";
import { pt } from "./packstrings";
import type { GameData, PartyCharacter } from "./types";

/** in: in the party now (or the party is not known). out: met but not in the party. hidden: not met, spoilers off. */
export type CastState = "in" | "out" | "hidden";

export const knownCacheKey = (gameId: string): string => `known:${gameId}`;

/** Character ids met so far: the stored list, every party answer member and every done `joined` milestone. */
export function learnKnown(prev: string[], characters: PartyCharacter[], state: GameData["state"], members: Member[] | null): string[] {
  const out = new Set(prev);
  for (const c of characters) {
    if (c.joined && state.milestones?.[c.joined]?.done) out.add(c.id);
    if (members && memberFor(c, members, [c.name, pt(c.name)])) out.add(c.id);
  }
  return [...out];
}

export interface Cast {
  state: (id: string) => CastState;
  /** The same by English name, as equipment `owners` spell it; names outside the roster are "in". */
  byName: (name: string) => CastState;
  anyHidden: boolean;
}

/**
 * Who of the roster the player has met, remembered per game in this browser. `members` is the party
 * answer to grey by; undefined reads the last one this browser saw.
 */
export function useCast(data: GameData, gameId: string, spoilers: boolean, members?: Member[] | null): Cast {
  const characters = data.pack?.party?.characters ?? [];
  const party = members === undefined ? partyMembers(cacheGet<unknown>(partyCacheKey(gameId))?.data) : members;
  const stored = cacheGet<string[]>(knownCacheKey(gameId))?.data ?? [];
  const known = learnKnown(stored, characters, data.state, party);
  const grew = known.length > stored.length;
  useEffect(() => {
    if (grew) cacheSet(knownCacheKey(gameId), known);
  }, [gameId, known.join()]);
  const met = new Set(known);
  const state = (id: string): CastState => {
    if (!spoilers && !met.has(id)) return "hidden";
    const c = characters.find((x) => x.id === id);
    if (!party || !c) return "in";
    return memberFor(c, party, [c.name, pt(c.name)]) ? "in" : "out";
  };
  const byName = (name: string): CastState => {
    const c = characters.find((x) => x.name === name);
    return c ? state(c.id) : "in";
  };
  return { state, byName, anyHidden: characters.some((c) => state(c.id) === "hidden") };
}
