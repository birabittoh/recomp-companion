import { describe, expect, it } from "vitest";
import {
  achievementTotals, achievementViews, counter, groupMilestones, groupStats, milestoneProgress,
  milestoneTitle, milestoneViews, progressOf,
} from "../src/catalogue";
import type { Catalogue, GameState } from "../src/types";

const cat: Catalogue = {
  categories: [
    { id: "side", title: "Side", order: 2 },
    { id: "story", title: "Story", order: 1 },
    { id: "empty", title: "Empty", order: 3 },
  ],
  milestones: [
    { id: "b", title: "Bravo", category: "story", order: 2 },
    { id: "a", title: "Alpha", category: "story", order: 1 },
    { id: "pieces", title: "Pieces", category: "side", total: 48 },
    { id: "sec", category: "side", secret: true, order: 5 },
    { id: "stray", title: "Stray", category: "nope" },
  ],
  stats: [
    { id: "t", title: "Time", unit: "seconds", category: "story" },
    { id: "g", title: "Gold", unit: "currency" },
  ],
  achievements: [
    { id: "1", title: "One", gamerscore: 10 },
    { id: "2", title: "Two", gamerscore: 20 },
    { id: "3", gamerscore: 30, secret: true },
  ],
};
const state: GameState = {
  milestones: { a: { done: true, at: 5 }, pieces: { done: false, progress: 12 } },
  achievements: { "2": { unlocked: true, at: 100 } },
};

describe("catalogue", () => {
  const views = milestoneViews(cat, state);
  it("groups by category order, drops empty, puts strays last", () => {
    const g = groupMilestones(views, cat);
    expect(g.map((x) => x.id)).toEqual(["story", "side", "_other"]);
    expect(g[0].items.map((i) => i.id)).toEqual(["a", "b"]);
  });
  it("groups stats with a General fallback", () => {
    expect(groupStats(cat).map((g) => g.title)).toEqual(["Story", "General"]);
  });
  it("shows counters and hides secrets until done", () => {
    const pieces = views.find((v) => v.id === "pieces")!;
    expect(counter(pieces)).toBe("12/48");
    expect(counter(views.find((v) => v.id === "a")!)).toBeNull();
    const sec = views.find((v) => v.id === "sec")!;
    expect(milestoneTitle(sec)).toBe("Secret milestone");
    // once done (or with spoilers) the server sends the title
    const full: Catalogue = { ...cat, milestones: cat.milestones.map((m) => (m.id === "sec" ? { ...m, title: "Real name" } : m)) };
    const revealed = milestoneViews(full, { milestones: { sec: { done: true } } }).find((v) => v.id === "sec")!;
    expect(milestoneTitle(revealed)).toBe("Real name");
    const spoiled = milestoneViews(full, {}).find((v) => v.id === "sec")!;
    expect(spoiled.hidden).toBe(false);
    expect(spoiled.secret).toBe(true);
  });
  it("computes progress", () => {
    expect(milestoneProgress(views)).toEqual({ done: 1, total: 5, percent: 20 });
    expect(progressOf(0, 0).percent).toBe(0);
    expect(progressOf(199, 200).percent).toBe(99);
    expect(progressOf(3, 3).percent).toBe(100);
  });
  it("totals gamerscore and sorts unlocked first", () => {
    const av = achievementViews(cat, state);
    expect(av[0].id).toBe("2");
    expect(av.find((a) => a.id === "3")!.hidden).toBe(true);
    expect(achievementTotals(av)).toEqual({ unlocked: 1, total: 3, score: 20, scoreTotal: 60 });
  });
});
