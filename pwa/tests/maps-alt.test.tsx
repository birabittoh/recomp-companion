import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAlts } from "../src/alts";
import { MapsTab } from "../src/views/maps";
import { WorldOverview } from "../src/views/mapoverview";
import type { GameData, GameMap, Overview } from "../src/types";

const tf = { sx: 2, ox: 800, sz: -2, oz: 600 };
const maps: GameMap[] = [
  { id: "tnt04", title: "Village day", image: "d.png", width: 1600, height: 1200, transform: tf, alt: { group: "tnt04", label: "Day", icon: "sun", order: 1 } },
  { id: "tnt05", title: "Village night", image: "n.png", width: 1600, height: 1200, transform: { sx: 1, ox: 900, sz: -1, oz: 500 }, alt: { group: "tnt04", label: "Night", icon: "moon", order: 2 } },
  { id: "cave", title: "Cave", image: "c.png", width: 400, height: 400 },
];
const data = (location: GameData["state"]["location"]): GameData => ({
  pack: { id: "g", title: "G", maps },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: { location },
});
const view = (location: GameData["state"]["location"], q = "") => (
  <MapsTab data={data(location)} gameId="g" params={new URLSearchParams(q)} spoilers={false} onSpoilers={() => {}} online />
);
const rows = (c: Element) => [...c.querySelectorAll<HTMLElement>(".chips[role=tablist] .chip")].map((e) => e.textContent);
// [x, y, scale] of the layer transform; jsdom drops a zero y from translate().
const layer = (c: Element) => {
  const m = /translate\(([-\d.]+)px(?:, ([-\d.]+)px)?\) scale\(([-\d.]+)\)/.exec((c.querySelector(".map-layer") as HTMLElement).style.transform)!;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3])];
};

beforeEach(() => {
  resetAlts();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("map alternates", () => {
  it("lists one picker row per place and opens the lowest order member", () => {
    const { container } = render(view(undefined));
    expect(rows(container)).toEqual(["Village day", "Cave"]);
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Village day");
  });

  it("opens the member last chosen from the row", () => {
    const { container } = render(view(undefined));
    fireEvent.click(screen.getByRole("tab", { name: "Night" }));
    fireEvent.click(screen.getByRole("tab", { name: "Cave" }));
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Cave");
    fireEvent.click(container.querySelector<HTMLElement>(".chips[role=tablist] .chip")!);
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Village night");
  });

  it("shows a switch only for maps with alternates", () => {
    const { container } = render(view(undefined, "map=tnt04"));
    const tabs = [...container.querySelectorAll(".alt-switch [role=tab]")];
    expect(tabs.map((t) => t.textContent)).toEqual(["Day", "Night"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].querySelector("svg")).toBeTruthy();
    cleanup();
    expect(render(view(undefined, "map=cave")).container.querySelector(".alt-switch")).toBeNull();
  });

  it("switching keeps the world point and scale at the screen centre", () => {
    const { container } = render(view(undefined, "map=tnt04"));
    expect(layer(container)).toEqual([0, 0, 0.5]);
    fireEvent.click(screen.getByRole("tab", { name: "Night" }));
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Village night");
    // Centre (800, 600) is world (0, 0): (900, 500) on the night map, at scale 1.
    expect(layer(container)).toEqual([-500, -200, 1]);
  });

  it("deep links open the exact member", () => {
    const { container } = render(view({ map_id: "tnt04", x: 0, y: 0 }, "map=tnt05"));
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Village night");
  });

  it("draws the player on a sibling map through world coordinates, without live actors", () => {
    const loc = { map_id: "tnt04", x: 10, y: 20, actors: [{ id: "1", kind: "enemy", x: 0, y: 0 }] };
    const { container } = render(view(loc, "map=tnt05"));
    const pin = container.querySelector<HTMLElement>(".pin")!;
    expect(pin).toBeTruthy();
    // Night transform applied to the world position (10, 20).
    expect(pin.style.left).toBe("910px");
    expect(pin.style.top).toBe("480px");
    expect(container.querySelector(".actor")).toBeNull();
  });

  it("no pin for a map of another place", () => {
    const { container } = render(view({ map_id: "tnt04", x: 1, y: 1 }, "map=cave"));
    expect(container.querySelector(".pin")).toBeNull();
  });

  it("follows the player between members of one place", () => {
    const { container, rerender } = render(view({ map_id: "tnt04", x: 1, y: 1 }, "map=tnt04"));
    rerender(view({ map_id: "tnt05", x: 1, y: 1 }, "map=tnt04"));
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Village night");
  });
});

describe("overview with alternates", () => {
  const om = (id: string, x: number) => ({ id, x, y: 0, w: 100, h: 50, thumb: `${id}.webp`, k: 0.1, ox: x, oy: 0 });
  const ov: Overview = {
    width: 400,
    height: 100,
    maps: [om("tnt04", 0), om("tnt05", 0), om("cave", 200)],
    links: [],
  };
  const show = (playerMap: string | null, currentId = "tnt05") =>
    render(
      <WorldOverview gameId="g" ov={ov} maps={maps} currentId={currentId} loc={playerMap ? { map_id: playerMap, x: 0, y: 0 } : null} from={null} onOpen={() => {}} onBack={() => {}} />,
    );
  const drawn = (c: Element) => [...c.querySelectorAll(".ov-map")].map((e) => e.getAttribute("aria-label"));

  it("draws one member per group and outlines it as current", () => {
    const { container } = show(null);
    expect(drawn(container)).toEqual(["Village day", "Cave"]);
    expect(container.querySelector(".ov-map.cur")!.getAttribute("aria-label")).toBe("Village day");
  });

  it("draws the player's member", () => {
    const { container } = show("tnt05", "tnt04");
    expect(drawn(container)).toEqual(["Village night", "Cave"]);
    expect(container.querySelector(".ov-map.here")!.getAttribute("aria-label")).toBe("Village night");
  });
});
