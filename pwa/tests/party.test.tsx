import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/ask", async (orig) => ({ ...(await orig<typeof import("../src/ask")>()), ask: vi.fn() }));

import { ask } from "../src/ask";
import { cacheSet } from "../src/cache";
import { knownCacheKey } from "../src/known";
import { mergeRoster, partyCacheKey, partyMembers, partySupport } from "../src/party";
import { setPackStrings } from "../src/packstrings";
import { parseRoute } from "../src/router";
import type { Equipment, GameData, PartyRoster } from "../src/types";
import { applyVariant } from "../src/variant";
import { EquipmentView } from "../src/views/equipment";
import { PartyDetail, PartyView } from "../src/views/party";
import { StatsTab } from "../src/views/stats";

const party: PartyRoster = {
  title: "Party",
  characters: [
    { id: "allegretto", name: "Allegretto", portrait: "p/a.webp", portrait_big: "p/a_big.webp", magic: [
      { id: 1, name: "Spark", kind: "light", level: 5, echoes: 2 },
      { id: 2, name: "Night", kind: "dark", level: 30 },
      { id: 3, name: "Only PS3", kind: "light", level: 10, variants: ["ps3"] },
    ] },
    { id: "polka", name: "Polka", portrait: "p/p.webp", magic: [] },
    { id: "beat", name: "Beat", portrait: "p/b.webp", variants: ["ps3"], magic: [] },
  ],
};
const equipment: Equipment = {
  groups: [{ id: "weapon", title: "Weapons" }],
  entries: [
    { id: "1", title: "Knife", group: "weapon", owners: ["Allegretto"], icon: "items/1.png", order: 1 },
    { id: "2", title: "Sword", group: "weapon", owners: ["Polka"], order: 2 },
    { id: "3", title: "Staff", group: "weapon", owners: ["Allegretto", "Polka"], order: 3 },
    { id: "4", title: "Cloak", group: "weapon", owners: ["Allegretto"], order: 4 },
  ],
};
const data = (online: boolean, state: GameData["state"] = {}, variant: string | null = "360"): GameData =>
  applyVariant({
    variant,
    pack: { id: "g", title: "G", party, equipment },
    catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
    state,
    presence: { online, playing: online, last_seen: 1 },
  });

beforeEach(() => {
  localStorage.clear();
  partySupport.clear();
  vi.mocked(ask).mockReset();
});
afterEach(() => {
  cleanup();
  setPackStrings(null);
});

describe("roster merge", () => {
  const chars = party.characters;
  it("greys characters missing from the answer and keeps all when nothing is known", () => {
    const rows = mergeRoster(chars, [{ id: "polka", name: "Polka", level: 7 }]);
    expect(rows.map((r) => r.inParty)).toEqual([false, true, false]);
    expect(rows[1].member?.level).toBe(7);
    expect(mergeRoster(chars, null).every((r) => r.inParty)).toBe(true);
  });
  it("matches by name when the answer has no id", () => {
    expect(mergeRoster(chars, [{ name: "allegretto" }]).map((r) => r.inParty)).toEqual([true, false, false]);
  });
  it("reads the exp field", () => {
    expect(partyMembers({ party: [{ id: "a", name: "A", exp: 1200 }] })![0].exp).toBe(1200);
  });
});

describe("variants", () => {
  it("drops characters and magic of other releases", () => {
    const d360 = data(false);
    expect(d360.pack!.party!.characters.map((c) => c.id)).toEqual(["allegretto", "polka"]);
    expect(d360.pack!.party!.characters[0].magic.map((m) => m.id)).toEqual([1, 2]);
    const ps3 = data(false, {}, "ps3");
    expect(ps3.pack!.party!.characters).toHaveLength(3);
    expect(ps3.pack!.party!.characters[0].magic).toHaveLength(3);
  });
});

describe("route", () => {
  it("keeps the character segment", () => {
    expect(parseRoute("/games/g/party/polka", "")).toMatchObject({ name: "game", gameId: "g", tab: "party", sub: "polka" });
  });
});

