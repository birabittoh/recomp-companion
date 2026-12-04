import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/ask", async (orig) => ({ ...(await orig<typeof import("../src/ask")>()), ask: vi.fn() }));

import { ask } from "../src/ask";
import { cacheSet } from "../src/cache";
import { knownCacheKey } from "../src/known";
import { mergeRoster, rosterCacheKey, rosterMembers, rosterSupport } from "../src/roster";
import { setPackStrings } from "../src/packstrings";
import { parseRoute } from "../src/router";
import type { GameData, ItemsPage, RosterPage } from "../src/types";
import { applyVariant } from "../src/variant";
import { ItemsView } from "../src/views/items";
import { RosterDetail, RosterView } from "../src/views/roster";
import { StatsTab } from "../src/views/stats";

const crew: RosterPage = {
  id: "crew",
  type: "roster",
  title: "Crew",
  request: "members",
  items: "gear",
  ability_kinds: [{ id: "fire", title: "Fire", shape: "circle", color: "#e0a82e" }, { id: "ice", title: "Ice", shape: "diamond" }],
  ability_fields: [{ id: "cost", label: "Cost" }],
  levels: [0, 200, 410, 675, 1049, 1595, 2300, 3200, 4300, 5600, 7100, 8800, 10700],
  gauges: [{ value: "hp", max: "hp_max", label: "Health", colors: ["#c00", "#0c0"] }],
  characters: [
    { id: "ada", name: "Ada", portrait: "p/a.webp", portrait_big: "p/a_big.webp", abilities: [
      { id: 1, name: "Spark", kind: "fire", level: 5, fields: { cost: 2 } },
      { id: 2, name: "Frost", kind: "ice", level: 12 },
      { id: 3, name: "Only B", kind: "fire", level: 8, variants: ["b"] },
    ] },
    { id: "bo", name: "Bo", portrait: "p/b.webp", abilities: [] },
    { id: "cy", name: "Cy", portrait: "p/c.webp", variants: ["b"], abilities: [] },
  ],
};
const gear: ItemsPage = {
  id: "gear",
  type: "items",
  title: "Gear",
  groups: [{ id: "weapon", title: "Weapons" }],
  entries: [
    { id: "1", title: "Knife", group: "weapon", owners: ["Ada"], icon: "items/1.png", order: 1 },
    { id: "2", title: "Sword", group: "weapon", owners: ["Bo"], order: 2 },
    { id: "3", title: "Staff", group: "weapon", owners: ["Ada", "Bo"], order: 3 },
    { id: "4", title: "Cloak", group: "weapon", owners: ["Ada"], order: 4 },
  ],
};
const data = (online: boolean, state: GameData["state"] = {}, variant: string | null = "a"): GameData =>
  applyVariant({
    variant,
    pack: { id: "g", title: "G", pages: [crew, gear] },
    catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
    state,
    presence: { online, playing: online, last_seen: 1 },
  });

const rosterPage = (d: GameData) => d.pack!.pages![0] as RosterPage;
const itemsPage = (d: GameData) => d.pack!.pages![1] as ItemsPage;

beforeEach(() => {
  localStorage.clear();
  rosterSupport.clear();
  vi.mocked(ask).mockReset();
});
afterEach(() => {
  cleanup();
  setPackStrings(null);
});

describe("roster merge", () => {
  const chars = crew.characters;
  it("greys characters missing from the answer and keeps all when nothing is known", () => {
    const rows = mergeRoster(chars, [{ id: "bo", name: "Bo", level: 7, values: {} }]);
    expect(rows.map((r) => r.isMember)).toEqual([false, true, false]);
    expect(rows[1].member?.level).toBe(7);
    expect(mergeRoster(chars, null).every((r) => r.isMember)).toBe(true);
  });
  it("matches by name when the answer has no id", () => {
    expect(mergeRoster(chars, [{ name: "ada", values: {} }]).map((r) => r.isMember)).toEqual([true, false, false]);
  });
  it("reads level and exp, and keeps every other number for gauges", () => {
    const m = rosterMembers({ members: [{ id: "a", name: "A", level: 3, exp: 1200, hp: 5, mood: "x" }] })![0];
    expect([m.level, m.exp]).toEqual([3, 1200]);
    expect(m.values).toEqual({ hp: 5 });
    expect(rosterMembers([{ name: "A" }])![0].values).toEqual({});
    expect(rosterMembers({ other: [] })).toBeNull();
  });
});

