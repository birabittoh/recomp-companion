import { cleanup, render, waitFor } from "@testing-library/preact";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { milestoneViews } from "../src/catalogue";
import { GOALS, hasNew, level, placesOf, resetSeen, seenWho, syncSeen, useEntriesSeen, useSeenOwner, useTour } from "../src/seen";
import { extension } from "../src/ext";
import type { MilestoneView } from "../src/catalogue";
import type { GameData, GameState } from "../src/types";
import { GameHome } from "../src/views/gamehome";
import { MilestonesTab } from "../src/views/milestones";

const catalogue: GameData["catalogue"] = {
  categories: [{ id: "story", title: "Story" }],
  milestones: [
    { id: "boss", title: "Boss", category: "story", link: { page: "monsters", id: "1" } },
    { id: "quests", title: "Quests", category: "side", total: 10, pages: ["quests"] },
    { id: "secret", title: "Secret", secret: true },
    { id: "day", title: "Day", per_day: true },
  ],
  stats: [],
  achievements: [],
};
const data = (state: GameState): GameData => ({
  pack: {
    id: "g",
    title: "G",
    pages: [
      { id: "monsters", type: "album" },
      { id: "quests", type: "album" },
    ],
    home: { tiles: [{ view: "goals" }, { view: "monsters" }, { view: "quests" }] },
  } as GameData["pack"],
  catalogue,
  state,
});
const views = (state: GameState): MilestoneView[] => milestoneViews(catalogue, state);
const byId = (v: MilestoneView[], id: string) => v.find((m) => m.id === id)!;
const hasState = (s: GameState) => Object.keys(s.milestones ?? {}).length > 0;

type Store = { base: Record<string, number>; places: Record<string, Record<string, number>>; entries?: Record<string, Record<string, number>> };
let server: Store | null;
let patches: number;
let loads: number;

