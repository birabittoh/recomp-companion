import type { GameData, GameMap } from "./types";

/** The map with this id, or the one that lists it in `aliases`. */
export const findMap = (maps: GameMap[] | undefined, id: string | null | undefined): GameMap | undefined =>
  id ? (maps?.find((m) => m.id === id) ?? maps?.find((m) => m.aliases?.includes(id))) : undefined;

/** The reply with the player's location on the map's own id, so views compare ids only. */
export function resolveAliases(data: GameData): GameData {
  const loc = data.state.location;
  const map = loc && findMap(data.pack?.maps, loc.map_id);
  return !loc || !map || map.id === loc.map_id ? data : { ...data, state: { ...data.state, location: { ...loc, map_id: map.id } } };
}
