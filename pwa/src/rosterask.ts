import { useEffect, useRef, useState } from "preact/hooks";
import { AskError, ask, askMessage } from "./ask";
import { cacheGet, cacheSet } from "./cache";
import { IDLE_MS, startPolling } from "./live";
import { rosterCacheKey, rosterSupport } from "./roster";

// The game picks a request up on its 3 s ping, so asking again right after an answer keeps the numbers close to live.
const ANSWER_POLL_MS = 250;
const NEXT_ASK_MS = 300;

export interface RosterAsk {
  /** The live answer; undefined until the game answers. */
  live: unknown;
  /** The last answer this browser saw for the game. */
  cached: unknown;
  busy: boolean;
  note: string;
}

/**
 * Asks the running game for the roster's members (the page's `request` kind) now and then, as the
 * other live screens poll, and remembers the last answer per game. With `enabled` false, or no
 * request, it only reads the memory.
 */
export function useRosterAsk(gameId: string, request: string | undefined, enabled: boolean): RosterAsk {
  const key = rosterCacheKey(gameId, request ?? "");
  const [live, setLive] = useState<unknown>(undefined);
  const [cached, setCached] = useState<unknown>(() => cacheGet<unknown>(key)?.data);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const run = async () => {
    try {
      const d = await ask(gameId, request!, {}, { intervalMs: ANSWER_POLL_MS });
      rosterSupport.set(key, true);
      if (!alive.current) return;
      setLive(d);
      setBusy(false);
      setNote("");
      setCached(d);
      cacheSet(key, d);
    } catch (e) {
      if (alive.current) setNote(askMessage(e));
      // "failed" or silence means the game does not answer this request; hide the panel.
      if (e instanceof AskError && e.reason !== "offline") rosterSupport.set(key, false);
      if (alive.current && e instanceof AskError && e.reason !== "offline") setLive(undefined);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  useEffect(() => {
    setCached(cacheGet<unknown>(key)?.data);
    setLive(undefined);
    if (!enabled || !request) return;
    setBusy(true);
    return startPolling(
      () => (rosterSupport.get(key) === false ? undefined : run()),
      () => (rosterSupport.get(key) === false ? IDLE_MS : NEXT_ASK_MS),
    );
  }, [key, enabled]);

  return { live, cached, busy, note };
}
