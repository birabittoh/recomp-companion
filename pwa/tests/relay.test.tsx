import { cleanup, render, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cacheClear } from "../src/cache";
import { useRelay } from "../src/relay";
import type { GameData, GameState } from "../src/types";

const enc = (s: string) => new TextEncoder().encode(s);
const data = (relay: GameState["relay"], more: Partial<GameData> = {}): GameData => ({ pack: null, catalogue: { categories: [], milestones: [], stats: [], achievements: [] }, state: { relay }, ...more });
const info = (hash: string) => ({ mods: { hash, size: 1, updated_at: 1 } });
function Show({ d }: { d: GameData }) {
  const b = useRelay(d, "g", "mods");
  return <p>{b ? new TextDecoder().decode(b) : "none"}</p>;
}
const fetched = vi.fn();
beforeEach(() => {
  localStorage.clear();
  fetched.mockReset();
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("the running game's document, then this browser's copy, until the game has none", async () => {
  fetched.mockImplementation(async () => new Response(enc("one")));
  const r = render(<Show d={data(info("a"))} />);
  await waitFor(() => expect(r.container.textContent).toBe("one"));
  r.unmount();
  // The game is closed: the copy, without asking the server.
  const again = render(<Show d={data(undefined)} />);
  expect(again.container.textContent).toBe("one");
  again.rerender(<Show d={data(info("a"))} />);
  expect(fetched).toHaveBeenCalledTimes(1);
  // Nothing for a guest or a save opened in the browser.
  again.rerender(<Show d={data(undefined, { guest: true })} />);
  expect(again.container.textContent).toBe("none");
  // Another version, first the old one.
  fetched.mockImplementation(async () => new Response(enc("two")));
  again.rerender(<Show d={data(info("b"))} />);
  await waitFor(() => expect(again.container.textContent).toBe("two"));
  again.rerender(<Show d={data({ mods: null })} />);
  expect(again.container.textContent).toBe("none");
  await waitFor(() => {
    again.rerender(<Show d={data(undefined)} />);
    expect(again.container.textContent).toBe("none");
  });
});

test("logging out forgets the copy", async () => {
  fetched.mockImplementation(async () => new Response(enc("one")));
  const r = render(<Show d={data(info("a"))} />);
  await waitFor(() => expect(r.container.textContent).toBe("one"));
  r.unmount();
  cacheClear();
  expect(render(<Show d={data(undefined)} />).container.textContent).toBe("none");
});