describe("PartyView", () => {
  it("shows everyone offline and greys those not in the cached party", () => {
    cacheSet(partyCacheKey("g"), { party: [{ id: "polka", name: "Polka", level: 12 }] });
    render(<PartyView data={data(false)} gameId="g" spoilers onSpoilers={() => {}} />);
    const cards = screen.getAllByRole("link");
    expect(cards).toHaveLength(2);
    expect(cards[0].className).toContain("out");
    expect(cards[1].className).not.toContain("out");
    expect(screen.getByText("Lv 12")).toBeTruthy();
    expect(screen.getByText("Not in the party")).toBeTruthy();
    expect(ask).not.toHaveBeenCalled();
  });
  it("greys nobody when no answer was ever cached", () => {
    render(<PartyView data={data(false)} gameId="g" spoilers onSpoilers={() => {}} />);
    expect(screen.getAllByRole("link").every((a) => !a.className.includes("out"))).toBe(true);
  });
  it("merges the live answer over the roster and caches it", async () => {
    vi.mocked(ask).mockResolvedValue({ party: [{ id: "allegretto", name: "Allegretto", level: 20, hp: 30, hp_max: 60, exp: 9000 }] });
    render(<PartyView data={data(true)} gameId="g" spoilers onSpoilers={() => {}} />);
    await waitFor(() => expect(screen.getByText("Lv 20")).toBeTruthy());
    expect(screen.getByText("30/60 HP")).toBeTruthy();
    const cards = screen.getAllByRole("link");
    expect(cards[0].className).not.toContain("out");
    expect(cards[1].className).toContain("out");
    expect(localStorage.getItem("rcomp:v1:" + partyCacheKey("g"))).toContain("9000");
  });
  it("still lists the roster while the game does not answer", async () => {
    vi.mocked(ask).mockRejectedValue(new Error("down"));
    render(<PartyView data={data(true)} gameId="g" spoilers onSpoilers={() => {}} />);
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });
  it("falls back to the panel without a party block", () => {
    const d = data(false);
    d.pack!.party = undefined;
    render(<PartyView data={d} gameId="g" spoilers onSpoilers={() => {}} />);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});

describe("PartyDetail", () => {
  const state: GameData["state"] = { inventory: { items: { "1": 1 }, worn: { x: ["3"] } }, inventory_seen: { "4": 100 } };
  it("counts and links the wearable list by possession", () => {
    render(<PartyDetail data={data(false, state)} gameId="g" id="allegretto" spoilers />);
    expect(screen.getByText("3 of 3")).toBeTruthy();
    const link = screen.getByText("Knife").closest("a")!;
    expect(link.getAttribute("href")).toBe("/games/g/equipment?focus=1");
    expect(screen.queryByText("Sword")).toBeNull();
    expect(screen.getByText("3 of 3").closest("a")!.getAttribute("href")).toBe("/games/g/equipment?owner=Allegretto");
    expect(screen.getAllByLabelText("Held now")).toHaveLength(2);
    expect(screen.getAllByLabelText("Held before")).toHaveLength(1);
  });
  it("marks not found items and counts only found ones", () => {
    render(<PartyDetail data={data(false, { inventory: { items: {}, worn: {} } })} gameId="g" id="allegretto" spoilers />);
    expect(screen.getByText("0 of 3")).toBeTruthy();
    expect(screen.getAllByLabelText("Not held")).toHaveLength(3);
  });
  it("marks abilities on the graph and learned ones from the level", async () => {
    cacheSet(partyCacheKey("g"), { party: [{ id: "allegretto", name: "Allegretto", level: 10, exp: 1500 }] });
    const { container } = render(<PartyDetail data={data(false, state)} gameId="g" id="allegretto" spoilers />);
    expect(screen.getByText("Level 10")).toBeTruthy();
    expect(screen.getByText("1,500 EXP")).toBeTruthy();
    expect(container.querySelector('[data-testid="exp-now"]')).not.toBeNull();
    const marks = container.querySelectorAll("svg .mark");
    expect(marks).toHaveLength(2);
    expect(container.querySelectorAll("svg .mark.todo")).toHaveLength(1);
    expect(container.querySelector("svg .shape.light")).not.toBeNull();
    expect(container.querySelector("svg .shape.dark")).not.toBeNull();
    fireEvent.focus(marks[0]);
    expect(screen.getAllByText(/Spark, Light, level 5, Echoes: 2/).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Learned")).toHaveLength(1);
  });
  it("shows no current mark when the EXP is unknown", () => {
    const { container } = render(<PartyDetail data={data(false, state)} gameId="g" id="allegretto" spoilers />);
    expect(container.querySelector('[data-testid="exp-now"]')).toBeNull();
    expect(screen.getByText("EXP not known yet")).toBeTruthy();
  });
  it("translates the character name for display", () => {
    setPackStrings({ text: { Allegretto: "Allegretto (it)" } });
    render(<PartyDetail data={data(false, state)} gameId="g" id="allegretto" spoilers />);
    expect(screen.getByRole("heading", { name: "Allegretto (it)" })).toBeTruthy();
  });
});

describe("characters met so far", () => {
  const joined = (...ids: string[]): GameData["state"] => ({ milestones: Object.fromEntries(ids.map((id) => [`joined_${id}`, { done: true }])) });
  const withJoined = (state: GameData["state"] = {}) => {
    const d = data(false, state);
    for (const c of d.pack!.party!.characters) c.joined = `joined_${c.id}`;
    return d;
  };
  it("hides characters not met with spoilers off and remembers the ones met", () => {
    cacheSet(partyCacheKey("g"), { party: [{ id: "polka", name: "Polka" }] });
    render(<PartyView data={withJoined()} gameId="g" spoilers={false} onSpoilers={() => {}} />);
    const cards = screen.getAllByRole("link");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain("Polka");
    expect(localStorage.getItem("rcomp:v1:" + knownCacheKey("g"))).toContain("polka");
  });
  it("greys a member met before but out of the party now", () => {
    cacheSet(knownCacheKey("g"), ["allegretto"]);
    cacheSet(partyCacheKey("g"), { party: [{ id: "polka", name: "Polka" }] });
    render(<PartyView data={withJoined()} gameId="g" spoilers={false} onSpoilers={() => {}} />);
    const cards = screen.getAllByRole("link");
    expect(cards).toHaveLength(2);
    expect(cards[0].className).toContain("out");
  });
  it("counts a done joined milestone as met", () => {
    render(<PartyView data={withJoined(joined("allegretto"))} gameId="g" spoilers={false} onSpoilers={() => {}} />);
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Allegretto"]);
  });
  it("hides a character page and gear only an unmet character wears", () => {
    render(<PartyDetail data={withJoined(joined("allegretto"))} gameId="g" id="polka" spoilers={false} />);
    expect(screen.getByText("Character not found")).toBeTruthy();
    cleanup();
    render(<EquipmentView data={withJoined(joined("allegretto"))} gameId="g" spoilers={false} onSpoilers={() => {}} />);
    expect(screen.queryByText("Sword")).toBeNull();
    expect(screen.getAllByText("???")).toHaveLength(1);
    expect(screen.getByText("Staff")).toBeTruthy();
    expect(screen.queryByText(/Polka/)).toBeNull();
    expect(screen.getByText("All 4")).toBeTruthy();
  });
  it("keeps unmet gear as placeholders, named once held", () => {
    render(<EquipmentView data={withJoined({ inventory: { items: { "2": 1 }, worn: {} } })} gameId="g" spoilers={false} onSpoilers={() => {}} />);
    expect(screen.getAllByText("???")).toHaveLength(3);
    expect(screen.getByText("Sword")).toBeTruthy();
    expect(screen.getByText("Show spoilers")).toBeTruthy();
  });
  it("hides and greys character stats", () => {
    cacheSet(knownCacheKey("g"), ["allegretto", "polka"]);
    cacheSet(partyCacheKey("g"), { party: [{ id: "polka", name: "Polka" }] });
    const d = withJoined();
    d.catalogue.stats = [
      { id: "level_allegretto", title: "Allegretto level", character: "allegretto" },
      { id: "level_polka", title: "Polka level", character: "polka" },
      { id: "level_beat", title: "Beat level", character: "beat" },
    ];
    d.pack!.party!.characters.push({ id: "beat", name: "Beat", portrait: "p/b.webp", magic: [] });
    render(<StatsTab data={d} gameId="g" spoilers={false} onSpoilers={() => {}} />);
    expect(screen.queryByText("Beat level")).toBeNull();
    expect(screen.getByText("Allegretto level").closest(".stat")!.className).toContain("out");
    expect(screen.getByText("Polka level").closest(".stat")!.className).not.toContain("out");
    cleanup();
    render(<StatsTab data={d} gameId="g" spoilers onSpoilers={() => {}} />);
    expect(screen.getByText("Beat level")).toBeTruthy();
  });
});

describe("Equipment owner filter", () => {
  it("opens narrowed to the character of ?owner=", () => {
    render(<EquipmentView data={data(false)} gameId="g" spoilers onSpoilers={() => {}} ownerParam="Polka" />);
    expect(screen.queryByText("Knife")).toBeNull();
    expect(screen.getByText("Sword")).toBeTruthy();
    expect(screen.getByText("Staff")).toBeTruthy();
  });
  it("shows owner names translated but filters on the English key", () => {
    setPackStrings({ text: { Polka: "Polca" } });
    render(<EquipmentView data={data(false)} gameId="g" spoilers onSpoilers={() => {}} />);
    const sel = screen.getByLabelText("Character") as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => [o.value, o.textContent])).toContainEqual(["Polka", "Polca"]);
    fireEvent.change(sel, { target: { value: "Polka" } });
    expect(screen.queryByText("Knife")).toBeNull();
  });
});
