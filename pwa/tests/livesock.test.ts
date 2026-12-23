import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openLive } from "../src/livesock";

class FakeWS {
  static all: FakeWS[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  close() {
    this.closed = true;
  }
}

let state: DocumentVisibilityState = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.all = [];
  state = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
});
afterEach(() => vi.useRealTimers());

const opts = { WS: FakeWS as unknown as typeof WebSocket, loc: { protocol: "https:", host: "x.example" }, delay: (n: number) => 1000 * 2 ** n };

describe("openLive", () => {
  it("connects to the game socket and delivers locations", () => {
    const got: unknown[] = [];
    const stop = openLive("es", (l) => got.push(l), opts);
    expect(FakeWS.all[0].url).toBe("wss://x.example/api/v1/games/es/live");
    FakeWS.all[0].onmessage!({ data: JSON.stringify({ type: "location", location: { map_id: "w", x: 1, y: 2 } }) });
    FakeWS.all[0].onmessage!({ data: JSON.stringify({ type: "location", location: null }) });
    FakeWS.all[0].onmessage!({ data: "nope" });
    expect(got).toEqual([{ map_id: "w", x: 1, y: 2 }]);
    stop();
    expect(FakeWS.all[0].closed).toBe(true);
  });
  it("delivers the blobs that changed", () => {
    const got: unknown[] = [];
    const stop = openLive("es", () => {}, { ...opts, onBlobs: (b) => got.push(b) });
    FakeWS.all[0].onmessage!({ data: JSON.stringify({ type: "blobs", blobs: { battle: null } }) });
    expect(got).toEqual([{ battle: null }]);
    stop();
  });
  it("reconnects with growing backoff and resets after a message", () => {
    const stop = openLive("es", () => {}, opts);
    FakeWS.all[0].onclose!();
    vi.advanceTimersByTime(999);
    expect(FakeWS.all.length).toBe(1);
    vi.advanceTimersByTime(1);
    expect(FakeWS.all.length).toBe(2);
    FakeWS.all[1].onclose!();
    vi.advanceTimersByTime(1999);
    expect(FakeWS.all.length).toBe(2);
    vi.advanceTimersByTime(1);
    expect(FakeWS.all.length).toBe(3);
    FakeWS.all[2].onmessage!({ data: "{}" });
    FakeWS.all[2].onclose!();
    vi.advanceTimersByTime(1000);
    expect(FakeWS.all.length).toBe(4);
    stop();
  });
  it("closes while hidden and reconnects when visible again", () => {
    const stop = openLive("es", () => {}, opts);
    state = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWS.all[0].closed).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.all.length).toBe(1);
    state = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWS.all.length).toBe(2);
    stop();
  });
});
