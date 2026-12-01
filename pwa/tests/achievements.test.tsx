import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import type { Achievement, GameData } from "../src/types";
import { AchievementsTab } from "../src/views/achievements";

const data = (achievements: Achievement[]): GameData => ({
  pack: { id: "g", title: "G" },
  catalogue: { categories: [], milestones: [], stats: [], achievements },
  state: {},
});
const show = (list: Achievement[]) => render(<AchievementsTab data={data(list)} gameId="g" spoilers onSpoilers={() => {}} />);

afterEach(cleanup);

describe("secret badge", () => {
  it("marks the secret ones among others", () => {
    show([{ id: "a", title: "A", secret: true }, { id: "b", title: "B" }]);
    expect(screen.getAllByText("Secret")).toHaveLength(1);
  });
  it("is left out when every achievement is secret", () => {
    show([{ id: "a", title: "A", secret: true }, { id: "b", title: "B", secret: true }]);
    expect(screen.queryByText("Secret")).toBeNull();
  });
});
