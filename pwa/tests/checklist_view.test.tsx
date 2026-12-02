import { cleanup, render } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import type { GameData } from "../src/types";
import { ChallengesView } from "../src/views/challenges";

// Flag 0 is set: the save holds item "a", which earns the best reward of the session.
const data: GameData = {
  pack: {
    id: "g",
    title: "Game",
    challenges: {
      held: { a: 0 },
      entries: [{ id: "s1", title: "One", rewards: [{ title: "Ring", flag: 10, tier: 1, items: ["a"] }] }],
    },
  },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: { flags: { first: 0, bits: "AQA=" } },
};

afterEach(cleanup);

describe("session standing", () => {
  it("colours the row's check and shows the legend with spoilers on", () => {
    const { container } = render(<ChallengesView data={data} gameId="g" spoilers={true} />);
    expect(container.querySelector(".item .check.s-best")).toBeTruthy();
    expect(container.querySelector(".legend")).toBeTruthy();
    expect(container.querySelector(".item .title .standing")).toBeNull();
  });
  it("hides the colour and the legend with spoilers off", () => {
    const { container } = render(<ChallengesView data={data} gameId="g" spoilers={false} />);
    expect(container.querySelector(".item .check[class*='s-']")).toBeNull();
    expect(container.querySelector(".legend")).toBeNull();
  });
});
