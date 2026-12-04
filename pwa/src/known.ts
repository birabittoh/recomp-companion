import { useEffect } from "preact/hooks";
import { cacheGet, cacheSet } from "./cache";
import { type Member, memberFor, rosterCacheKey, rosterMembers } from "./roster";
import { pt } from "./packstrings";
import { rosterOf } from "./pages";
import type { GameData, RosterCharacter } from "./types";

/** in: a member now (or members are not known). out: met but not a member. hidden: not met, spoilers off. */
export type CastState = "in" | "out" | "hidden";

export const knownCacheKey = (gameId: string): string => `known:${gameId}`;

/** Character ids met so far: the stored list, every answered member and every done `joined` milestone. */
export function learnKnown(prev: string[], characters: RosterCharacter[], state: GameData["state"], members: Member[] | null): string[] {
  const out = new Set(prev);
  for (const c of characters) {
    if (c.joined && state.milestones?.[c.joined]?.done) out.add(c.id);
    if (members && memberFor(c, members, [c.name, pt(c.name)])) out.add(c.id);
  }
  return [...out];
}

export interface Cast {
  state: (id: string) => CastState;
  /** The same by English name, as item `owners` spell it; names outside the roster are "in". */
  byName: (name: string) => CastState;
  anyHidden: boolean;
}

/**
 * Who of the roster the player has met, remembered per game in this browser. `members` is the
 * answer to grey by; undefined reads the last one this browser saw.
 */
export function useCast(data: GameData, gameId: string, spoilers: boolean, members?: Member[] | null): Cast {
  const roster = rosterOf(data);
  const characters = roster?.characters ?? [];
  const answer = members === undefined ? rosterMembers(cacheGet<unknown>(rosterCacheKey(gameId, roster?.request ?? ""))?.data) : members;
  const stored = cacheGet<string[]>(knownCacheKey(gameId))?.data ?? [];
  const known = learnKnown(stored, characters, data.state, answer);
  const grew = !data.guest && known.length > stored.length;
  useEffect(() => {
    if (grew) cacheSet(knownCacheKey(gameId), known);
  }, [gameId, known.join()]);
  // A guest has no progress to go by, so the whole roster counts as met.
  const met = new Set(data.guest ? characters.map((c) => c.id) : known);
  const state = (id: string): CastState => {
    if (!spoilers && !met.has(id)) return "hidden";
    const c = characters.find((x) => x.id === id);
    if (!answer || !c) return "in";
    return memberFor(c, answer, [c.name, pt(c.name)]) ? "in" : "out";
  };
  const byName = (name: string): CastState => {
    const c = characters.find((x) => x.name === name);
    return c ? state(c.id) : "in";
  };
  return { state, byName, anyHidden: characters.some((c) => state(c.id) === "hidden") };
}