describe("variants", () => {
  it("drops characters and abilities of other releases", () => {
    const roster = (d: GameData) => d.pack!.pages![0] as RosterPage;
    expect(roster(data(false)).characters.map((c) => c.id)).toEqual(["ada", "bo"]);
    expect(roster(data(false)).characters[0].abilities.map((m) => m.id)).toEqual([1, 2]);
    expect(roster(data(false, {}, "b")).characters).toHaveLength(3);
    expect(roster(data(false, {}, "b")).characters[0].abilities).toHaveLength(3);
  });
});

describe("route", () => {
  it("keeps the character segment", () => {
    expect(parseRoute("/games/g/crew/bo", "")).toMatchObject({ name: "game", gameId: "g", tab: "crew", sub: "bo" });
  });
});

describe("RosterView", () => {
  it("shows everyone offline and greys those not in the cached answer", () => {
    cacheSet(rosterCacheKey("g", "members"), { members: [{ id: "bo", name: "Bo", level: 12 }] });
    render(<RosterView data={data(false)} gameId="g" page={rosterPage(data(false))} spoilers />);
    const cards = screen.getAllByRole("link");
    expect(cards).toHaveLength(2);
    expect(cards[0].className).toContain("out");
    expect(cards[1].className).not.toContain("out");
    expect(screen.getByText("Lv 12")).toBeTruthy();
    expect(screen.getByText("Not with you now")).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
  });
  it("greys nobody when no answer was ever cached", () => {
    render(<RosterView data={data(false)} gameId="g" page={rosterPage(data(false))} spoilers />);
    expect(screen.getAllByRole("link").every((a) => !a.className.includes("out"))).toBe(true);
  });
  it("merges the live answer over the roster and caches it", async () => {
    vi.mocked(ask).mockResolvedValue({ members: [{ id: "ada", name: "Ada", level: 20, hp: 30, hp_max: 60, exp: 9000 }] });
    render(<RosterView data={data(true)} gameId="g" page={rosterPage(data(true))} spoilers />);
    await waitFor(() => expect(screen.getByText("Lv 20")).toBeTruthy());
    expect(screen.getByText("30/60 Health")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Health" })).toBeTruthy();
    const cards = screen.getAllByRole("link");
    expect(cards[0].className).not.toContain("out");
    expect(cards[1].className).toContain("out");
    expect(localStorage.getItem("rcomp:v1:" + rosterCacheKey("g", "members"))).toContain("9000");
  });
  it("still lists the roster while the game does not answer", async () => {
    vi.mocked(ask).mockRejectedValue(new Error("down"));
    render(<RosterView data={data(true)} gameId="g" page={rosterPage(data(true))} spoilers />);
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });
  it("falls back to the live panel without characters", () => {
    render(<RosterView data={data(false)} gameId="g" page={{ ...crew, characters: [] }} spoilers />);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});

describe("RosterDetail", () => {
  const state: GameData["state"] = { inventory: { items: { "1": 1 }, worn: { x: ["3"] } }, inventory_seen: { "4": 100 } };
  it("counts and links the items page list by possession", () => {
    render(<RosterDetail data={data(false, state)} gameId="g" page={rosterPage(data(false, state))} id="ada" spoilers />);
    expect(screen.getByText("3 of 3")).toBeTruthy();
    const link = screen.getByText("Knife").closest("a")!;
    expect(link.getAttribute("href")).toBe("/games/g/gear?focus=1");
    expect(screen.queryByText("Sword")).toBeNull();
    expect(screen.getByText("3 of 3").closest("a")!.getAttribute("href")).toBe("/games/g/gear?owner=Ada");
    expect(screen.getAllByLabelText("Held now")).toHaveLength(2);
    expect(screen.getAllByLabelText("Held before")).toHaveLength(1);
  });
  it("lists the character's milestones of the current variant under the page's heading", () => {
    const d = applyVariant({
      ...data(false, { milestones: { outfit_1: { done: true } } }),
      catalogue: { categories: [], stats: [], achievements: [], milestones: [
        { id: "outfit_1", title: "Red coat", markers: [{ map_id: "m1", x: 1, y: 2 }] },
        { id: "outfit_2", title: "Blue coat", variants: ["b"] },
        { id: "other", title: "Not hers" },
      ] },
    });
    const page = { ...rosterPage(d), milestones_title: "Outfits", characters: [{ ...crew.characters[0], milestones: ["outfit_1", "outfit_2"] }] };
    render(<RosterDetail data={d} gameId="g" page={page} id="ada" spoilers />);
    expect(screen.getByText("Outfits")).toBeTruthy();
    expect(screen.getByText("Red coat").closest(".item")!.className).toContain("done");
    expect(screen.queryByText("Blue coat")).toBeNull();
    expect(screen.queryByText("Not hers")).toBeNull();
  });
  it("marks not found items and counts only found ones", () => {
    render(<RosterDetail data={data(false, { inventory: { items: {}, worn: {} } })} gameId="g" page={rosterPage(data(false, { inventory: { items: {}, worn: {} } }))} id="ada" spoilers />);
    expect(screen.getByText("0 of 3")).toBeTruthy();
    expect(screen.getAllByLabelText("Not held")).toHaveLength(3);
  });
  it("marks abilities on the graph and learned ones from the level", async () => {
    cacheSet(rosterCacheKey("g", "members"), { members: [{ id: "ada", name: "Ada", level: 10, exp: 1500 }] });
    const { container } = render(<RosterDetail data={data(false, state)} gameId="g" page={rosterPage(data(false, state))} id="ada" spoilers />);
    expect(screen.getByText("Level 10")).toBeTruthy();
    expect(screen.getByText("1,500 EXP")).toBeTruthy();
    expect(container.querySelector('[data-testid="exp-now"]')).not.toBeNull();
    const marks = container.querySelectorAll("svg .mark");
    expect(marks).toHaveLength(2);
    expect(container.querySelectorAll("svg .mark.todo")).toHaveLength(1);
    expect(container.querySelector("svg .mark circle.shape")).not.toBeNull();
    expect(container.querySelector("svg .mark rect.shape")).not.toBeNull();
    fireEvent.focus(marks[0]);
    expect(screen.getAllByText(/Spark, Fire, level 5, Cost: 2/).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Learned")).toHaveLength(1);
  });
  it("shows no current mark when the EXP is unknown", () => {
    const { container } = render(<RosterDetail data={data(false, state)} gameId="g" page={rosterPage(data(false, state))} id="ada" spoilers />);
    expect(container.querySelector('[data-testid="exp-now"]')).toBeNull();
    expect(screen.getByText("EXP not known yet")).toBeTruthy();
  });
  it("draws no graph without a level table", () => {
    const { container } = render(<RosterDetail data={data(false)} gameId="g" page={{ ...crew, levels: undefined }} id="ada" spoilers />);
    expect(container.querySelector("svg.exp-graph")).toBeNull();
    expect(screen.getByText("Spark")).toBeTruthy();
  });
  it("translates the character name for display", () => {
    setPackStrings({ text: { Ada: "Ada (it)" } });
    render(<RosterDetail data={data(false, state)} gameId="g" page={rosterPage(data(false, state))} id="ada" spoilers />);
    expect(screen.getByRole("heading", { name: "Ada (it)" })).toBeTruthy();
  });
});

describe("characters met so far", () => {
  const joined = (...ids: string[]): GameData["state"] => ({ milestones: Object.fromEntries(ids.map((id) => [`joined_${id}`, { done: true }])) });
  const withJoined = (state: GameData["state"] = {}) => {
    const d = data(false, state);
    for (const c of (d.pack!.pages![0] as RosterPage).characters) c.joined = `joined_${c.id}`;
    return d;
  };
  it("hides characters not met with spoilers off and remembers the ones met", () => {
    cacheSet(rosterCacheKey("g", "members"), { members: [{ id: "bo", name: "Bo" }] });
    render(<RosterView data={withJoined()} gameId="g" page={rosterPage(withJoined())} spoilers={false} />);
    const cards = screen.getAllByRole("link");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Bo");
    expect(localStorage.getItem("rcomp:v1:" + knownCacheKey("g"))).toContain("bo");
  });
  it("greys a member met before but not a member now", () => {
    cacheSet(knownCacheKey("g"), ["ada"]);
    cacheSet(rosterCacheKey("g", "members"), { members: [{ id: "bo", name: "Bo" }] });
    render(<RosterView data={withJoined()} gameId="g" page={rosterPage(withJoined())} spoilers={false} />);
    const cards = screen.getAllByRole("link");
    expect(cards).toHaveLength(2);
    expect(cards[0].className).toContain("out");
  });
  it("counts a done joined milestone as met", () => {
    render(<RosterView data={withJoined(joined("ada"))} gameId="g" page={rosterPage(withJoined(joined("ada")))} spoilers={false} />);
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Ada"]);
  });
  it("hides a character page and items only an unmet character uses", () => {
    render(<RosterDetail data={withJoined(joined("ada"))} gameId="g" page={rosterPage(withJoined(joined("ada")))} id="bo" spoilers={false} />);
    expect(screen.getByText("Character not found")).toBeTruthy();
    cleanup();
    render(<ItemsView data={withJoined(joined("ada"))} gameId="g" page={itemsPage(withJoined(joined("ada")))} spoilers={false} />);
    expect(screen.queryByText("Sword")).toBeNull();
    expect(screen.getAllByText("???")).toHaveLength(1);
    expect(screen.getByText("Staff")).toBeTruthy();
    expect(screen.queryByText(/\bBo\b/)).toBeNull();
    expect(screen.getByText("All 4")).toBeTruthy();
  });
  it("keeps unmet items as placeholders, named once held", () => {
    render(<ItemsView data={withJoined({ inventory: { items: { "2": 1 }, worn: {} } })} gameId="g" page={itemsPage(withJoined({ inventory: { items: { "2": 1 }, worn: {} } }))} spoilers={false} />);
    expect(screen.getAllByText("???")).toHaveLength(3);
    expect(screen.getByText("Sword")).toBeTruthy();
  });
  it("hides and greys character stats", () => {
    cacheSet(knownCacheKey("g"), ["ada", "bo"]);
    cacheSet(rosterCacheKey("g", "members"), { members: [{ id: "bo", name: "Bo" }] });
    const d = withJoined();
    d.catalogue.stats = [
      { id: "level_ada", title: "Ada level", character: "ada" },
      { id: "level_bo", title: "Bo level", character: "bo" },
      { id: "level_cy", title: "Cy level", character: "cy" },
    ];
    (d.pack!.pages![0] as RosterPage).characters.push({ id: "cy", name: "Cy", portrait: "p/c.webp", abilities: [] });
    render(<StatsTab data={d} gameId="g" spoilers={false} />);
    expect(screen.queryByText("Cy level")).toBeNull();
    expect(screen.getByText("Ada level").closest(".stat")!.className).toContain("out");
    expect(screen.getByText("Bo level").closest(".stat")!.className).not.toContain("out");
    cleanup();
    render(<StatsTab data={d} gameId="g" spoilers />);
    expect(screen.getByText("Cy level")).toBeTruthy();
  });
});

describe("Items owner filter", () => {
  it("opens narrowed to the character of ?owner=", () => {
    render(<ItemsView data={data(false)} gameId="g" page={itemsPage(data(false))} spoilers ownerParam="Bo" />);
    expect(screen.queryByText("Knife")).toBeNull();
    expect(screen.getByText("Sword")).toBeTruthy();
    expect(screen.getByText("Staff")).toBeTruthy();
  });
  it("shows owner names translated but filters on the English key", () => {
    setPackStrings({ text: { Bo: "Bò" } });
    render(<ItemsView data={data(false)} gameId="g" page={itemsPage(data(false))} spoilers />);
    const sel = screen.getByLabelText("Character") as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => [o.value, o.textContent])).toContainEqual(["Bo", "Bò"]);
    fireEvent.change(sel, { target: { value: "Bo" } });
    expect(screen.queryByText("Knife")).toBeNull();
  });
});
