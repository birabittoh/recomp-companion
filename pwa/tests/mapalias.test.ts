import { expect, test } from "vitest";
import { findMap, resolveAliases } from "../src/mapalias";
import { mapAt } from "../src/overview";
import type { GameData, GameMap } from "../src/types";

const maps = [{ id: "a", aliases: ["a2"], image: "", width: 1, height: 1 }, { id: "b", image: "", width: 1, height: 1 }] as GameMap[];

test("an alias finds its map and an own id wins", () => {
  expect(findMap(maps, "a2")?.id).toBe("a");
  expect(findMap(maps, "b")?.id).toBe("b");
  expect(findMap(maps, "c")).toBeUndefined();
  const data = { pack: { maps }, state: { location: { map_id: "a2", x: 3, y: 4 } } } as unknown as GameData;
  expect(resolveAliases(data).state.location).toEqual({ map_id: "a", x: 3, y: 4 });
});

test("overlapping overview maps go to the nearest centre", () => {
  const m = (id: string, x: number) => ({ id, x, y: 0, w: 10, h: 10, thumb: "", k: 1, ox: 0, oy: 0 });
  expect(mapAt([m("l", 0), m("r", 4)], 8, 5)?.id).toBe("r");
  expect(mapAt([m("l", 0), m("r", 4)], 5, 5)?.id).toBe("l");
  expect(mapAt([m("l", 0)], 50, 5)).toBeUndefined();
});
