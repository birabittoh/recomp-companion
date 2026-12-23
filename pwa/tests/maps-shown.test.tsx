import { cleanup, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData, Marker, Overview } from "../src/types";

const at = (n: number) => [{ blob: "save", at: 0, min: n, max: n }, { blob: "save", at: 1, max: 0 }];
const markers: Marker[] = [
  { x: 10, y: 10, kind: "ship", title: "North", shown: at(1) },
  { x: 20, y: 20, kind: "ship", title: "South", shown: at(2) },
  { x: 40, y: 40, kind: "npc", title: "Always" },
];
const overview: Overview = {
  width: 100, height: 100, links: [], maps: [{ id: "town", x: 0, y: 0, w: 50, h: 50, thumb: "t.png", k: 0.1, ox: 0, oy: 0 }],
  markers: [{ x: 1, y: 1, kind: "ship", title: "North", shown: at(1) }, { x: 2, y: 2, kind: "ship", title: "South", shown: at(2) }],
};
const data = (save?: number[], world = false): GameData => ({
  pack: {
    id: "g", title: "G", maps: [{ id: "town", title: "Town", image: "a.png", width: 400, height: 400, markers }],
    ...(world ? { overview: ["world.json"] } : {}),
  },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: save ? { blobs: { save: { hash: save.join(), size: save.length, updated_at: 0, bytes: Uint8Array.from(save) } } } : {},
});
const show = (d: GameData, query = "map=town") =>
  render(<MapsTab data={d} gameId="g" params={new URLSearchParams(query)} spoilers online />);
const shown = () => ["North", "South", "Always"].filter((n) => screen.queryByRole("button", { name: n }));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => overview })));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("markers the save moves around", () => {
  it("shows the one the save is at, and follows it", async () => {
    const { rerender } = show(data([1, 0]));
    await waitFor(() => expect(shown()).toHaveLength(2));
    const first = shown();
    rerender(<MapsTab data={data([2, 0])} gameId="g" params={new URLSearchParams("map=town")} spoilers online />);
    await waitFor(() => expect(shown()).not.toEqual(first));
    expect(shown()).toHaveLength(2);
  });

  it("shows none while another read says no, or without a save", async () => {
    show(data([1, 1]));
    await waitFor(() => expect(shown()).toEqual(["Always"]));
    cleanup();
    show(data());
    await waitFor(() => expect(shown()).toEqual(["Always"]));
  });

  it("does the same on the world overview", async () => {
    const { container } = show(data([2, 0], true), "world=1");
    await waitFor(() => expect([...container.querySelectorAll(".ov-mk")].map((e) => e.getAttribute("title"))).toEqual(["South"]));
  });
});
