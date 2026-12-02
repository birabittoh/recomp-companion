import { cleanup, render } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import type { ChecklistPage, GameData } from "../src/types";
import { ChecklistView } from "../src/views/checklist";

// Flag 0 is set: the save holds item "a", which earns the best reward of the entry.
const page: ChecklistPage = {
  id: "quests",
  type: "checklist",
  held: { a: 0 },
  entries: [
    { id: "s1", title: "One", rewards: [{ title: "Ring", flag: 10, tier: 1, items: ["a"], link: { page: "gear", id: "7" } }] },
    { id: "s2", title: "Two", rewards: [{ title: "Cake", flag: 0, tier: 1, items: [] }] },
  ],
};
const data: GameData = {
  pack: { id: "g", title: "Game", pages: [page] },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: { flags: { first: 0, bits: "AQA=" } },
};

afterEach(cleanup);

describe("checklist standing", () => {
  it("colours the row's check and shows the legend with spoilers on", () => {
    const { container } = render(<ChecklistView data={data} gameId="g" page={page} spoilers={true} />);
    expect(container.querySelector(".item .check.s-best")).toBeTruthy();
    expect(container.querySelector(".legend")).toBeTruthy();
    expect(container.querySelector(".item .title .standing")).toBeNull();
  });
  it("hides the colour and the legend with spoilers off", () => {
    const { container } = render(<ChecklistView data={data} gameId="g" page={page} spoilers={false} />);
    expect(container.querySelector(".item .check[class*='s-']")).toBeNull();
    expect(container.querySelector(".legend")).toBeNull();
  });
  it("links a reward to the page entry it names", () => {
    const { container } = render(<ChecklistView data={data} gameId="g" page={page} spoilers={true} />);
    expect(container.querySelector(".equip-link")?.getAttribute("href")).toBe("/games/g/gear?focus=7");
  });
  it("flags the focused entry", () => {
    const { container } = render(<ChecklistView data={data} gameId="g" page={page} spoilers={false} focus="s2" />);
    expect(container.querySelector(".item.flash")?.getAttribute("data-focus")).toBe("s2");
  });
});
