import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPolling } from "../src/live";
import { presenceLabel } from "../src/format";

let state: DocumentVisibilityState = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  state = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
});
afterEach(() => vi.useRealTimers());

const setVisible = (v: DocumentVisibilityState) => {
  state = v;
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("startPolling", () => {
  it("fires now, then on the current interval", async () => {
    const fn = vi.fn();
    let ms = 5000;
    const stop = startPolling(fn, () => ms);
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn).toHaveBeenCalledTimes(2);
    ms = 60000; // game went offline
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30000);
    expect(fn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30000);
    expect(fn).toHaveBeenCalledTimes(4);
    stop();
  });

  it("stops while hidden and refreshes on return", async () => {
    const fn = vi.fn();
    const stop = startPolling(fn, () => 5000);
    await vi.advanceTimersByTimeAsync(0);
    setVisible("hidden");
    await vi.advanceTimersByTimeAsync(60000);
    expect(fn).toHaveBeenCalledTimes(1);
    setVisible("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(20000);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not start when hidden", async () => {
    state = "hidden";
    const fn = vi.fn();
    const stop = startPolling(fn, () => 5000);
    await vi.advanceTimersByTimeAsync(10000);
    expect(fn).not.toHaveBeenCalled();
    stop();
  });
});

describe("presenceLabel", () => {
  const now = Date.UTC(2026, 0, 1, 12) ;
  it("covers each state", () => {
    expect(presenceLabel({ online: true, playing: true, last_seen: 1 })).toBe("Playing now");
    expect(presenceLabel({ online: true, playing: false, last_seen: 1 })).toBe("Online");
    expect(presenceLabel({ online: false, last_seen: now / 1000 - 3 * 3600 }, now)).toBe("Last seen 3 h ago");
    expect(presenceLabel({ online: false, last_seen: 0 })).toBe("Not seen yet");
  });
});
