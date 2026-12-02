import { describe, expect, it } from "vitest";
import { curveOf } from "../src/levels";

// Level l starts at levels[l - 1].
const c = curveOf([0, 200, 410, 675, 1049])!;

describe("level curve", () => {
  it("needs a table of at least two levels", () => {
    expect(curveOf(undefined)).toBeNull();
    expect(curveOf([0])).toBeNull();
    expect(c.max).toBe(5);
  });
  it("totals come from the table", () => {
    expect([1, 2, 3, 4, 5].map(c.totalAt)).toEqual([0, 200, 410, 675, 1049]);
    expect(c.totalAt(0)).toBe(0);
    expect(c.totalAt(9)).toBe(1049);
  });
  it("costs are the steps between levels, none at the cap", () => {
    expect([1, 2, 3, 4, 5].map(c.cost)).toEqual([200, 210, 265, 374, 0]);
  });
  it("finds the level by thresholds", () => {
    expect(c.levelFor(0)).toBe(1);
    expect(c.levelFor(199)).toBe(1);
    expect(c.levelFor(200)).toBe(2);
    expect(c.levelFor(675)).toBe(4);
    expect(c.levelFor(1e9)).toBe(5);
  });
  it("reports experience to the next level, none at the cap", () => {
    expect(c.toNext(150)).toBe(50);
    expect(c.toNext(1049)).toBeNull();
  });
  it("has one point per level", () => {
    expect(c.points()).toHaveLength(5);
    expect(c.points()[3]).toEqual({ level: 4, exp: 675 });
  });
});
