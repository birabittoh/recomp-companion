import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData } from "../src/types";

const maps = [
  { id: "1", title: "One", image: "", width: 400, height: 400, markers: [{ id: "c", x: 10, y: 10, title: "Box", kind: "chest", glyph: "S" }, { id: "d", x: 20, y: 20, title: "Down", kind: "passage", dest: "2" }] },
  { id: "2", title: "Two", image: "", width: 400, height: 400 },
];
const data = (location: GameData["state"]["location"] = null): GameData => ({
  pack: { id: "g", title: "G", maps },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: { location },
});
const own = { param: "floor", src: (m: { id: string }) => `data:${m.id}` };
const tab = (q: string, more: object = {}, loc: GameData["state"]["location"] = null) => (
  <MapsTab data={data(loc)} gameId="g" params={new URLSearchParams(q)} spoilers online own={{ ...own, ...more }} />
);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

describe("Maps an extension makes", () => {
  it("open by their own parameter, with their own picture, and tell which one it is", () => {
    const onMap = vi.fn();
    const { container } = render(tab("floor=2&map=7", { onMap }));
    expect(container.querySelector(".map-layer img")!.getAttribute("src")).toBe("data:2");
    expect(onMap).toHaveBeenCalledWith("2");
    expect(location.search).toBe("?floor=2&map=7");
  });

  it("are picked from the menu however few, and keep the rest of the address", () => {
    const { container } = render(tab("floor=1&map=7&locate=1"));
    fireEvent.click(container.querySelector(".picker-btn")!);
    fireEvent.click([...container.querySelectorAll(".sheet-item")].find((b) => b.textContent === "Two")!);
    expect(container.querySelector(".map-layer img")!.getAttribute("alt")).toBe("Two");
    expect(location.search).toBe("?floor=2&map=7");
  });

  it("show a marker's letters in place of its icon", () => {
    render(tab("floor=1"));
    expect(screen.getByTitle("Box").textContent).toBe("S");
    expect(screen.getByTitle("Down").querySelector(".letter")).toBeNull();
  });

  it("follow the player from one to the next", () => {
    const { container, rerender } = render(tab("floor=1", {}, { map_id: "1", x: 5, y: 5 }));
    fireEvent.click(screen.getByRole("button", { name: "Find me" }));
    rerender(tab("floor=1", {}, { map_id: "2", x: 5, y: 5 }));
    expect(container.querySelector(".map-layer img")!.getAttribute("alt")).toBe("Two");
    expect(screen.getByRole("button", { name: "Find me" }).getAttribute("aria-pressed")).toBe("true");
  });

  const alt = (c: Element) => c.querySelector(".map-layer img")!.getAttribute("alt");
  const following = () => screen.getByRole("button", { name: "Find me" }).getAttribute("aria-pressed");
  const pickTwo = (c: Element) => {
    fireEvent.click(c.querySelector(".picker-btn")!);
    fireEvent.click([...c.querySelectorAll(".sheet-item")].find((b) => b.textContent!.startsWith("Two"))!);
  };

  it("follow on when the player is nowhere between two of them", () => {
    const { container, rerender } = render(tab("locate=1", {}, { map_id: "1", x: 5, y: 5 }));
    rerender(tab("locate=1"));
    rerender(tab("locate=1", {}, { map_id: "2", x: 5, y: 5 }));
    expect(alt(container)).toBe("Two");
    expect(following()).toBe("true");
    expect(container.querySelector(".pin")).toBeTruthy();
  });

  it("keep following on one picked by hand, once the player is there", () => {
    const { container, rerender } = render(tab("locate=1", { onFindElsewhere: () => {} }, { map_id: "1", x: 5, y: 5 }));
    pickTwo(container);
    expect(following()).toBe("false");
    rerender(tab("locate=1", {}, { map_id: "2", x: 5, y: 5 }));
    expect(alt(container)).toBe("Two");
    expect(following()).toBe("true");
  });

  it("are shown whole when they open on the player", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    const { container, rerender } = render(tab("locate=1", {}, { map_id: "1", x: 5, y: 5 }));
    const scale = () => /scale\((.+?)\)/.exec(container.querySelector<HTMLElement>(".map-layer")!.style.transform)![1];
    expect(scale()).toBe("2");
    rerender(tab("locate=1", {}, { map_id: "2", x: 5, y: 5 }));
    expect(scale()).toBe("2");
    vi.restoreAllMocks();
  });

  it("lead outside through a marker's destination", async () => {
    const go = vi.fn();
    const out = [{ ...maps[0], markers: [{ id: "x", x: 5, y: 5, title: "Out", kind: "passage", dest: "field" }] }];
    const d = data();
    render(<MapsTab data={{ ...d, pack: { ...d.pack!, maps: out } }} gameId="g" params={new URLSearchParams("floor=1")} spoilers online own={{ ...own, leads: (id) => (id === "field" ? { title: "Field", go } : null) }} />);
    fireEvent.click(screen.getByTitle("Out"));
    fireEvent.click(screen.getByRole("button", { name: "Go to Field" }));
    expect(go).toHaveBeenCalled();
  });

  it("write amounts the reader's way, and what follows them small", () => {
    const unit = { image: "g.svg", text: "G" };
    const chest = [{ ...maps[0], markers: [{ id: "x", x: 5, y: 5, title: "Box", kind: "chest", links: [{ title: "1500", unit, note: "10%" }, { title: "Herb", amount: 2000, unit }] }] }];
    const d = data();
    const { container } = render(<MapsTab data={{ ...d, pack: { ...d.pack!, maps: chest } }} gameId="g" params={new URLSearchParams("floor=1")} spoilers online own={own} />);
    fireEvent.click(screen.getByTitle("Box"));
    const [gold, herb] = container.querySelectorAll(".map-links .chip");
    expect(gold.textContent).toBe("1,50010%");
    expect(gold.querySelector("small.muted")!.textContent).toBe("10%");
    expect(herb.textContent).toBe("Herb 2,000");
  });

  it("make the link that is so now stand out", () => {
    const chest = [{ ...maps[0], markers: [{ id: "x", x: 5, y: 5, title: "Box", kind: "chest", links: [{ title: "Herb" }, { title: "Sword", current: true }] }] }];
    const d = data();
    const { container } = render(<MapsTab data={{ ...d, pack: { ...d.pack!, maps: chest } }} gameId="g" params={new URLSearchParams("floor=1")} spoilers online own={own} />);
    fireEvent.click(screen.getByTitle("Box"));
    expect([...container.querySelectorAll(".map-links .chip.current")].map((e) => e.textContent)).toEqual(["Sword"]);
    expect(container.querySelector('.map-links [aria-current="true"]')!.textContent).toBe("Sword");
  });

  it("let Find me lead elsewhere when the player is on none of them", () => {
    const onFindElsewhere = vi.fn();
    render(tab("floor=1", { onFindElsewhere }));
    fireEvent.click(screen.getByRole("button", { name: "Find me" }));
    expect(onFindElsewhere).toHaveBeenCalled();
  });
});
