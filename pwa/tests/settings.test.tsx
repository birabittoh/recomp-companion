import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "../src/types";
import { SettingsView } from "../src/views/settings";

const user: User = { id: "u1", name: "Player", settings: { spoilers: false } };

let eraseStatus: number;
let calls: { method: string; url: string }[];

beforeEach(() => {
  localStorage.clear();
  eraseStatus = 200;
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
    if (url.endsWith("/api/v1/devices")) return new Response(JSON.stringify({ ok: true, devices: [] }), { status: 200 });
    if (url.endsWith("/api/v1/saves")) return new Response(JSON.stringify({ ok: true, games: [] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSettings(onLoggedOut = vi.fn(), onProgressErased = vi.fn()) {
  render(
    <SettingsView
      user={user}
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
