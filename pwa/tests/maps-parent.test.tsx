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

  it("keeps the address on the map shown", async () => {
    history.replaceState(null, "", "/games/g/map?map=house&at=10,10");
    const { container } = render(<MapsTab data={data()} gameId="g" params={new URLSearchParams("map=house&at=10,10")} spoilers online />);
    await waitFor(() => expect(new URLSearchParams(location.search).get("at")).toBe("10,10"));
    const before = history.length;
    fireEvent.click(await screen.findByRole("button", { name: "Go to Town" }));
    await waitFor(() => expect(container.querySelector("img")!.getAttribute("alt")).toBe("Town"));
    await waitFor(() => expect(location.search).toBe("?map=town"));
    expect(history.length).toBe(before);
  });

  it("opens the world from the address", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      width: 100, height: 100, links: [], maps: [{ id: "town", thumb: "t.png", x: 0, y: 0, w: 50, h: 50, k: 0.1, ox: 0, oy: 0 }],
    }))));
    const d = data();
    d.pack!.overview = ["world.json"];
    d.state.location = { map_id: "house", x: 1, y: 1 };
    render(<MapsTab data={d} gameId="g" params={new URLSearchParams("world=1")} spoilers online />);
    expect(await screen.findByRole("region", { name: "World overview" })).toBeTruthy();
    await waitFor(() => expect(location.search).toBe("?world=1"));
    fireEvent.click(screen.getByRole("button", { name: "Town" }));
    await waitFor(() => expect(location.search).toBe("?map=town"));
  });

  it("opens the world for the map that stands for it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      width: 100, height: 100, links: [], maps: [{ id: "town", thumb: "t.png", x: 0, y: 0, w: 50, h: 50, k: 0.1, ox: 0, oy: 0 }],
    }))));
    const sea = { id: "sea", title: "Sea", image: "s.png", width: 100, height: 100, transform: { sx: 2, ox: 10, sz: 2, oz: 20 }, world: { k: 0.5, ox: 3, oy: 4 } };
    const d = data();
    d.pack!.overview = ["sea.json"];
    d.pack!.maps = [sea, { ...maps[0], markers: [{ x: 9, y: 9, kind: "passage", title: "Port", dest: "sea" }] }];
    d.state.location = { map_id: "sea", x: 10, y: 10 };
    const open = (q: string) => render(<MapsTab data={d} gameId="g" params={new URLSearchParams(q)} spoilers online />);
    const { container } = open("map=sea");
    expect(await screen.findByRole("region", { name: "World overview" })).toBeTruthy();
    expect(container.querySelector<HTMLElement>(".pin")!.style.left).toBe("18px");
    expect(container.querySelector<HTMLElement>(".pin")!.style.top).toBe("24px");
    cleanup();
    open("map=town");
    fireEvent.click(screen.getByRole("button", { name: "Port" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to Sea" }));
    expect(await screen.findByRole("region", { name: "World overview" })).toBeTruthy();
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