/** The server's two routes, merging as it does. */
beforeEach(() => {
  server = null;
  patches = 0;
  loads = 0;
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      patches++;
      const b = JSON.parse(String(init.body)) as Partial<Store>;
      server ??= { base: {}, places: {} };
      for (const [id, v] of Object.entries(b.base ?? {})) if (server.base[id] === undefined || v < server.base[id]) server.base[id] = v;
      for (const [p, lv] of Object.entries(b.places ?? {})) Object.assign((server.places[p] ??= {}), lv);
      for (const [p, lv] of Object.entries(b.entries ?? {})) (server.entries ??= {})[p] = lv;
    } else {
      loads++;
    }
    return new Response(JSON.stringify({ ok: true, seen: server }), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** What the game view does: picks the record and keeps it in line with the goals. */
function Player({ who, state, show }: { who: string | null; state: GameState; show?: () => ComponentChildren }) {
  const version = useSeenOwner("g", who);
  const v = views(state);
  useEffect(() => syncSeen(v, hasState(state)), [JSON.stringify(state), version]);
  return <>{show?.()}</>;
}

const dots = (c: Element) => [...c.querySelectorAll(".tile")].map((t) => !!t.querySelector(".new-dot"));

describe("seen", () => {
  it("levels: done beats any count, from above the start, days count", () => {
    const v = views({ milestones: { quests: { done: false, progress: 3 }, secret: { done: false, progress: 5 }, day: { done: true, progress: 4 } } });
    expect(level(byId(v, "quests"))).toBe(3);
    expect(level(byId(v, "secret"))).toBe(5);
    expect(level({ ...byId(v, "quests"), progress: 1, start: 1 })).toBe(0);
    expect(level({ ...byId(v, "quests"), progress: 2, start: 1 })).toBe(2);
    expect(level(byId(v, "day"))).toBe(4);
    expect(placesOf(byId(v, "boss"))).toEqual([GOALS, "monsters"]);
    expect(placesOf(byId(v, "quests"))).toEqual([GOALS, "quests"]);
  });

  it("starts on the server with nothing new, once a goal has state", async () => {
    const r = render(<Player who="u1" state={{}} />);
    await waitFor(() => expect(r.container).toBeDefined());
    await new Promise((f) => setTimeout(f, 10));
    expect(patches).toBe(0);
    const s: GameState = { milestones: { quests: { done: false, progress: 3 } } };
    r.rerender(<Player who="u1" state={s} />);
    await waitFor(() => expect(server?.base.quests).toBe(3));
    expect(hasNew(GOALS, views(s))).toBe(false);
  });

  it("marks progress new per place until the place is shown, for every browser", async () => {
    server = { base: { boss: 0, quests: 3, secret: 0, day: 0 }, places: {} };
    const later: GameState = { milestones: { quests: { done: false, progress: 4 }, boss: { done: true, progress: 1 } } };
    const home = render(<Player who="u2" state={later} show={() => <GameHome gameId="g" data={data(later)} showBack={false} />} />);
    await waitFor(() => expect(dots(home.container)).toEqual([true, true, true]));
    cleanup();

    // The goal list shows both, with their dots for this visit, and tells the server.
    const list = render(<Player who="u2" state={later} show={() => <MilestonesTab data={data(later)} gameId="g" spoilers={false} />} />);
    await waitFor(() => expect(list.container.querySelectorAll(".item.fresh")).toHaveLength(2));
    await waitFor(() => expect(server!.places[GOALS]).toEqual({ boss: Number.MAX_SAFE_INTEGER, quests: 4, secret: 0, day: 0 }));
    cleanup();

    const again = render(<Player who="u2" state={later} show={() => <GameHome gameId="g" data={data(later)} showBack={false} />} />);
    await waitFor(() => expect(dots(again.container)).toEqual([false, true, true]));
  });

  it("puts a dot on the tiles the extension names", async () => {
    extension.useNewViews = () => ["quests"];
    try {
      const home = render(<Player who="u11" state={{}} show={() => <GameHome gameId="g" data={data({})} showBack={false} />} />);
      expect(dots(home.container)).toEqual([false, false, true]);
    } finally {
      delete extension.useNewViews;
    }
  });

  it("lowers what was seen when the level goes down", async () => {
    server = { base: { quests: 5 }, places: { goals: { quests: 5 } } };
    const low: GameState = { milestones: { quests: { done: false, progress: 2 } } };
    render(<Player who="u3" state={low} />);
    await waitFor(() => expect(server).toEqual({ base: { quests: 2, boss: 0, secret: 0, day: 0 }, places: { goals: { quests: 2 } } }));
    expect(hasNew(GOALS, views({ milestones: { quests: { done: false, progress: 3 } } }))).toBe(true);
  });

  it("keeps a save opened in the browser in this browser, and a guest without one has no record", async () => {
    const s: GameState = { milestones: { quests: { done: false, progress: 1 } } };
    const r = render(<Player who="local" state={s} />);
    await waitFor(() => expect(localStorage.length).toBe(1));
    expect(patches).toBe(0);
    r.rerender(<Player who={null} state={s} />);
    await new Promise((f) => setTimeout(f, 10));
    expect(hasNew(GOALS, views({ milestones: { quests: { done: false, progress: 9 } } }))).toBe(false);
  });

  it("tours a page's entries that went up, one after the other, and keeps their levels", async () => {
    server = { base: { quests: 0 }, places: {}, entries: { quests: { "1": 1 } } };
    const s: GameState = { milestones: { quests: { done: false, progress: 0 } } };
    function Rows() {
      const fresh = useEntriesSeen("quests", { "1": 2, "2": 0, "3": 1 });
      const tour = useTour(fresh ? ["1", "2", "3"].filter((id) => fresh.has(id)) : null);
      return (
        <div>
          {["1", "2", "3"].map((id) => (
            <div key={id} data-focus={id} class={`${fresh?.has(id) && !tour.passed.has(id) ? "fresh" : ""}${tour.glow === id ? " glow" : ""}`} />
          ))}
        </div>
      );
    }
    const r = render(<Player who="u4" state={s} show={() => <Rows />} />);
    const cls = (id: string) => r.container.querySelector(`[data-focus="${id}"]`)!.className;
    await waitFor(() => expect(cls("1")).toContain("fresh"));
    expect(cls("2")).toBe("");
    expect(cls("3")).toContain("fresh");
    await waitFor(() => expect(server!.entries!.quests).toEqual({ "1": 2, "3": 1 }));
    await waitFor(() => expect(cls("1")).toContain("glow"), { timeout: 2000 });
    await waitFor(() => expect(cls("1")).toBe(""), { timeout: 3000 });
    await waitFor(() => expect(cls("3")).toContain("glow"), { timeout: 2000 });
    await waitFor(() => expect(cls("3")).toBe(""), { timeout: 3000 });
  }, 15000);

  it("a page's dot follows the newest blob, the goal list the kept progress", async () => {
    server = { base: { quests: 3 }, places: { quests: { quests: 5 } } };
    const at = (now: number): GameState => ({ milestones: { quests: { done: false, progress: 6, now: { done: false, progress: now } } } });
    const r = render(<Player who="u8" state={at(4)} />);
    await waitFor(() => expect(server!.places.quests.quests).toBe(4));
    expect(hasNew(GOALS, views(at(4)))).toBe(true);
    expect(hasNew("quests", views(at(4)))).toBe(false);
    r.rerender(<Player who="u8" state={at(5)} />);
    expect(hasNew("quests", views(at(5)))).toBe(true);
  });

  it("asks to show each toured entry, and stops when told no", async () => {
    const asked: string[] = [];
    let passed = new Set<string>();
    function Rows() {
      const [on, set] = useState("");
      const tour = useTour(["1", "2", "3"], (id) => {
        asked.push(id);
        if (id === "3") return false;
        set(id);
        return true;
      });
      passed = tour.passed;
      return <div>{on && <i data-focus={on} class={tour.glow === on ? "glow" : ""} />}</div>;
    }
    const r = render(<Rows />);
    await waitFor(() => expect(r.container.querySelector('[data-focus="2"].glow')).not.toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(asked).toEqual(["1", "2", "3"]), { timeout: 3000 });
    expect([...passed]).toEqual(["1", "2"]);
  }, 15000);

  it("drops the cached record after progress was erased", async () => {
    server = { base: { quests: 2 }, places: {} };
    render(<Player who="u7" state={{}} />);
    await waitFor(() => expect(loads).toBe(1));
    cleanup();
    server = null;
    resetSeen();
    render(<Player who="u7" state={{}} />);
    await waitFor(() => expect(loads).toBe(2));
  });

  it("keeps quiet about a hidden secret, also once spoilers show it", async () => {
    server = { base: { boss: 0, quests: 0, secret: 0, day: 0 }, places: {} };
    const s: GameState = { milestones: { secret: { done: false, progress: 1 } } };
    render(<Player who="u9" state={s} />);
    await waitFor(() => expect(loads).toBe(1));
    expect(hasNew(GOALS, views(s))).toBe(false);
    cleanup();
    resetSeen();
    server = null;
    render(<Player who="u9" state={s} />);
    await waitFor(() => expect(server?.base.secret).toBe(1));
    expect(hasNew(GOALS, views(s).map((m) => ({ ...m, hidden: false })))).toBe(false);
  });

  it("the first time a page is shown, only entries whose own goal is new are", async () => {
    server = { base: { quests: 0 }, places: {} };
    let got: Set<string> | null = null;
    function Rows() {
      got = useEntriesSeen("items", { "7": 1, "8": 2, "9": 0 }, ["8", "9"]);
      return null;
    }
    render(<Player who="u10" state={{ milestones: { quests: { done: false, progress: 0 } } }} show={() => <Rows />} />);
    await waitFor(() => expect(server!.entries?.items).toEqual({ "7": 1, "8": 2 }));
    expect([...got!]).toEqual(["8"]);
  });

  it("shows nothing as new the first time a page is shown", async () => {
    server = { base: { quests: 0 }, places: {} };
    let got: Set<string> | null = null;
    function Rows() {
      got = useEntriesSeen("items", { "7": 1 });
      return null;
    }
    render(<Player who="u5" state={{ milestones: { quests: { done: false, progress: 0 } } }} show={() => <Rows />} />);
    await waitFor(() => expect(server!.entries?.items).toEqual({ "7": 1 }));
    expect([...got!]).toEqual([]);
  });
});

describe("seenWho", () => {
  const data: GameData = { pack: { id: "g", title: "G" }, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: {} };
  it("is the player's own record for a paired game", () => {
    expect(seenWho(data, "u1")).toBe("u1");
  });
  it("is the browser save's record (or none) for the pack alone, signed in or not", () => {
    expect(seenWho({ ...data, guest: true }, "u1")).toBeNull();
    expect(seenWho({ ...data, guest: true, local: true }, "u1")).toBe("local");
    expect(seenWho({ ...data, guest: true, local: true }, "guest")).toBe("local");
    expect(seenWho({ ...data, guest: true }, "guest")).toBeNull();
  });
  it("is none with no data", () => {
    expect(seenWho(null, "u1")).toBeNull();
  });
});
