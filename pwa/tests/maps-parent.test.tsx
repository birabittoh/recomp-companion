import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData } from "../src/types";

const read = { blob: "save", at: 0 };
const maps = [
  { id: "town", title: "Town", image: "a.png", width: 400, height: 400, markers: [{ x: 300, y: 300, kind: "passage", title: "House", dest: "house" }] },
  {
    id: "house", title: "House", image: "b.png", width: 400, height: 400, parent: "town",
    markers: [{ x: 10, y: 10, kind: "passage", title: "Town", dest: "town" }, { x: 90, y: 90, kind: "door", title: "Gate", flag: 3, read, total: 5 }],
  },
];
const data = (value?: number): GameData => ({
  pack: { id: "g", title: "G", maps },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: value === undefined ? {} : { blobs: { save: { hash: `h${value}`, size: 1, updated_at: 0, bytes: Uint8Array.of(value) } } },
});
const show = (map: string, value?: number) => render(<MapsTab data={data(value)} gameId="g" params={new URLSearchParams(`map=${map}`)} spoilers online />);
const scale = (c: Element) => Number(/scale\(([\d.]+)\)/.exec((c.querySelector(".map-layer") as HTMLElement).style.transform)![1]);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("maps inside maps", () => {
  it("zooms out to the map around, with the way back picked", async () => {
    const { container } = show("house");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await waitFor(() => expect(container.querySelector("img")!.getAttribute("alt")).toBe("Town"));
    expect(screen.getByRole("button", { name: "Go to House" })).toBeTruthy();
  });

  it("shows the whole map after a passage", async () => {
    const { container } = show("town");
    const fit = scale(container);
    fireEvent.click(screen.getByRole("button", { name: "House" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to House" }));
    await waitFor(() => expect(container.querySelector("img")!.getAttribute("alt")).toBe("House"));
    expect(scale(container)).toBe(fit);
  });

  it("takes a marker's state from a blob", async () => {
    const { container } = show("house", 5);
    await waitFor(() => expect(container.querySelector(".marker.opened")).toBeTruthy());
    cleanup();
    const early = show("house", 4);
    fireEvent.click(screen.getByRole("button", { name: "Gate" }));
    await waitFor(() => expect(screen.getByText("Not opened yet")).toBeTruthy());
    expect(early.container.querySelector(".marker.opened")).toBeNull();
  });
});
