import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { groupEntries, groupOwners, heldIds, isDone, matchesFilter, possession } from "../src/equipment";
import { resolveTiles } from "../src/home";
import type { Equipment, GameData } from "../src/types";
import { applyVariant } from "../src/variant";
import { parseAt } from "../src/viewport";
import { EquipmentView } from "../src/views/equipment";

const equipment: Equipment = {
  groups: [{ id: "weapon", title: "Weapons" }, { id: "armor", title: "Armor" }],
  entries: [
    {
      id: "1", title: "Knife", group: "weapon", owners: ["Allegretto"], order: 1,
      sources: [
        { kind: "chest", title: "Swamp", flag: 8, markers: [{ map_id: "m1", x: 10, y: 20 }, { map_id: "gone", x: 1, y: 1 }] },
        { kind: "session", title: "Marcato", challenge: "session_01" },
      ],
    },
    { id: "2", title: "Sword", group: "weapon", owners: ["Polka"], order: 2, sources: [{ kind: "shop", title: "Shop, Ritardando" }] },
    { id: "3", title: "Coat", group: "armor", order: 3, variants: ["ps3"] },
  ],
};
const data = (state: GameData["state"], variant: string | null = null): GameData => ({
  variant,
  pack: { id: "g", title: "G", equipment, maps: [{ id: "m1", image: "a.webp", width: 100, height: 100 }] },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state,
});

afterEach(cleanup);

describe("possession", () => {
  it("is held for loose or worn items, seen for past ones, none otherwise", () => {
    const held = heldIds({ inventory: { items: { "1": 2 }, worn: { "1": ["5", "0", ""] } } });
    expect([...held!].sort()).toEqual(["1", "5"]);
    expect(possession("5", held, { "7": 1 })).toBe("held");
    expect(possession("7", held, { "7": 1 })).toBe("seen");
    expect(possession("9", held, { "7": 1 })).toBe("none");
    expect(isDone("seen")).toBe(true);
    expect(matchesFilter("seen", "left")).toBe(false);
    expect(matchesFilter("none", "left")).toBe(true);
    expect(matchesFilter("unknown", "left")).toBe(true);
  });
  it("is unknown, never none, without an inventory", () => {
    expect(heldIds({})).toBeUndefined();
    expect(possession("1", undefined, undefined)).toBe("unknown");
    expect(possession("1", undefined, { "1": 5 })).toBe("seen");
  });
  it("narrows a group by character and lists its owners", () => {
    expect(groupEntries(equipment.entries, "weapon", "Polka").map((e) => e.id)).toEqual(["2"]);
    expect(groupEntries(equipment.entries, "weapon", null).map((e) => e.id)).toEqual(["1", "2"]);
    expect(groupOwners(equipment.entries, "weapon")).toEqual(["Allegretto", "Polka"]);
  });
});

describe("map link", () => {
  it("parses at=x,y", () => {
    expect(parseAt("762,324")).toEqual({ x: 762, y: 324 });
    expect(parseAt("1.5,-2")).toEqual({ x: 1.5, y: -2 });
    expect(parseAt("a,b")).toBeNull();
    expect(parseAt(null)).toBeNull();
  });
});

describe("variant and home", () => {
  it("drops entries for other variants", () => {
    expect(applyVariant(data({}, "360")).pack!.equipment!.entries.map((e) => e.id)).toEqual(["1", "2"]);
    expect(applyVariant(data({}, "ps3")).pack!.equipment!.entries).toHaveLength(3);
  });
  it("adds a tile only when the pack has equipment", () => {
    expect(resolveTiles("g", null, data({})).map((t) => t.view)).toContain("equipment");
    expect(resolveTiles("g", null, { ...data({}), pack: { id: "g", title: "G" } }).map((t) => t.view)).not.toContain("equipment");
  });
});

describe("EquipmentView", () => {
  const view = (d: GameData, spoilers = false) => render(<EquipmentView data={applyVariant(d)} gameId="g" spoilers={spoilers} onSpoilers={() => {}} />);

  it("ticks held now and seen before, and filters by done and left", () => {
    view(data({ inventory: { items: { "1": 3 }, worn: {} }, inventory_seen: { "1": 5, "2": 5 } }, "360"));
    expect(screen.getByLabelText("Held now")).toBeTruthy();
    expect(screen.getByLabelText("Held before")).toBeTruthy();
    expect(screen.getByText("Done 2")).toBeTruthy();
    fireEvent.click(screen.getByText("Left 0"));
    expect(screen.getByText("Nothing here.")).toBeTruthy();
  });

  it("shows unknown, not missing, when the game reports no inventory", () => {
    view(data({}, "360"));
    expect(screen.getAllByLabelText("Not reported by the game")).toHaveLength(2);
    expect(screen.queryByLabelText("Not held")).toBeNull();
  });

  it("hides the sources of an undone row unless spoilers are on", () => {
    const d = data({ inventory: { items: {}, worn: {} } }, "360");
    const { unmount } = view(d);
    fireEvent.click(screen.getByText("Knife"));
    expect(screen.getByText("Turn on spoilers to see where to find it")).toBeTruthy();
    expect(screen.queryByText("Swamp")).toBeNull();
    unmount();
    view(d, true);
    fireEvent.click(screen.getByText("Knife"));
    expect(screen.getByText("Swamp")).toBeTruthy();
  });

  it("links each marker to the map with at= and sessions to challenges", () => {
    view(data({ inventory: { items: { "1": 1 }, worn: {} }, flags: { first: 0, bits: "AAE=" } }, "360"), true);
    fireEvent.click(screen.getByText("Knife"));
    const maps = screen.getAllByText("Map") as HTMLAnchorElement[];
    expect(maps).toHaveLength(1);
    expect(maps[0].getAttribute("href")).toBe("/games/g/map?map=m1&at=10,20");
    expect((screen.getByText("Challenges") as HTMLAnchorElement).getAttribute("href")).toBe("/games/g/challenges?focus=session_01");
    expect(screen.getByText("Already collected")).toBeTruthy();
  });

  it("filters by character", () => {
    view(data({ inventory: { items: {}, worn: {} } }, "360"));
    fireEvent.change(screen.getByLabelText("Character"), { target: { value: "Polka" } });
    expect(screen.queryByText("Knife")).toBeNull();
    expect(screen.getByText("Sword")).toBeTruthy();
  });

  it("switches group tabs with counts", () => {
    view(data({ inventory: { items: { "3": 1 }, worn: {} } }, "ps3"));
    expect(screen.getByText("Armor 1/1")).toBeTruthy();
    fireEvent.click(screen.getByText("Armor 1/1"));
    expect(screen.getByText("Coat")).toBeTruthy();
  });
});
