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
  it("reads the server quota shape (caps and usage)", () => {
    expect(capacityOf(shots, { max_auto: 6, max_manual: 4, auto_used: 2, manual_used: 1 })).toEqual({ auto: 6, manual: 4 });
  });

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

describe("new shots", () => {
  it("show up on their own without moving the view", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let listed = shots.slice();
    vi.stubGlobal("fetch", () => json({ ok: true, screenshots: listed, quota: {} }));
    render(<ShotsTab gameId="g" online />);
    fireEvent.click(await screen.findByRole("tab", { name: /Manual/ }));
    listed = [shot("a3", "auto", 4), ...listed];
    await vi.advanceTimersByTimeAsync(3_100);
    expect(screen.getByRole("tab", { name: /Manual/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: /Auto/ }));
    expect(await screen.findByRole("button", { name: "cap a3" })).toBeTruthy();
    vi.useRealTimers();
  });
});

describe("Take screenshot", () => {
  const withRequests = (answer: (n: number) => Response, post: Response | null = null) => {
    let polls = 0;
    let listed = shots.slice();
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}${init?.body ? " " + init.body : ""}`);
      if (url.endsWith("/requests")) return Promise.resolve(post ?? new Response(JSON.stringify({ ok: true, id: "r1" }), { status: 200 }));
      if (url.includes("/requests/")) {
        const r = answer(++polls);
        if (polls >= 2) listed = [{ ...shot("n1", "manual", 9), variant: "no_ui" }, ...shots];
        return Promise.resolve(r);
      }
      return json({ ok: true, screenshots: listed, quota: { auto_left: 10, manual_left: 10 } });
    });
  };
  const done = (n: number) =>
    new Response(JSON.stringify(n < 2 ? { ok: true, status: "sent" } : { ok: true, status: "done", data: {} }), { status: 200 });

  it("asks the game with the chosen variant, then refreshes the gallery and tags No UI", async () => {
    withRequests(done);
    render(<ShotsTab gameId="g" variants={[{ id: "full", label: "Full" }, { id: "no_ui", label: "No UI" }]} pollMs={1} />);
    await screen.findByTestId("quota");
    fireEvent.change(screen.getByLabelText("Screenshot variant"), { target: { value: "no_ui" } });
    fireEvent.click(screen.getByRole("button", { name: "Take screenshot" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith('POST /api/v1/games/g/requests {"type":"screenshot","params":{"variant":"no_ui"}}'))).toBe(true));
    // new manual shot appears and its tab is selected
    expect(await screen.findByRole("button", { name: "cap n1" })).toBeTruthy();
    expect(document.querySelector("em.badge")?.textContent).toBe("No UI");
  });

  it("hides the picker without variants and defaults to full", async () => {
    withRequests(done);
    render(<ShotsTab gameId="g" pollMs={1} />);
    await screen.findByTestId("quota");
    expect(screen.queryByLabelText("Screenshot variant")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Take screenshot" }));
    await waitFor(() => expect(calls.some((c) => c.includes('"variant":"full"'))).toBe(true));
  });

  it("explains when the game is offline", async () => {
    withRequests(done, new Response(JSON.stringify({ ok: false, error: "offline" }), { status: 409 }));
    render(<ShotsTab gameId="g" pollMs={1} />);
    await screen.findByTestId("quota");
    fireEvent.click(screen.getByRole("button", { name: "Take screenshot" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/not online/);
  });

  it("disables the button while the game is offline", async () => {
    withRequests(done);
    render(<ShotsTab gameId="g" online={false} />);
    await screen.findByTestId("quota");
    expect((screen.getByRole("button", { name: "Take screenshot" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("UI layer", () => {
  const layered: Shot = { ...shot("u1", "manual", 5), has_ui: true, ui_url: "/api/v1/screenshots/u1/raw?layer=ui" };
  const fetched: string[] = [];
  beforeEach(() => {
    fetched.length = 0;
    vi.stubGlobal("fetch", (url: string) => {
      fetched.push(url);
      if (url.includes("/raw")) return Promise.resolve(new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 }));
      return json({ ok: true, screenshots: [layered, ...shots], quota: { auto_left: 10, manual_left: 11 } });
    });
  });

  it("stacks the layer and toggles it only for shots that have one", async () => {
    render(<ShotsTab gameId="g" />);
    fireEvent.click(await screen.findByRole("tab", { name: /Manual/ }));
    fireEvent.click(await screen.findByRole("button", { name: "cap u1" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("img.ui-layer")?.getAttribute("src")).toBe(layered.ui_url);
    fireEvent.click(screen.getByRole("button", { name: "Hide UI" }));
    expect(dialog.querySelector("img.ui-layer")).toBeNull();
    expect(screen.getByRole("button", { name: "Show UI" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "cap m1" }));
    expect(screen.queryByRole("button", { name: /UI$/ })).toBeNull();
  });

  it("saves the composite with the UI shown and the base image with it hidden", async () => {
    const drawn: number[] = [];
    vi.stubGlobal("createImageBitmap", () => Promise.resolve({ width: 960, height: 540 }));
    const ctx = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: (_i: unknown, x: number) => drawn.push(x),
    } as unknown as CanvasRenderingContext2D);
    const enc = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => cb(new Blob(["c"], { type: "image/jpeg" })));
    const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      render(<ShotsTab gameId="g" />);
      fireEvent.click(await screen.findByRole("tab", { name: /Manual/ }));
      fireEvent.click(await screen.findByRole("button", { name: "cap u1" }));
      fireEvent.click(screen.getByRole("button", { name: "Save image" }));
      await waitFor(() => expect(drawn).toEqual([0, 0]));
      expect(fetched).toContain(layered.url);
      expect(fetched).toContain(layered.ui_url);
      expect(enc).toHaveBeenCalled();

      fetched.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "Hide UI" }));
      fireEvent.click(screen.getByRole("button", { name: "Save image" }));
      await waitFor(() => expect(fetched).toEqual([layered.url]));
      expect(drawn).toEqual([0, 0]);
    } finally {
      ctx.mockRestore();
      enc.mockRestore();
      url.mockRestore();
      click.mockRestore();
    }
  });
});

describe("album tab", () => {
  const data = (inPhotos: boolean) =>
    ({ pack: { album: { in_photos: inPhotos } }, state: { album: [] } }) as unknown as import("../src/types").GameData;
  it("shows only when the pack puts the album in the photos view", async () => {
    const { unmount } = render(<ShotsTab gameId="g" data={data(false)} />);
    await screen.findByTestId("quota");
    expect(screen.queryByRole("tab", { name: /Album/ })).toBeNull();
    unmount();
    render(<ShotsTab gameId="g" data={data(true)} />);
    expect(await screen.findByRole("tab", { name: /Album/ })).toBeTruthy();
  });
});
