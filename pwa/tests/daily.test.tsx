import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breakdownRows, busiestGroup, groupsOf, splitKey, statTotal, tierBar, tierOf } from "../src/breakdown";
import { Breakdown, TierProgress } from "../src/breakdown-ui";
import { deltaParts, formatClock, formatDay } from "../src/format";
import { saveImage, shotFilename, withDownload } from "../src/save";
import { TimelineView, dayNeighbours } from "../src/views/timeline";
import type { GameData, Stat, Timeline } from "../src/types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("dates", () => {
  it("formats a calendar day identically in any time zone", () => {
    const orig = process.env.TZ;
    for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC", "Europe/Rome"]) {
      process.env.TZ = tz;
      expect(formatDay("2026-11-24", "en-US")).toBe("November 24, 2026");
      expect(formatDay("2026-01-01", "en-GB")).toBe("1 January 2026");
    }
    process.env.TZ = orig;
  });
  it("localises the month name", () => {
    expect(formatDay("2026-11-24", "it-IT")).toBe("24 novembre 2026");
  });
  it("shows event times in the requested zone", () => {
    const t = Date.UTC(2026, 10, 24, 22, 29) / 1000;
    expect(formatClock(t, "en-GB", "UTC")).toBe("22:29");
    expect(formatClock(t, "en-GB", "Asia/Tokyo")).toBe("07:29");
  });
  it("finds neighbouring days (newest first list)", () => {
    const days = [{ date: "2026-11-25", events: 1 }, { date: "2026-11-24", events: 2 }, { date: "2026-11-20", events: 1 }];
    expect(dayNeighbours(days, "2026-11-24")).toEqual({ older: days[2], newer: days[0] });
    expect(dayNeighbours(days, "2026-11-25").newer).toBeUndefined();
    expect(dayNeighbours(days, "2026-11-20").older).toBeUndefined();
  });
});

describe("delta formatting", () => {
  it("uses minutes for seconds", () => {
    expect(deltaParts(3900, "seconds")).toEqual({ num: "+65", unit: "minutes" });
    expect(deltaParts(60, "seconds")).toEqual({ num: "+1", unit: "minute" });
    expect(deltaParts(30, "seconds")).toEqual({ num: "+30", unit: "seconds" });
    expect(deltaParts(40 * 3600, "seconds").unit).toBe("");
  });
  it("handles counts, distance and percent", () => {
    expect(deltaParts(1234, "count")).toEqual({ num: "+1,234", unit: "" });
    expect(deltaParts(5400, "distance")).toEqual({ num: "+5.4", unit: "km" });
    expect(deltaParts(12.34, "percent")).toEqual({ num: "+12.3", unit: "%" });
  });
});

describe("tiers", () => {
  const tiers = [10, 50, 100, 250, 500];
  it("finds the surrounding thresholds", () => {
    expect(tierOf(tiers, 312)).toEqual({ prev: 250, next: 500, value: 312 });
    expect(tierOf(tiers, 5)).toEqual({ prev: 0, next: 10, value: 5 });
    expect(tierOf(tiers, 500)).toEqual({ prev: 500, next: null, value: 500 });
    expect(tierOf([], 5)).toBeUndefined();
  });
  it("splits the bar into earlier progress, today's gain and the rest", () => {
    const b = tierBar({ prev: 250, next: 500, value: 312 }, 12);
    expect(b.base).toBeCloseTo(0.2);
    expect(b.gain).toBeCloseTo(0.048);
    expect(b.left).toBeCloseTo(1 - 62 / 250);
    expect(b.remaining).toBe(188);
    expect(tierBar({ prev: 10, next: null, value: 10 }).base).toBe(1);
    // no tier reached yet: prev is null
    const first = tierBar({ prev: null, next: 10, value: 4 });
    expect(first.base).toBeCloseTo(0.4);
    expect(first.remaining).toBe(6);
    // gain cannot exceed progress inside the tier
    expect(tierBar({ prev: 100, next: 200, value: 110 }, 50).gain).toBeCloseTo(0.1);
  });
  it("formats the remaining amount with the stat unit", () => {
    render(<TierProgress tier={{ prev: 3600, next: 10800, value: 3900 }} unit="seconds" />);
    expect(screen.getByText("1h 55m")).toBeTruthy();
  });
  it("renders the remaining count", () => {
    render(<TierProgress tier={{ prev: 250, next: 500, value: 312 }} delta={55} />);
    expect(screen.getByText("To the next medal:")).toBeTruthy();
    expect(screen.getByText("188")).toBeTruthy();
  });
});

