import { describe, expect, it } from "vitest";
import type { ChallengeEntry } from "../src/types";
import { entryDone, entryProgress, standing } from "../src/views/challenges";

const entry: ChallengeEntry = {
  id: "s1",
  title: "One",
  rewards: [
    { title: "Ring", flag: 10, tier: 1, items: ["a"] },
    { title: "Cake", flag: 11, tier: 2, items: ["b", "c"] },
    { title: "Rock", flag: 12, tier: 4, items: ["d"] },
  ],
};
const holding = (ids: string[]) => (id: string) => ids.includes(id);

describe("challenges", () => {
  it("rates the held items against the best tier", () => {
    expect(standing(entry, holding(["a", "b"]))).toBe("best");
    expect(standing(entry, holding(["c"]))).toBe("some");
    expect(standing(entry, holding(["d"]))).toBe("some");
    expect(standing(entry, holding([]))).toBe("none");
    expect(standing(entry, () => undefined)).toBeUndefined();
  });

  it("leaves out the rewards already collected", () => {
    expect(standing(entry, holding(["b"]), (n) => n === 10)).toBe("best");
    expect(standing(entry, holding(["a"]), (n) => n === 10)).toBe("none");
    expect(standing(entry, holding(["a"]), (n) => n === 10 || n === 11)).toBe("none");
    expect(standing(entry, holding(["d"]), (n) => n !== 12)).toBe("best");
    expect(standing(entry, holding(["a"]), () => true)).toBeUndefined();
    expect(standing(entry, holding(["a"]), () => undefined)).toBe("best");
  });

  it("is done once every reward flag is set", () => {
    expect(entryDone(entry, (n) => n !== 12)).toBe(false);
    expect(entryDone(entry, () => true)).toBe(true);
    expect(entryDone(entry, (n) => (n === 12 ? undefined : true))).toBeUndefined();
  });

  it("splits entries into left, partial and done", () => {
    expect(entryProgress(entry, () => false)).toBe("left");
    expect(entryProgress(entry, () => undefined)).toBe("left");
    expect(entryProgress(entry, (n) => n === 11)).toBe("partial");
    expect(entryProgress(entry, () => true)).toBe("done");
  });
});
