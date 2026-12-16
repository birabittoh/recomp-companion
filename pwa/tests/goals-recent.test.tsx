import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoalsView } from "../src/views/goals";
import type { GameData, Timeline } from "../src/types";

const tl: Timeline = {
  date: "2026-11-24",
  events: [{ at: Date.UTC(2026, 10, 24, 23, 29) / 1000, kind: "milestone", id: "m", title: "Chapter 1", shot: { id: "s1", url: "/api/v1/screenshots/s1/raw", width: 256, height: 384 } }],
  stats: [{ id: "play_time", title: "Total play time", unit: "seconds", value: 9000, delta: 3900 }],
};
const game = (pack: object | null, extra: object = {}) =>
  ({ pack, catalogue: { categories: [], milestones: [{ id: "m", title: "Chapter 1" }], stats: [], achievements: [] }, state: {}, ...extra }) as unknown as GameData;
const show = (data: GameData, q = "") => render(<GoalsView data={data} gameId="g" params={new URLSearchParams(q)} spoilers={false} />);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", (url: string) => {
    const body = url.includes("/days") ? { ok: true, days: [{ date: "2026-11-24", events: 1 }] } : { ok: true, ...tl };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Goals page's Recent tab", () => {
  it("is not there unless the pack asks for it", () => {
    show(game({ id: "g", title: "G" }));
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByText("Chapter 1")).toBeTruthy();
  });
  it("comes first and opens by default, events only, with their screenshots", async () => {
    show(game({ id: "g", title: "G", goals_recent: true }));
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((b) => b.textContent)).toEqual(["Recent", "All goals"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("Chapter 1")).toBeTruthy();
    expect(document.querySelector(".tl-shot img")).toBeTruthy();
    expect(screen.queryByText("Data")).toBeNull();
  });
  it("gives way to the list for a category or a focused goal", () => {
    show(game({ id: "g", title: "G", goals_recent: true }), "category=story");
    expect(screen.getAllByRole("tab")[1].getAttribute("aria-selected")).toBe("true");
  });
  it("is left out for a guest, who has no history", () => {
    show(game({ id: "g", title: "G", goals_recent: true }, { guest: true }));
    expect(screen.queryByRole("tab")).toBeNull();
  });
});
