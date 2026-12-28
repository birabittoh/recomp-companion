import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MapsTab } from "../src/views/maps";
import type { GameData, Marker } from "../src/types";

const read = { blob: "save", at: 0 };
const markers: Marker[] = [
  { x: 10, y: 10, kind: "npc", title: "Early", during: [[1, 3]] },
  { x: 20, y: 20, kind: "npc", title: "Late", during: [[5, 9]] },
  { x: 30, y: 30, kind: "npc", title: "Moved", during: [[5, 9]], timeline_only: true },
  { x: 40, y: 40, kind: "npc", title: "Always" },
];
const data = (value?: number, list = markers): GameData => ({
  pack: {
    id: "g", title: "G", maps: [{ id: "town", title: "Town", image: "a.png", width: 400, height: 400, markers: list }],
    timeline: { read, stops: [{ value: 1, label: "One" }, { value: 2, label: "Two" }, { value: 5, label: "Five", detail: "Battle" }] },
  },
  catalogue: { categories: [], milestones: [], stats: [], achievements: [] },
  state: value === undefined ? {} : { blobs: { save: { hash: `h${value}`, size: 1, updated_at: 0, bytes: Uint8Array.of(value) } } },
});
const show = (value?: number, spoilers = true) =>
  render(<MapsTab data={data(value)} gameId="g" params={new URLSearchParams("map=town")} spoilers={spoilers} online />);
const shown = () => ["Early", "Late", "Moved", "Always"].filter((n) => screen.queryByRole("button", { name: n }));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("map timeline", () => {
  it("says when a marker is there, spoilers or not", async () => {
    const ghost: Marker = { x: 50, y: 50, kind: "npc", title: "Ghost", detail: "Gives a ring", when: "Only at night" };
    render(<MapsTab data={data(3, [ghost])} gameId="g" params={new URLSearchParams("map=town")} spoilers={false} online />);
    fireEvent.click(screen.getByRole("button", { name: "Ghost" }));
    expect(await screen.findByText("Only at night")).toBeTruthy();
    expect(screen.queryByText("Gives a ring")).toBeNull();
  });

  it("shows every marker but the timeline's own while it is in", () => {
    show(3);
    expect(shown()).toEqual(["Early", "Late", "Always"]);
  });

  it("starts at the save's point and steps through the game", async () => {
    show(3);
    fireEvent.click(screen.getByRole("button", { name: "Timeline" }));
    // Nothing here changes at Two: the slider skips it.
    expect(await screen.findByText("One")).toBeTruthy();
    expect(shown()).toEqual(["Early", "Always"]);
    expect((screen.getByRole("button", { name: "Now" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.getByText("Five")).toBeTruthy();
    expect(screen.getByText("Battle")).toBeTruthy();
    expect(shown()).toEqual(["Late", "Moved", "Always"]);
    fireEvent.click(screen.getByRole("button", { name: "Now" }));
    expect(shown()).toEqual(["Early", "Always"]);
  });

  it("goes no further than the save without spoilers", async () => {
    show(3, false);
    fireEvent.click(screen.getByRole("button", { name: "Timeline" }));
    await screen.findByText("One");
    await waitFor(() => expect((screen.getByRole("button", { name: "Later" }) as HTMLButtonElement).disabled).toBe(true));
  });

  it("is not offered on a map where nothing changes", async () => {
    render(<MapsTab data={data(3, [markers[3]])} gameId="g" params={new URLSearchParams("map=town")} spoilers online />);
    await screen.findByRole("button", { name: "Always" });
    expect(screen.queryByRole("button", { name: "Timeline" })).toBeNull();
  });

  it("keeps the save's flags on a map where nothing changes, with the slider in", async () => {
    show(3);
    fireEvent.click(screen.getByRole("button", { name: "Timeline" }));
    await screen.findByText("One");
    cleanup();
    const chest: Marker = { x: 50, y: 50, kind: "chest", title: "Chest", flag: 2 };
    const d = data(3, [chest]);
    d.state.flags = { first: 0, bits: btoa(String.fromCharCode(4)) };
    render(<MapsTab data={d} gameId="g" params={new URLSearchParams("map=town")} spoilers online />);
    const b = await screen.findByRole("button", { name: "Chest" });
    expect(b.classList.contains("opened")).toBe(true);
  });

  it("shows what the save opened at any point of the timeline", async () => {
    const chest: Marker = { x: 50, y: 50, kind: "chest", title: "Chest", flag: 2 };
    const d = data(3, [...markers, chest]);
    d.state.flags = { first: 0, bits: btoa(String.fromCharCode(4)) };
    render(<MapsTab data={d} gameId="g" params={new URLSearchParams("map=town")} spoilers online />);
    fireEvent.click(await screen.findByRole("button", { name: "Timeline" }));
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.getByText("Five")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Chest" }).classList.contains("opened")).toBe(true);
  });

  it("starts at the beginning without a save", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Timeline" }));
    expect(screen.getByText("One")).toBeTruthy();
    expect(shown()).toEqual(["Early", "Always"]);
  });
});
