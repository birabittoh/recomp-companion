import { useEffect, useRef, useState } from "preact/hooks";

const THRESHOLD = 80;

/** Pull down from the top of the page to refresh; returns the current pull distance for an indicator. */
export function usePullToRefresh(onRefresh: () => unknown): number {
  const [pull, setPull] = useState(0);
  const start = useRef<number | null>(null);
  const fn = useRef(onRefresh);
  fn.current = onRefresh;
  useEffect(() => {
    const down = (e: TouchEvent) => {
      start.current = window.scrollY <= 0 ? e.touches[0].clientY : null;
    };
    const move = (e: TouchEvent) => {
      if (start.current === null) return;
      const d = e.touches[0].clientY - start.current;
      setPull(d > 0 ? Math.min(d, THRESHOLD * 1.5) : 0);
    };
    const up = () => {
      if (start.current !== null && pullRef.current >= THRESHOLD) void fn.current();
      start.current = null;
      setPull(0);
    };
    const pullRef = { current: 0 };
    const track = (e: TouchEvent) => {
      move(e);
      if (start.current !== null) pullRef.current = Math.max(0, e.touches[0].clientY - start.current);
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", track, { passive: true });
    window.addEventListener("touchend", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", track);
      window.removeEventListener("touchend", up);
    };
  }, []);
  return pull;
}
