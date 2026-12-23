import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData } from "../src/types";

const maps = [
  { id: "a", title: "Alpha", image: "a.png", width: 400, height: 400 },
  { id: "b", title: "Beta", image: "b.png", width: 400, height: 400 },
];
const data = (location: GameData["state"]["location"]): GameData => ({
  pack: { id: "g", title: "G", maps },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: { location },
});
const params = (q = "") => new URLSearchParams(q);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Find me on any map", () => {
  it("shows on a map the player is not on", () => {
    render(<MapsTab data={data({ map_id: "b", x: 10, y: 10 })} gameId="g" params={params("map=a")} spoilers={false} online />);
    expect(screen.getByRole("button", { name: "Find me" })).toBeTruthy();
  });

  it("jumps to the player's map and follows", () => {
    const { container } = render(<MapsTab data={data({ map_id: "b", x: 10, y: 10 })} gameId="g" params={params("map=a")} spoilers={false} online />);
    expect(container.querySelector(".pin")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Find me" }));
    expect(container.querySelector(".pin")).toBeTruthy();
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Beta");
    expect(screen.getByRole("button", { name: "Find me" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("stays on the chosen map until pressed", () => {
    const { container } = render(<MapsTab data={data({ map_id: "b", x: 10, y: 10 })} gameId="g" params={params("map=a")} spoilers={false} online />);
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Alpha");
    expect(screen.getByRole("button", { name: "Find me" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("is hidden without a location or on an unmapped one", () => {
    const { rerender } = render(<MapsTab data={data(undefined)} gameId="g" params={params("map=a")} spoilers={false} online />);
    expect(screen.queryByRole("button", { name: "Find me" })).toBeNull();
    rerender(<MapsTab data={data({ map_id: "zzz", x: 1, y: 1 })} gameId="g" params={params("map=a")} spoilers={false} online />);
    expect(screen.queryByRole("button", { name: "Find me" })).toBeNull();
  });

  it("still works on the player's own map", () => {
    render(<MapsTab data={data({ map_id: "a", x: 10, y: 10 })} gameId="g" params={params("map=a")} spoilers={false} online />);
    const b = screen.getByRole("button", { name: "Find me" });
    fireEvent.click(b);
    expect(b.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the zoom when it starts to follow", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    for (const id of ["a", "b"]) {      // on the player's map and from another
      const { container, unmount } = render(<MapsTab data={data({ map_id: "a", x: 10, y: 10 })} gameId="g" params={params(`map=${id}`)} spoilers={false} online />);
      const scale = () => /scale\((.+?)\)/.exec(container.querySelector<HTMLElement>(".map-layer")!.style.transform)![1];
      const before = scale();
      fireEvent.click(screen.getByRole("button", { name: "Find me" }));
      expect(container.querySelector(".pin")).toBeTruthy();
      expect(scale()).toBe(before);
      unmount();
    }
    vi.restoreAllMocks();
  });

  it("draws no pin and no Find me while the game is offline", () => {
    const { container } = render(<MapsTab data={data({ map_id: "a", x: 10, y: 10 })} gameId="g" params={params("map=a")} spoilers={false} online={false} />);
    expect(container.querySelector(".pin")).toBeNull();
    expect(screen.queryByRole("button", { name: "Find me" })).toBeNull();
  });
});
