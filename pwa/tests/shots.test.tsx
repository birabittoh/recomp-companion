import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capacityOf, ShotsTab } from "../src/views/shots";
import type { Shot } from "../src/types";

const shot = (id: string, kind: "auto" | "manual", at: number): Shot => ({
  id, kind, caption: `cap ${id}`, taken_at: at, width: 960, height: 540, bytes: 50000, url: `/api/v1/screenshots/${id}/raw`,
});
const shots = [shot("a1", "auto", 3), shot("a2", "auto", 2), shot("m1", "manual", 1)];
const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b), { status: 200 }));
const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (init?.method === "DELETE") return json({ ok: true });
    return json({ ok: true, screenshots: shots, quota: { auto_left: 10, manual_left: 11 } });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShotsTab", () => {
  it("derives capacity from the server quota", () => {
    expect(capacityOf(shots, { auto_left: 10, manual_left: 11 })).toEqual({ auto: 12, manual: 12 });
    expect(capacityOf(shots)).toEqual({ auto: 12, manual: 12 });
  });

  it("shows the remaining quota per tab", async () => {
    render(<ShotsTab gameId="g" />);
    expect((await screen.findByTestId("quota")).textContent).toMatch(/Auto: 10 left of 12/);
    fireEvent.click(screen.getByRole("tab", { name: /Manual/ }));
    expect(screen.getByTestId("quota").textContent).toMatch(/Manual: 11 left of 12/);
  });

  it("deletes from the lightbox and frees a slot", async () => {
    render(<ShotsTab gameId="g" />);
    fireEvent.click(await screen.findByRole("button", { name: "cap a1" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete screenshot" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/v1/screenshots/a1"));
    await waitFor(() => expect(screen.getByTestId("quota").textContent).toMatch(/Auto: 11 left of 12/));
    expect(screen.queryByRole("button", { name: "cap a1" })).toBeNull();
  });
});