describe("breakdowns", () => {
  const stat: Stat = { id: "t", title: "T", unit: "seconds", breakdown: { labels: "areas", groups: { first: "First play", replay: "Replay" } } };
  const labels = { areas: { a: "Area A", b: "Area B" } };
  it("splits group keys and totals", () => {
    expect(splitKey("first/a")).toEqual({ group: "first", key: "a" });
    expect(splitKey("a")).toEqual({ group: "", key: "a" });
    expect(statTotal({ x: 2, y: 3 })).toBe(5);
    expect(statTotal(7)).toBe(7);
    expect(statTotal(undefined)).toBeUndefined();
  });
  it("labels, sorts and groups rows", () => {
    const rows = breakdownRows({ "first/a": 10, "first/b": 30, "replay/a": 5, "zzz": 1 }, stat, labels);
    expect(rows.map((r) => r.label)).toEqual(["Area B", "Area A", "Area A", "zzz"]);
    const g = groupsOf(rows, stat.breakdown!.groups);
    expect(g.map((x) => x.id)).toEqual(["first", "replay", ""].filter((x) => x));
    expect(busiestGroup(rows, g)).toBe("first");
  });
  const many = Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, group: "", label: `Row ${i}`, value: 100 - i, delta: 100 - i }));
  it("shows the top 5 and expands", () => {
    render(<Breakdown rows={many} unit="count" />);
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
  });
  it("switches groups with the segmented toggle and shows deltas", () => {
    const rows = [
      { key: "a", group: "first", label: "Alpha", delta: 1200, value: 5 },
      { key: "b", group: "replay", label: "Beta", delta: 600, value: 5 },
    ];
    render(<Breakdown rows={rows} unit="seconds" delta groupTitles={{ first: "First play", replay: "Replay" }} />);
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.getByText("+20 minutes")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Replay" }));
    expect(screen.getByText("Beta")).toBeTruthy();
    expect(screen.queryByText("Alpha")).toBeNull();
  });
});

describe("saving images", () => {
  const blobRes = () => Promise.resolve(new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 }));
  it("builds names and download urls", () => {
    expect(shotFilename("game", Date.UTC(2026, 10, 24, 12, 5, 9) / 1000, "auto")).toBe("game-20261124-120509-auto.jpg");
    expect(shotFilename("game", 0, "manual", "no_ui")).toContain("-manual-no_ui.jpg");
    expect(withDownload("/a/raw")).toBe("/a/raw?download=1");
    expect(withDownload("/a/raw?x=1")).toBe("/a/raw?x=1&download=1");
  });
  it("shares the file where the platform can", async () => {
    const share = vi.fn(() => Promise.resolve());
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const r = await saveImage("/a/raw", "a.jpg", { nav: { canShare: () => true, share }, doc: document, fetchFn: blobRes });
    expect(r).toBe("shared");
    expect(share).toHaveBeenCalledTimes(1);
    expect(click).not.toHaveBeenCalled();
  });
  it("downloads with ?download=1 when files cannot be shared", async () => {
    let href = "";
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      href = this.getAttribute("href") ?? "";
    });
    const r = await saveImage("/a/raw", "a.jpg", { nav: { canShare: () => false, share: vi.fn() }, doc: document, fetchFn: blobRes });
    expect(r).toBe("downloaded");
    expect(click).toHaveBeenCalled();
    expect(href).toBe("/a/raw?download=1");
  });
  it("falls back to a download when the fetch fails (cross origin)", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const r = await saveImage("https://s3.example/x.jpg?sig=1", "a.jpg", {
      nav: { canShare: () => true, share: vi.fn() },
      doc: document,
      fetchFn: () => Promise.reject(new TypeError("cors")),
    });
    expect(r).toBe("downloaded");
    expect(click).toHaveBeenCalled();
  });
  it("treats a cancelled share sheet as cancelled, not a download", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const abort = new DOMException("x", "AbortError");
    const r = await saveImage("/a/raw", "a.jpg", { nav: { canShare: () => true, share: () => Promise.reject(abort) }, doc: document, fetchFn: blobRes });
    expect(r).toBe("cancelled");
    expect(click).not.toHaveBeenCalled();
  });
});

describe("TimelineView", () => {
  const tl: Timeline = {
    date: "2026-11-24",
    updated_at: Date.UTC(2026, 10, 25, 2, 26) / 1000,
    events: [
      { at: Date.UTC(2026, 10, 24, 23, 29) / 1000, kind: "achievement", id: "1", title: "Underwater", shot: { id: "s1", url: "/api/v1/screenshots/s1/raw", width: 960, height: 540 } },
      { at: Date.UTC(2026, 10, 24, 20, 0) / 1000, kind: "milestone", id: "m", title: "Chapter 1" },
    ],
    stats: [
      { id: "play_time", title: "Total play time", unit: "seconds", value: 9000, delta: 3900 },
      { id: "battles", title: "Battles won", unit: "count", value: 312, delta: 55, tier: { prev: 250, next: 500, value: 312 } },
    ],
  };
  const data = { pack: null, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} } as GameData;
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("fetch", (url: string) => {
      const body = url.includes("/days")
        ? { ok: true, days: [{ date: "2026-11-25", events: 1 }, { date: "2026-11-24", events: 2 }] }
        : { ok: true, ...tl };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
  });
  it("renders the timeline with a localised header and attached screenshot", async () => {
    render(<TimelineView gameId="g" data={data} params={new URLSearchParams("date=2026-11-24")} />);
    expect((await screen.findByRole("heading", { level: 2 })).textContent).toMatch(/^Daily progress \(.*2026\)$/);
    expect(screen.getByText("Underwater")).toBeTruthy();
    expect(screen.getByText(/Last updated/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Open screenshot: Underwater/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Save image" }).length).toBeGreaterThan(0);
  });
  it("shows delta cards and tier progress on the Data tab, and enables day arrows", async () => {
    render(<TimelineView gameId="g" data={data} params={new URLSearchParams("date=2026-11-24&tab=data")} />);
    expect(await screen.findByText("+65")).toBeTruthy();
    expect(screen.getByText("+55")).toBeTruthy();
    expect(screen.getByText("To the next medal:")).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: "Next day" }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole("button", { name: "Previous day" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
