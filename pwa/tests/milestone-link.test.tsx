import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { MilestoneItem } from "../src/views/milestones";

const goal = (extra: object = {}) => ({ id: "boss.1", title: "Defeat One", done: true, progress: 0, hidden: false, ...extra });

afterEach(cleanup);

describe("a goal's link", () => {
  it("opens the page entry it is about, named Details", () => {
    render(<MilestoneItem m={goal({ link: { page: "monsters", id: "1" } })} gameId="g" />);
    const a = screen.getByText("Details");
    expect(a.getAttribute("href")).toBe("/games/g/monsters?focus=1");
    expect(a.getAttribute("data-page-link")).toBe("monsters");
  });
  it("is left out while the goal's secret is hidden", () => {
    render(<MilestoneItem m={goal({ link: { page: "monsters", id: "1" }, hidden: true })} gameId="g" />);
    expect(screen.queryByText("Details")).toBeNull();
  });
});
