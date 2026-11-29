import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PairView } from "../src/views/pair";

const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

let routes: Record<string, () => Promise<Response>>;
const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    calls.push(key);
    const h = routes[key];
    return h ? h() : json(404, { ok: false, error: "not_found" });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const params = (q: string) => new URLSearchParams(q);

describe("PairView", () => {
  it("asks to log in first and keeps the code in next", async () => {
    routes = {
      "GET /api/v1/me": () => json(401, { ok: false, error: "unauthorized" }),
      "GET /api/v1/config": () => json(200, { ok: true, discord_enabled: true, dev_login: false }),
    };
    render(<PairView params={params("code=abcd-2345")} />);
    const link = await screen.findByRole("link", { name: /log in with discord/i });
    expect(link.getAttribute("href")).toBe("/auth/discord/login?next=" + encodeURIComponent("/pair?code=ABCD2345"));
  });

  it("confirms, claims and shows the success screen", async () => {
    routes = {
      "GET /api/v1/me": () => json(200, { ok: true, user: { id: "u", name: "P" } }),
      "GET /api/v1/pair/ABCD2345": () =>
        json(200, { ok: true, device_name: "DESKTOP-ABC", game_title: "Lumen Quest", game_id: "lumenquest" }),
      "POST /api/v1/pair/claim": () => json(200, { ok: true }),
    };
    render(<PairView params={params("code=ABCD2345")} />);
    expect(await screen.findByText(/Pair DESKTOP-ABC for Lumen Quest\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(await screen.findByText("Paired")).toBeTruthy();
    expect(screen.getByText(/Look at your game/)).toBeTruthy();
    expect(calls).toContain("POST /api/v1/pair/claim");
  });

  it("explains an expired code", async () => {
    routes = {
      "GET /api/v1/me": () => json(200, { ok: true, user: { id: "u", name: "P" } }),
      "GET /api/v1/pair/ABCD2345": () => json(404, { ok: false, error: "not_found" }),
    };
    render(<PairView params={params("code=ABCD2345")} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not valid any more/));
  });

  it("offers manual entry without a code", () => {
    routes = {};
    render(<PairView params={params("")} />);
    expect(screen.getByLabelText("Pairing code")).toBeTruthy();
  });
});
