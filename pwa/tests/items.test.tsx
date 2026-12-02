import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { groupEntries, groupOwners, heldIds, isDone, matchesFilter, possession } from "../src/items";
import { resolveTiles } from "../src/home";
import type { ChecklistPage, GameData, ItemsPage } from "../src/types";
import { applyVariant } from "../src/variant";
import { parseAt } from "../src/viewport";
import { ItemsView } from "../src/views/items";

const gear: ItemsPage = {
  id: "gear",
  type: "items",
  title: "Gear",
  kinds: { chest: "Chest", quest: "Quest reward" },
  groups: [{ id: "weapon", title: "Weapons" }, { id: "armor", title: "Armor" }],
  entries: [
    {
      id: "1", title: "Knife", group: "weapon", owners: ["Ada"], order: 1,
      sources: [
        { kind: "chest", title: "Swamp", flag: 8, markers: [{ map_id: "m1", x: 10, y: 20 }, { map_id: "gone", x: 1, y: 1 }] },
        { kind: "quest", title: "Harbor", link: { page: "quests", id: "q1" } },
      ],
    },
    { id: "2", title: "Sword", group: "weapon", owners: ["Bo"], order: 2, sources: [{ kind: "shop", title: "Shop, Harbor" }] },
    { id: "3", title: "Coat", group: "armor", order: 3, variants: ["ps3"] },
  ],
};
const quests: ChecklistPage = { id: "quests", type: "checklist", title: "Quests", entries: [{ id: "q1", title: "Q", rewards: [] }] };
const data = (state: GameData["state"], variant: string | null = null): GameData => ({
  variant,
  pack: { id: "g", title: "G", pages: [gear, quests], maps: [{ id: "m1", image: "a.webp", width: 100, height: 100 }] },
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
    expect(groupEntries(gear.entries, "weapon", "Bo").map((e) => e.id)).toEqual(["2"]);
    expect(groupEntries(gear.entries, "weapon", null).map((e) => e.id)).toEqual(["1", "2"]);
    expect(groupOwners(gear.entries, "weapon")).toEqual(["Ada", "Bo"]);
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
    const items = (d: GameData) => (d.pack!.pages![0] as ItemsPage).entries;
    expect(items(applyVariant(data({}, "360"))).map((e) => e.id)).toEqual(["1", "2"]);
    expect(items(applyVariant(data({}, "ps3")))).toHaveLength(3);
  });
  it("adds a tile only when the page has entries", () => {
    expect(resolveTiles("g", null, data({})).map((t) => t.view)).toContain("gear");
    expect(resolveTiles("g", null, { ...data({}), pack: { id: "g", title: "G", pages: [{ ...gear, entries: [] }] } }).map((t) => t.view)).not.toContain("gear");
  });
});

describe("ItemsView", () => {
  const view = (d: GameData, spoilers = false) => {
    const v = applyVariant(d);
    return render(<ItemsView data={v} gameId="g" page={v.pack!.pages![0] as ItemsPage} spoilers={spoilers} />);
  };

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

  it("names source kinds from the page, links each marker to the map with at= and a linked source to its page", () => {
    view(data({ inventory: { items: { "1": 1 }, worn: {} }, flags: { first: 0, bits: "AAE=" } }, "360"), true);
    fireEvent.click(screen.getByText("Knife"));
    const maps = screen.getAllByText("Map") as HTMLAnchorElement[];
    expect(maps).toHaveLength(1);
    expect(maps[0].getAttribute("href")).toBe("/games/g/map?map=m1&at=10,20");
    expect((screen.getByText("Quests") as HTMLAnchorElement).getAttribute("href")).toBe("/games/g/quests?focus=q1");
    expect(screen.getByText("Chest")).toBeTruthy();
    expect(screen.getByText("Quest reward")).toBeTruthy();
    expect(screen.getByText("Already collected")).toBeTruthy();
  });

  it("filters by character", () => {
    view(data({ inventory: { items: {}, worn: {} } }, "360"));
    fireEvent.change(screen.getByLabelText("Character"), { target: { value: "Bo" } });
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
