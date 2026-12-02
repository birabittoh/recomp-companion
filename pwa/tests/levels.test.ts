import { describe, expect, it } from "vitest";
import { MAX_EXP, MAX_LEVEL, cost, curve, levelFor, toNext, totalAt } from "../src/exp";

describe("exp curve", () => {
  it("costs follow c += inc; inc += step; step += 9 from 200, 10, 45", () => {
    expect([1, 2, 3, 4, 5].map(cost)).toEqual([200, 210, 265, 374, 546]);
  });
  it("totals are cumulative and start at 0", () => {
    expect(totalAt(1)).toBe(0);
    expect(totalAt(2)).toBe(200);
    expect(totalAt(3)).toBe(410);
    expect(totalAt(4)).toBe(675);
  });
  it("finds the level by thresholds", () => {
    expect(levelFor(0)).toBe(1);
    expect(levelFor(199)).toBe(1);
    expect(levelFor(200)).toBe(2);
    expect(levelFor(675)).toBe(4);
    expect(levelFor(MAX_EXP)).toBe(MAX_LEVEL);
  });
  it("reports EXP to next, none at the cap", () => {
    expect(toNext(150)).toBe(50);
    expect(toNext(MAX_EXP)).toBeNull();
    expect(cost(MAX_LEVEL)).toBe(0);
  });
  it("is increasing, capped, with 99 points", () => {
    const c = curve();
    expect(c).toHaveLength(99);
    expect(c.every((p, i) => i === 0 || p.exp >= c[i - 1].exp)).toBe(true);
    expect(c[98].exp).toBeLessThanOrEqual(MAX_EXP);
  });
});
