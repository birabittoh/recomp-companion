import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { brand } from "../src/brand";
import { extension } from "../src/ext";
import type { GameSummary, User } from "../src/types";
import { GuestSettingsView, SettingsView } from "../src/views/settings";

const user: User = { id: "u1", name: "Player", settings: { spoilers: false } };

let eraseStatus: number;
let replies: Record<string, unknown>;
let calls: { method: string; url: string }[];

beforeEach(() => {
  localStorage.clear();
  eraseStatus = 200;
  replies = {};
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (method === "DELETE" && url.endsWith("/api/v1/me/progress")) {
      if (eraseStatus !== 200) {
        return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: eraseStatus });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    for (const [end, body] of Object.entries(replies)) if (url.endsWith(end)) return new Response(JSON.stringify({ ok: true, ...(body as object) }), { status: 200 });
    if (url.endsWith("/api/v1/devices")) return new Response(JSON.stringify({ ok: true, devices: [] }), { status: 200 });
    if (url.endsWith("/api/v1/saves")) return new Response(JSON.stringify({ ok: true, games: [] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSettings(onLoggedOut = vi.fn(), onProgressErased = vi.fn(), games: GameSummary[] = []) {
  render(
    <SettingsView
      user={user}
      games={games}
      onLoggedOut={onLoggedOut}
      onSetting={vi.fn()}
      onProgressErased={onProgressErased}
    />,
  );
  return { onLoggedOut, onProgressErased };
}

describe("stored progress", () => {
  it("erases the account's progress only after confirming", async () => {
    const { onLoggedOut, onProgressErased } = renderSettings();
    const start = await screen.findByRole("button", { name: "Erase progress" });

    fireEvent.click(start);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(onProgressErased).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Erase progress" }));
    fireEvent.click(screen.getByRole("button", { name: "Erase" }));
    await waitFor(() => expect(onProgressErased).toHaveBeenCalledTimes(1));
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/v1/me/progress" });
    expect(onLoggedOut).not.toHaveBeenCalled();
    expect(screen.getByText("Progress erased. It will be synced again the next time you open the game.")).toBeTruthy();
  });

  it("reports a failed erase", async () => {
    eraseStatus = 500;
    const { onLoggedOut, onProgressErased } = renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Erase progress" }));
    fireEvent.click(screen.getByRole("button", { name: "Erase" }));
    await waitFor(() => expect(screen.getByText("Could not erase your progress.")).toBeTruthy());
    expect(onProgressErased).not.toHaveBeenCalled();
    expect(onLoggedOut).not.toHaveBeenCalled();
    expect(screen.queryByText("Progress erased. It will be synced again the next time you open the game.")).toBeNull();
  });

  it("logs out when the session is gone", async () => {
    eraseStatus = 401;
    const { onLoggedOut, onProgressErased } = renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Erase progress" }));
    fireEvent.click(screen.getByRole("button", { name: "Erase" }));
    await waitFor(() => expect(onLoggedOut).toHaveBeenCalledTimes(1));
    expect(onProgressErased).not.toHaveBeenCalled();
    expect(screen.queryByText("Progress erased. It will be synced again the next time you open the game.")).toBeNull();
  });
});

describe("versions", () => {
  it("shows each device's game version and the deployed commits", async () => {
    replies = {
      "/api/v1/devices": { devices: [{ id: "d1", name: "PC", game_id: "g", game_title: "Game", platform: "win-amd64", game_version: "1.4.1" }] },
      "/api/v1/config": { build: { app: "0123abc", module: "4567def" } },
    };
    renderSettings();
    expect(await screen.findByText("Game · Game version 1.4.1 · win-amd64")).toBeTruthy();
    expect(await screen.findByText("Companion 0123abc · Shared module 4567def")).toBeTruthy();
  });
});

describe("cloud saves", () => {
  const save = (rev: number, kind = "save") => ({ rev, hash: "", size: 1, saved_at: 1_700_000_000, created_at: 1, device_name: "PC", kind, parent: 0 });

  it("lists a game's slots apart, each with its own older saves", async () => {
    replies = {
      "/api/v1/saves": { games: [
        { game_id: "g", game_title: "Game", slot: 0, slots: 10, head: 1, holder: null, saves: [save(1)] },
        { game_id: "g", game_title: "Game", slot: 2, slots: 10, head: 3, holder: null, saves: [save(3), save(2)] },
      ] },
    };
    renderSettings();
    expect(await screen.findByText("Slot 1")).toBeTruthy();
    expect(screen.getByText("Slot 3")).toBeTruthy();
    expect(screen.queryByText("Every device loads it when the game starts.")).toBeNull();
    expect(document.querySelectorAll("img.save-preview")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Older saves (1)" }));
    expect(screen.getAllByText("Restore")).toHaveLength(1);
    expect(screen.getByText("A restored save becomes the current one: each device puts it in this slot.")).toBeTruthy();
  });
});

describe("cloud save pictures", () => {
  it("shows the picture of each save, and nothing for one that has none", async () => {
    const s = (rev: number, hash: string) => ({ rev, hash, size: 1, saved_at: 1_700_000_000, created_at: 1, device_name: "PC", kind: "save", parent: 0 });
    replies = { "/api/v1/saves": { games: [{ game_id: "g", game_title: "Game", slot: 0, slots: 10, preview: true, head: 2, holder: null, saves: [s(2, "bb"), s(1, "aa")] }] } };
    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Older saves (1)" }));
    const pics = () => [...document.querySelectorAll("img.save-preview")];
    expect(pics().map((i) => i.getAttribute("src"))).toEqual(["/api/v1/saves/g/2/preview?v=bb", "/api/v1/saves/g/1/preview?v=aa"]);
    fireEvent.error(pics()[1]);
    await waitFor(() => expect(pics()).toHaveLength(1));
  });
});

describe("instead of pairing", () => {
  const id = brand.default_game_id;
  beforeEach(() => {
    brand.default_game_id = "g";
    extension.unpaired = ({ gameId }) => <p>Open a save of {gameId}</p>;
  });
  afterEach(() => {
    brand.default_game_id = id;
    delete extension.unpaired;
  });

  it("offers the game's own way to an account with no device and no progress", async () => {
    renderSettings();
    expect(await screen.findByText("Open a save of g")).toBeTruthy();
  });

  it("does not once a device is paired, or while the server keeps progress", async () => {
    renderSettings(undefined, undefined, [{ game_id: "g", title: "Game" }]);
    await screen.findByText("Enter a pairing code");
    expect(screen.queryByText("Open a save of g")).toBeNull();
    cleanup();
    replies = { "/api/v1/devices": { devices: [{ id: "d1", name: "PC", game_id: "g" }] } };
    renderSettings();
    await screen.findByText("PC");
    expect(screen.queryByText("Open a save of g")).toBeNull();
  });

  it("offers it to a guest", () => {
    render(<GuestSettingsView user={{ ...user, id: "guest" }} games={[]} onLeave={vi.fn()} onSetting={vi.fn()} />);
    expect(screen.getByText("Open a save of g")).toBeTruthy();
  });
});
