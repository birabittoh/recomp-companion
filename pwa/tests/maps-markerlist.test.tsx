import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData } from "../src/types";

const files: Record<string, unknown[]> = {
  "a.json": [{ x: 10, y: 10, kind: "book", title: "Red book", links: [{ title: "Fire blade" }] }, { x: 20, y: 20, kind: "chest", title: "Herb" }],
  "b.json": [{ x: 30, y: 30, kind: "book", title: "Blue book" }],
};
let broken = false;
const data: GameData = {
  pack: {
    id: "list", title: "G",
    marker_kinds: [{ id: "book", label: "Books", one: "Book", spoiler: "kind", hidden: true }],
    maps: [
      { id: "a", title: "Town", group: "North", image: "a.png", width: 400, height: 400, markers_src: "a.json" },
      { id: "b", title: "Cave", group: "South", image: "b.png", width: 400, height: 400, markers_src: "b.json" },
    ],
  },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: {},
};
let game = 0;
const show = (spoilers = true) =>
  render(<MapsTab data={data} gameId={`g${++game}`} params={new URLSearchParams("map=a")} spoilers={spoilers} online />);
const openBooks = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Find markers" }));
  fireEvent.click(await within(screen.getByRole("dialog")).findByRole("button", { name: /Books/ }));
};
const rows = () => [...document.querySelectorAll(".sheet .marker-text")].map((e) => e.textContent);

beforeEach(() => {
  localStorage.clear();
  broken = false;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const name = String(url).split("/").pop()!.split("?")[0];
    return { ok: !(broken && name === "b.json"), status: 500, json: async () => files[name] };
  }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the list of a kind's markers", () => {
  it("has those of every map, and finds them by what they hold", async () => {
    show();
    await openBooks();
    await waitFor(() => expect(rows()).toEqual(["Red bookTown", "Blue bookCave"]));
    fireEvent.input(screen.getByRole("searchbox"), { target: { value: "fire" } });
    await waitFor(() => expect(rows()).toEqual(["Red bookTown"]));
  });

  it("opens the map of the one picked with its card, a hidden kind too, and again", async () => {
    show();
    for (let i = 0; i < 2; i++) {
      if (i) fireEvent.click(screen.getByRole("button", { name: "Find markers" }));
      else await openBooks();
      fireEvent.click(await screen.findByText("Blue book"));
      await waitFor(() => expect(document.querySelector(".map-card")?.textContent).toContain("Blue book"));
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(document.querySelector(".map-wrap")!);
      await waitFor(() => expect(document.querySelector(".map-card")).toBeNull());
    }
  });

  it("keeps names back with spoilers off", async () => {
    show(false);
    await openBooks();
    await waitFor(() => expect(rows()).toEqual(["BookTown", "BookCave"]));
  });

  it("says when a map is missing, and tries again", async () => {
    broken = true;
    show();
    await openBooks();
    await waitFor(() => expect(rows()).toEqual(["Red bookTown"]));
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(rows()).toHaveLength(2));
  });
});
