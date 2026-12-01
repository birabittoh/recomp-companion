import { beforeEach, describe, expect, it } from "vitest";
import { altMembers, altView, collapseAlts, drawOneAlt, locOnSibling, preferredAlt, rememberAlt, resetAlts } from "../src/alts";
import type { GameMap, Overview, OverviewMap } from "../src/types";

const gm = (id: string, extra: Partial<GameMap> = {}): GameMap => ({ id, image: `${id}.png`, width: 1000, height: 500, ...extra });
const day = gm("d", { alt: { group: "g", label: "Day", order: 1 } });
const night = gm("n", { alt: { group: "g", label: "Night", order: 2 } });
const other = gm("o");
const ovm = (id: string): OverviewMap => ({ id, x: 0, y: 0, w: 100, h: 50, thumb: `${id}.webp`, k: 0.1, ox: 0, oy: 0 });

beforeEach(resetAlts);

describe("alternates", () => {
  it("orders members by order, then id", () => {
    const a = gm("b", { alt: { group: "g", label: "B" } });
    const b = gm("a", { alt: { group: "g", label: "A" } });
    expect(altMembers([a, b, other], a).map((m) => m.id)).toEqual(["a", "b"]);
    expect(altMembers([night, day], day).map((m) => m.id)).toEqual(["d", "n"]);
    expect(altMembers([day, other], other)).toEqual([other]);
  });

  it("collapses a group to one row at the first member's place", () => {
    expect(collapseAlts([other, night, day]).map((m) => m.id)).toEqual(["o", "d"]);
  });

  it("prefers the given ids, then the chosen member, then the lowest order", () => {
    expect(preferredAlt([night, day]).id).toBe("d");
    rememberAlt(night);
    expect(preferredAlt([night, day]).id).toBe("n");
    expect(preferredAlt([night, day], ["d"]).id).toBe("d");
    expect(preferredAlt([night, day], ["zzz", null]).id).toBe("n");
  });

  it("converts a location through world coordinates, else by relative position", () => {
    const a = gm("a", { transform: { sx: 2, ox: 10, sz: -2, oz: 20 } });
    const b = gm("b", { transform: { sx: 4, ox: 0, sz: 4, oz: 0 }, width: 2000, height: 1000 });
    expect(locOnSibling(a, b, 5, 6)).toEqual({ x: 20, y: 24 });
    const plain = gm("p", { width: 2000, height: 1000 });
    // a's pixel (20, 8) is at (0.02, 0.016) of 1000x500
    expect(locOnSibling(a, plain, 5, -6)).toEqual({ x: 40, y: 64 });
    expect(locOnSibling(plain, a, 500, 250)).toEqual({ x: 250, y: 125 });
  });

  it("keeps the world point and scale across a switch", () => {
    const a = gm("a", { transform: { sx: 2, ox: 800, sz: -2, oz: 600 }, width: 1600, height: 1200 });
    const b = gm("b", { transform: { sx: 1, ox: 900, sz: -1, oz: 500 }, width: 1600, height: 1200 });
    const box = { w: 800, h: 600 };
    const v = altView({ x: 0, y: 0, scale: 0.5 }, box, a, b);
    expect(v.scale).toBeCloseTo(1);
    expect((box.w / 2 - v.x) / v.scale).toBeCloseTo(900 - 0);
    expect((box.h / 2 - v.y) / v.scale).toBeCloseTo(500);
  });

  it("keeps the relative point and zoom without transforms", () => {
    const a = gm("a", { width: 1000, height: 500 });
    const b = gm("b", { width: 2000, height: 1000 });
    const v = altView({ x: -100, y: -50, scale: 2 }, { w: 400, h: 200 }, a, b);
    expect(v.scale).toBe(1);
    expect((200 - v.x) / v.scale).toBe(300);
    expect((100 - v.y) / v.scale).toBe(150);
  });
});

describe("overview with alternates", () => {
  const ov: Overview = {
    width: 100,
    height: 100,
    maps: [ovm("d"), ovm("n"), ovm("o")],
    links: [{ a: "d", b: "o", kind: "edge", x1: 0, y1: 0, x2: 1, y2: 1 }, { a: "n", b: "o", kind: "edge", x1: 0, y1: 0, x2: 1, y2: 1 }],
    markers: [{ x: 1, y: 1, kind: "chest", map: "d" }, { x: 2, y: 2, kind: "chest", map: "n" }, { x: 3, y: 3, kind: "chest" }],
  };
  const maps = [day, night, other];

  it("draws the lowest order, then the chosen, then the player's member", () => {
    let r = drawOneAlt(ov, maps, null);
    expect(r.ov.maps.map((m) => m.id)).toEqual(["d", "o"]);
    expect(r.ov.links.map((l) => l.a)).toEqual(["d"]);
    expect(r.ov.markers?.map((k) => k.map)).toEqual(["d", undefined]);
    expect(r.drawn("n")).toBe("d");
    expect(r.drawn("o")).toBe("o");
    rememberAlt(night);
    r = drawOneAlt(ov, maps, null);
    expect(r.ov.maps.map((m) => m.id)).toEqual(["n", "o"]);
    expect(r.ov.links.map((l) => l.a)).toEqual(["n"]);
    r = drawOneAlt(ov, maps, "d");
    expect(r.ov.maps.map((m) => m.id)).toEqual(["d", "o"]);
    expect(r.drawn("n")).toBe("d");
  });

  it("returns the same overview when nothing is hidden", () => {
    expect(drawOneAlt(ov, [other], null).ov).toBe(ov);
  });
});
