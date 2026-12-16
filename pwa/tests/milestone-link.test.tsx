import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { MilestoneItem } from "../src/views/milestones";
import { milestoneProgress, type MilestoneView } from "../src/catalogue";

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

describe("a goal with steps", () => {
  const steps = (progress: number, done = false) => goal({ id: "medals", title: "Medals", total: 10, steps: [1, 4, 10], progress, done });
  it("runs its bar to the next step and marks the steps reached", () => {
    render(<MilestoneItem m={steps(5)} gameId="g" />);
    expect(screen.getByText("5/10")).toBeTruthy();
    expect([...document.querySelectorAll(".step.done")].map((e) => e.textContent)).toEqual(["1", "4"]);
  });
  it("counts to the first step it has not reached", () => {
    render(<MilestoneItem m={steps(2)} gameId="g" />);
    expect(screen.getByText("2/4")).toBeTruthy();
  });
  it("is whole when done", () => {
    render(<MilestoneItem m={steps(10, true)} gameId="g" />);
    expect(screen.getByText("10/10")).toBeTruthy();
    expect(document.querySelectorAll(".step.done").length).toBe(3);
  });
});

describe("a per_day goal", () => {
  it("shows the days counted, with no bar", () => {
    render(<MilestoneItem m={goal({ id: "played", title: "Played", per_day: true, progress: 3 })} gameId="g" />);
    expect(screen.getByText("Days: 3")).toBeTruthy();
    expect(document.querySelector(".bar")).toBeNull();
  });
  it("is left out of the totals", () => {
    const views = [goal({ id: "a", done: true }), goal({ id: "b", done: false }), goal({ id: "played", per_day: true, progress: 9 })];
    expect(milestoneProgress(views as MilestoneView[]).total).toBe(2);
  });
});
