import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bandText, communityLine, isRare, loadAggregate, pctText, statBar } from "../src/community";
import { AchievementsTab } from "../src/views/achievements";
import { MilestoneItem } from "../src/views/milestones";
import { StatsTab } from "../src/views/stats";
import type { Aggregate, GameData } from "../src/types";
import { resolveTiles } from "../src/home";

const dist = { p25: 100, median: 200, p75: 400, mean: 250, sum: 25000, n: 100 };
const agg: Aggregate = {
  available: true, players: 100,
  milestones: { m1: 37 }, achievements: { a1: 4.2, a2: 55 },
  stats: { t: { ...dist, sum: 7200 * 100 }, c: dist },
};
const data: GameData = {
  pack: null,
  catalogue: {
    categories: [],
    milestones: [{ id: "m1", title: "One" }],
    stats: [{ id: "t", title: "Time", unit: "seconds" }, { id: "c", title: "Kills", unit: "count" }],
    achievements: [{ id: "a1", title: "Rare one", gamerscore: 10 }, { id: "a2", title: "Common", gamerscore: 5 }],
  },
  state: { stats: { t: 7200, c: 500 } },
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("community helpers", () => {
  it("formats percentages and rarity", () => {
    expect(pctText(37)).toBe("37%");
    expect(pctText(4.2)).toBe("4.2%");
    expect(pctText(37.4)).toBe("37%");
    expect(communityLine(37)).toBe("37% of players");
    expect(isRare(9.9)).toBe(true);
    expect(isRare(10)).toBe(false);
    expect(isRare(undefined)).toBe(false);
  });
  it("places the player against the band", () => {
    expect(statBar(50, dist)!.verdict).toBe("below");
    expect(statBar(300, dist)!.verdict).toBe("typical");
    const hi = statBar(1000, dist)!;
    expect(hi.verdict).toBe("above");
    expect(hi.you).toBeLessThanOrEqual(1);
    expect(hi.band[0]).toBeLessThan(hi.band[1]);
  });
  it("formats the band with units", () => {
    expect(bandText({ ...dist, p25: 3600, median: 7200, p75: 10800 }, "seconds")).toBe("Typical 1h 00m to 3h 00m, median 2h 00m");
  });
});

describe("loadAggregate", () => {
  it("fetches once and serves the client cache afterwards", async () => {
    const f = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true, ...agg }), { status: 200 })));
    vi.stubGlobal("fetch", f);
    expect((await loadAggregate("g"))?.available).toBe(true);
    await loadAggregate("g");
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("refetches after an hour and falls back to stale data offline", async () => {
    const ok = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true, ...agg }), { status: 200 })));
    vi.stubGlobal("fetch", ok);
    await loadAggregate("h");
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    const later = Date.now() + 2 * 3600_000;
    expect((await loadAggregate("h", later))?.players).toBe(100);
  });
});

describe("views", () => {
  it("shows the community line on a milestone", () => {
    render(<MilestoneItem m={{ id: "m1", title: "One", done: false, progress: 0, hidden: false }} data={{} as never} gameId="g" pct={37} />);
    expect(screen.getByText("37% of players")).toBeTruthy();
  });
  it("flags rare achievements only below 10 percent", () => {
    render(<AchievementsTab data={data} gameId="g" agg={agg} />);
    expect(screen.getAllByText("Rare")).toHaveLength(1);
    expect(screen.getByText("4.2% of players")).toBeTruthy();
    expect(screen.getByText("55% of players")).toBeTruthy();
  });
  it("compares stats and shows community totals", () => {
    render(<StatsTab data={data} gameId="g" spoilers={false} agg={agg} />);
    expect(screen.getByLabelText("Community totals").textContent).toMatch(/200h 00m/);
    expect(screen.getByTestId("vs-c").textContent).toMatch(/Above the typical range/);
    expect(screen.getByTestId("vs-t").textContent).toMatch(/Typical 1m 40s to 6m 40s/);
  });
  it("degrades gracefully with too few players", () => {
    render(<StatsTab data={data} gameId="g" spoilers={false} agg={{ available: false, min_players: 5 }} />);
    expect(screen.getByText(/Not enough players yet/)).toBeTruthy();
    expect(screen.queryByLabelText("Community totals")).toBeNull();
    expect(screen.getByText("2h 00m")).toBeTruthy();
  });
});

describe("pack switch", () => {
  it("drops the community tile when the pack turns it off", () => {
    const tiles = (d: GameData) => resolveTiles("g", null, d).map((t) => t.view);
    expect(tiles(data)).toContain("community");
    expect(tiles({ ...data, pack: { ...(data.pack ?? { id: "g", title: "G" }), community: false } })).not.toContain("community");
  });
});
