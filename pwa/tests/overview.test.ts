import { describe, expect, it } from "vitest";
import { declutter, enterView, handoverScale, mapView, overviewMax, fillRatio, groupLabels, mapAt, labelAlpha, overviewSources, parseOverview, pickOverview, toOverview, visibleOverview } from "../src/overview";
import type { GameMap, OverviewMap } from "../src/types";
import { clampView, fitView } from "../src/viewport";

const m = (id: string, x: number, y: number, over: Partial<OverviewMap> = {}): OverviewMap => ({
  id, x, y, w: 100, h: 50, thumb: `${id}.webp`, k: 0.1, ox: x, oy: y, ...over,
});

describe("overview file", () => {
  it("keeps well formed entries and rejects an empty file", () => {
    const o = parseOverview({ width: 10, height: 10, maps: [m("a", 0, 0), { id: "bad" }], links: [{ a: "a", b: "b", x1: 0, y1: 0, x2: 1, y2: 1 }, { a: "a" }] });
    expect(o?.maps.map((e) => e.id)).toEqual(["a"]);
    expect(o?.links).toHaveLength(1);
    expect(parseOverview({ width: 10, height: 10, maps: [] })).toBeNull();
    expect(parseOverview(null)).toBeNull();
  });
  it("drops maps and links the pack variant does not have", () => {
    const o = parseOverview({ width: 10, height: 10, maps: [m("a", 0, 0), m("b", 0, 0)], links: [{ a: "a", b: "b", x1: 0, y1: 0, x2: 1, y2: 1 }] })!;
    const v = visibleOverview(o, [{ id: "a" } as GameMap])!;
    expect(v.maps.map((e) => e.id)).toEqual(["a"]);
    expect(v.links).toEqual([]);
    expect(visibleOverview(o, [])).toBeNull();
  });
});

describe("overview geometry", () => {
  it("places map pixels with k, ox, oy", () => {
    expect(toOverview(m("a", 0, 0, { k: 0.5, ox: 10, oy: 20 }), 100, 40)).toEqual({ x: 60, y: 40 });
  });
  it("opens the overview holding the current map", () => {
    const pm = (id: string) => ({ id, image: `${id}.webp`, width: 10, height: 10 });
    const world = { width: 10, height: 10, maps: [m("a", 0, 0)], links: [] };
    const dungeon = { title: "Dungeon", width: 10, height: 10, maps: [m("d", 0, 0)], links: [] };
    expect(pickOverview([world, null, dungeon], [pm("a"), pm("d")], "d")).toEqual({ all: [world, dungeon], at: 1 });
    expect(pickOverview([world, dungeon], [pm("a"), pm("d")], "x")?.at).toBe(0);
    expect(pickOverview([dungeon], [pm("a")], "a")).toBeNull();
    expect(overviewSources("o.json")).toEqual(["o.json"]);
    expect(overviewSources(null)).toEqual([]);
  });
  it("keeps the padding free at fit and when panned to an edge", () => {
    const fit = clampView({ x: 0, y: 0, scale: 0.01 }, { w: 1000, h: 1000 }, { w: 400, h: 400 }, 3, 20);
    expect(fit.scale).toBeCloseTo(0.36);
    expect(fit.x).toBeCloseTo(20);
    expect(fitView({ w: 1000, h: 500 }, { w: 400, h: 400 }, 20)).toEqual({ scale: 0.36, x: 20, y: 110 });
    const edge = clampView({ x: 500, y: -5000, scale: 1 }, { w: 1000, h: 1000 }, { w: 400, h: 400 }, 3, 20);
    expect([edge.x, edge.y]).toEqual([20, -620]);
  });
  it("keeps labels that do not collide, in priority order", () => {
    expect(declutter([[0, 0, 50, 20], [40, 5, 90, 25], null, [100, 0, 150, 20]])).toEqual([true, false, false, true]);
  });
  it("finds the map under a point and how much of the box it fills", () => {
    const a = m("a", 0, 0);
    expect(mapAt([a], 50, 25)?.id).toBe("a");
    expect(mapAt([a], 150, 25)).toBeUndefined();
    expect(fillRatio(a, 4, { w: 400, h: 800 })).toBe(1);
  });
  it("centres each group on its largest map", () => {
    const l = groupLabels([m("a", 0, 0), m("b", 100, 0, { w: 200 }), m("c", 500, 500, { w: 900 })], (id) => (id === "c" ? undefined : "North"));
    expect(l).toEqual([{ group: "North", x: 200, y: 25, n: 2 }]);
  });
  it("fades labels out as the view zooms in", () => {
    expect(labelAlpha(1, 1)).toBe(1);
    expect(labelAlpha(3, 1)).toBe(0);
    expect(labelAlpha(2.25, 1)).toBeCloseTo(0.5);
  });
  it("enters and leaves with the very same picture", () => {
    // Map shown at scale 0.4 at (-30, 100); overview unit = 10 map px (k 0.1), map origin at (500, 500).
    const o = m("a", 520, 510, { k: 0.1, ox: 500, oy: 500 });
    const from = { x: -30, y: 100, scale: 0.4 };
    const v = enterView(o, from, { w: 4000, h: 4000 }, { w: 400, h: 400 }, 100);
    expect(v.scale).toBeCloseTo(4);
    const back = mapView(o, v);
    expect(back.scale).toBeCloseTo(from.scale);
    expect(back.x).toBeCloseTo(from.x);
    expect(back.y).toBeCloseTo(from.y);
  });
  it("keeps the overview within its own limits on entry", () => {
    const o = m("a", 0, 0, { k: 0.5, ox: 0, oy: 0 });
    expect(enterView(o, { x: 0, y: 0, scale: 4 }, { w: 4000, h: 4000 }, { w: 400, h: 400 }, 3).scale).toBeCloseTo(3);
  });
  it("hands over where the map reaches its own fit, with room above for every map", () => {
    // A 2000x1000 px map at k 0.05 fits a 400x400 box at 0.2 px per px: overview scale 4.
    const a = m("a", 0, 0, { k: 0.05 });
    expect(handoverScale(a, { w: 2000, h: 1000 }, { w: 400, h: 400 })).toBeCloseTo(4);
    const max = overviewMax([a], { w: 4000, h: 4000 }, { w: 400, h: 400 }, () => ({ w: 2000, h: 1000 }));
    expect(max).toBeCloseTo(5);
  });
});
