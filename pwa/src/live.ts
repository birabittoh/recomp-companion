import { cooldownMs } from "./api";

// Matches the 3 s fast cadence the server hands the game while someone watches.
export const LIVE_MS = 3_000;
export const IDLE_MS = 60_000;

/**
 * Runs `fn` now and then every `interval()` ms while the page is visible;
 * pauses when hidden and runs once more on return. Returns a stop function.
 */
export function startPolling(fn: () => unknown, interval: () => number, doc: Document = document): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const visible = () => doc.visibilityState === "visible";
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const tick = async () => {
    clear();
    if (stopped || !visible()) return;
    try {
      await fn();
    } finally {
      if (!stopped && visible()) timer = setTimeout(tick, Math.max(interval(), cooldownMs()));
    }
  };
  const onVis = () => {
    if (visible()) void tick();
    else clear();
  };
  doc.addEventListener("visibilitychange", onVis);
  void tick();
  return () => {
    stopped = true;
    clear();
    doc.removeEventListener("visibilitychange", onVis);
  };
}
