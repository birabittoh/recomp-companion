import { act, cleanup, render, screen } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, prime } from "../src/api";
import { LoadingBar, begin } from "../src/progress";
import { navigate, setPreload, showQuery, useRoute } from "../src/router";
import type { Route } from "../src/router";
import { withPushed } from "../src/views/game";

const View = () => <p data-testid="view">{useRoute().tab ?? "home"}</p>;
const view = () => screen.getByTestId("view").textContent;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

/** A preload whose waits are ended by hand. */
function gate() {
  const ends: Record<string, () => void> = {};
  setPreload((next: Route) => (next.tab ? new Promise<void>((r) => (ends[next.tab!] = r)) : null));
  return ends;
}

beforeEach(() => {
  history.replaceState(null, "", "/games/x");
  window.scrollTo = vi.fn() as typeof window.scrollTo;
});
afterEach(() => {
  cleanup();
  setPreload(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("moving between pages", () => {
  it("keeps the page and its address until the next one is loaded", async () => {
    const ends = gate();
    render(<View />);
    act(() => navigate("/games/x/map"));
    expect([view(), location.pathname]).toEqual(["home", "/games/x"]);
    ends.map();
    await settle();
    expect([view(), location.pathname]).toEqual(["map", "/games/x/map"]);
  });
  it("only makes the last of two moves", async () => {
    const ends = gate();
    render(<View />);
    act(() => navigate("/games/x/map"));
    act(() => navigate("/games/x/goals"));
    ends.map();
    await settle();
    expect(view()).toBe("home");
    ends.goals();
    await settle();
    expect(view()).toBe("goals");
  });
  it("holds the page on Back too, and leaves the new address alone meanwhile", async () => {
    history.replaceState(null, "", "/games/x/goals");
    render(<View />);
    const ends = gate();
    history.replaceState(null, "", "/games/x/map");
    act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
    showQuery(new URLSearchParams({ a: "1" }));
    expect([view(), location.search]).toEqual(["goals", ""]);
    ends.map();
    await settle();
    expect(view()).toBe("map");
  });
  it("opens the page anyway when its loading fails", async () => {
    render(<View />);
    setPreload(() => Promise.reject(new Error("x")));
    act(() => navigate("/games/x/map"));
    await settle();
    expect(view()).toBe("map");
  });
});

describe("the loading bar", () => {
  it("runs while anything loads, then fills and goes", () => {
    vi.useFakeTimers();
    const { container } = render(<LoadingBar />);
    const state = () => container.querySelector<HTMLElement>(".loadbar")!.dataset.state;
    act(() => {});
    expect(state()).toBe("idle");
    const a = begin();
    const b = begin();
    a();
    a();
    vi.advanceTimersByTime(500);
    expect(state()).toBe("run");
    b();
    // Another load right after the last one goes on with the same run.
    vi.advanceTimersByTime(50);
    const c = begin();
    vi.advanceTimersByTime(500);
    expect(state()).toBe("run");
    c();
    vi.advanceTimersByTime(100);
    expect(state()).toBe("done");
    vi.advanceTimersByTime(400);
    expect(state()).toBe("idle");
  });
});

describe("replies asked for ahead", () => {
  it("go to the page's own call once, and not past a change", async () => {
    let n = 0;
    const net = vi.fn(async () => new Response(JSON.stringify({ devices: [{ id: String(++n) }] })));
    vi.stubGlobal("fetch", net);
    await prime(api.devices);
    expect((await api.devices())[0].id).toBe("1");
    expect((await api.devices())[0].id).toBe("2");
    await prime(api.devices);
    await api.logout();
    expect((await api.devices())[0].id).toBe("5");
  });
});

describe("pushed blobs", () => {
  const info = (hash: string) => ({ hash, size: 1, updated_at: 1 });
  it("win over a reply asked for before them only", () => {
    const pushed = new Map([["battle", { at: 10, info: info("new") }], ["gone", { at: 10, info: null }]]);
    expect(withPushed({ battle: info("old"), gone: info("g"), save: info("s") }, pushed, 5)).toEqual({ battle: info("new"), save: info("s") });
    expect(withPushed({ battle: info("later") }, pushed, 11)).toEqual({ battle: info("later") });
  });
});
