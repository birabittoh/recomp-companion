import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData } from "../src/types";

const data = (...hidden: string[]): GameData => ({
  pack: {
    id: "g", title: "G",
    maps: [{ id: "town", title: "Town", image: "a.png", width: 400, height: 400, markers: ["shop", ...hidden].map((k, i) => ({ x: 10 * i, y: 10, kind: k, title: `a ${k}` })) }],
    marker_kinds: [{ id: "shop", label: "Shops" }, ...hidden.map((k) => ({ id: k, label: k, hidden: true }))],
  },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: {},
});
const show = (d: GameData) => {
  cleanup();
  render(<MapsTab data={d} gameId="g" params={new URLSearchParams("map=town")} spoilers online />);
};
const on = (k: string) => !!screen.queryByRole("button", { name: `a ${k}` });
const chip = (k: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${k}`) }));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps a kind the viewer turned on, and starts one the pack adds later switched off", () => {
  show(data("npc"));
  expect(on("npc")).toBe(false);
  chip("npc");
  expect(on("npc")).toBe(true);
  show(data("npc", "landing"));
  expect([on("npc"), on("landing")]).toEqual([true, false]);
  chip("landing");
  show(data("npc", "landing"));
  expect([on("npc"), on("landing")]).toEqual([true, true]);
});

it("starts hidden kinds switched off when an older choice does not say which kinds there were", () => {
  localStorage.setItem("rcomp.map.hidden-kinds:g", '["shop"]');
  show(data("landing"));
  expect([on("shop"), on("landing")]).toEqual([false, false]);
});

it("explains the progress colours only on a map with a marker without a kind", () => {
  const d = data();
  show(d);
  expect(document.querySelector(".legend")).toBeNull();
  d.pack!.maps![0].markers!.push({ x: 50, y: 50, title: "a dot" });
  show(d);
  expect(document.querySelector(".legend")?.textContent).toBe("DoneTo do");
});
