// The server's time, for counting from a moment the game sent (rcomp_server_time_ms): the clock of the machine the
// game runs on and this one's may be minutes apart.
import { useEffect, useState } from "preact/hooks";
import { call } from "./api";
import { startPolling } from "./live";

const AGAIN_MS = 60_000;
/** A slower reply does not tell the time. */
const SLOWEST_MS = 2_000;

/** What to add to Date.now() for the server's time, right to within half of `rtt`, both in ms. */
export interface Offset { ms: number; rtt: number }

/** The better of what is known and a reply of `now` to a call from `sent` to `got`. The quickest tells it best; one
 * that cannot agree with it means a clock was set, and starts over. */
export function takeTime(known: Offset | null, now: number, sent: number, got: number): Offset | null {
  const rtt = got - sent;
  if (!Number.isFinite(now) || rtt < 0 || rtt > SLOWEST_MS) return known;
  const ms = now - (sent + rtt / 2);
  return known && rtt > known.rtt && Math.abs(ms - known.ms) <= (rtt + known.rtt) / 2 + 50 ? known : { ms, rtt };
}

let known: Offset | null = null;

/** Ms to add to Date.now() for the server's time; null until it has told it. Asks only while `wanted`. */
export function useServerOffset(wanted = true): number | null {
  const [ms, set] = useState(known?.ms ?? null);
  useEffect(() => {
    if (!wanted) return;
    return startPolling(async () => {
      const sent = Date.now();
      const r = await call<{ now: number }>("GET", "/api/v1/time").catch(() => null);
      if (r) known = takeTime(known, r.now, sent, Date.now());
      set(known?.ms ?? null);
    }, () => AGAIN_MS);
  }, [wanted]);
  return ms;
}
