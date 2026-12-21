import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { resolveTiles, tileHref } from "../src/home";
import { GameHome } from "../src/views/gamehome";
import { MilestonesTab } from "../src/views/milestones";
import type { GameData } from "../src/types";

const base: GameData = {
  pack: { id: "g", title: "Great Game" },
  catalogue: {
    categories: [{ id: "story", title: "Story" }, { id: "side", title: "Side" }],
    milestones: [
      { id: "a", title: "A", category: "story" },
      { id: "b", title: "B", category: "side" },
    ],
    stats: [{ id: "t", title: "T", unit: "seconds" }],
    achievements: [],
  },
  state: {},
};
const withHome = (home: NonNullable<GameData["pack"]>["home"], maps = false): GameData => ({
  ...base,
  pack: { ...base.pack!, home, maps: maps ? [{ id: "w", image: "m.png", width: 1, height: 1 }] : undefined },
});

afterEach(cleanup);

describe("resolveTiles", () => {
  it("builds defaults from the views that have data", () => {
    const t = resolveTiles("g", null, base);
    expect(t.map((x) => x.view)).toEqual(["overview", "timeline", "goals", "stats", "photos", "community", "settings"]);
    expect(t.find((x) => x.view === "goals")!.href).toBe("/games/g/goals");
    expect(t.find((x) => x.view === "settings")!.href).toBe("/settings");
  });
  it("leaves a guest only the views that need no progress", () => {
    const t = resolveTiles("g", null, { ...base, guest: true });
    expect(t.map((x) => x.view)).toEqual(["goals", "settings"]);
  });
  it("shows a tile only for its variants", () => {
    const home = { tiles: [{ view: "stats" }, { view: "goals", params: { category: "side" }, variants: ["ps3"] }] };
    const titles = (variant?: string) => resolveTiles("g", home, { ...base, variant }).map((x) => x.href);
    expect(titles("ps3")).toHaveLength(2);
    expect(titles("360")).toEqual(["/games/g/stats"]);
    expect(titles()).toEqual(["/games/g/stats"]);
  });
  it("adds map and trophies only when they exist", () => {
    const d = withHome(undefined, true);
    d.catalogue = { ...d.catalogue, achievements: [{ id: "1" }] };
    const v = resolveTiles("g", null, d).map((x) => x.view);
    expect(v).toContain("map");
    expect(v).toContain("trophies");
  });
  it("uses pack tiles, drops unknown views and hides map without maps", () => {
    const t = resolveTiles(
      "g",
      { tiles: [{ view: "goals", params: { category: "story" } }, { view: "bogus" }, { view: "map" }, { view: "photos", title: "Pics", style: "dark" }] },
      base,
    );
    expect(t.map((x) => x.view)).toEqual(["goals", "photos"]);
    expect(t[0].title).toBe("Story");
    expect(t[0].href).toBe("/games/g/goals?category=story");
    expect(t[1]).toMatchObject({ title: "Pics", style: "dark", href: "/games/g/photos" });
  });
  it("encodes categories", () => {
    expect(tileHref("g", { view: "goals", params: { category: "a b" } })).toBe("/games/g/goals?category=a%20b");
  });
});

describe("GameHome", () => {
  it("falls back to the title, built-in icons and CSS frames", () => {
    const { container } = render(<GameHome gameId="g" data={base} showBack />);
    expect(screen.getByRole("heading", { name: "Great Game" })).toBeTruthy();
    expect(container.querySelector(".home-bg")!.getAttribute("data-has-image")).toBe("0");
    expect(container.querySelectorAll(".tile svg").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".tile-frame.img").length).toBe(0);
    expect(screen.getByRole("link", { name: "All games" }).getAttribute("href")).toBe("/");
  });
  it("uses the pack background, logo, frames and icons", () => {
    const data = withHome({
      background: "/packs/g/bg.webp",
      logo: "/packs/g/logo.png",
      tile_frame: { light: "/packs/g/fl.png" },
      tiles: [
        { view: "stats", title: "Numbers", icon: "/packs/g/i.png", style: "light" },
        { view: "photos", title: "Pics", style: "dark" },
      ],
    });
    const { container } = render(<GameHome gameId="g" data={data} showBack={false} />);
    expect(container.querySelector(".home-bg")!.getAttribute("style")).toContain("/packs/g/bg.webp");
    expect(screen.getByAltText("Great Game").getAttribute("src")).toBe("/packs/g/logo.png");
    const [a, b] = Array.from(container.querySelectorAll(".tile-frame"));
    expect(a.className).toContain("img");
    expect(a.getAttribute("style")).toContain("/packs/g/fl.png");
    expect(a.querySelector("img")!.getAttribute("src")).toBe("/packs/g/i.png");
    expect(b.className).not.toContain("img"); // no dark frame image: CSS frame
    expect(b.className).toContain("dark");
    expect(screen.getByText("Numbers")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "All games" })).toBeNull();
  });
  it("opens the kebab menu with settings", () => {
    render(<GameHome gameId="g" data={base} showBack />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(screen.getByRole("menuitem", { name: "Settings" }).getAttribute("href")).toBe("/settings");
  });
  it("tells a signed-in player with no game paired how to pair", () => {
    const { container, rerender } = render(<GameHome gameId="g" data={{ ...base, guest: true }} showBack unpaired />);
    expect(container.querySelector(".home-unpaired")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Enter a pairing code" }).getAttribute("href")).toBe("/pair");
    rerender(<GameHome gameId="g" data={{ ...base, guest: true }} showBack />);
    expect(container.querySelector(".home-unpaired")).toBeNull();
    rerender(<GameHome gameId="g" data={base} showBack unpaired />);
    expect(container.querySelector(".home-unpaired")).toBeNull();
  });
});

describe("goals category filter", () => {
  it("shows only the requested category", () => {
    render(<MilestonesTab data={base} gameId="g" spoilers={false} agg={null} category="story" />);
    expect(screen.getByText("A")).toBeTruthy();
    expect(screen.queryByText("B")).toBeNull();
    expect(screen.getByText("Show all").getAttribute("href")).toBe("/games/g/goals");
  });
});
