import { useEffect, useRef, useState } from "preact/hooks";
import { AskError, ask, askMessage } from "./ask";
import { cacheGet, cacheSet } from "./cache";
import { IDLE_MS, LIVE_MS, startPolling } from "./live";
import { partyCacheKey, partySupport } from "./party";

export interface PartyAsk {
  /** The live answer; undefined until the game answers. */
  live: unknown;
  /** The last answer this browser saw for the game. */
  cached: unknown;
  busy: boolean;
  note: string;
}

/** Asks the running game for its party now and then, as the other live screens poll, and remembers the last answer per game. With `enabled` false it only reads the memory. */
export function usePartyAsk(gameId: string, enabled: boolean): PartyAsk {
  const [live, setLive] = useState<unknown>(undefined);
  const [cached, setCached] = useState<unknown>(() => cacheGet<unknown>(partyCacheKey(gameId))?.data);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const run = async () => {
    try {
      const d = await ask(gameId, "party");
      partySupport.set(gameId, true);
      if (!alive.current) return;
      setLive(d);
      setBusy(false);
      setNote("");
      setCached(d);
      cacheSet(partyCacheKey(gameId), d);
    } catch (e) {
      if (alive.current) setNote(askMessage(e));
      // "failed" or silence means the game has no party query; hide the panel.
      if (e instanceof AskError && e.reason !== "offline") partySupport.set(gameId, false);
      if (alive.current && e instanceof AskError && e.reason !== "offline") setLive(undefined);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  useEffect(() => {
    setCached(cacheGet<unknown>(partyCacheKey(gameId))?.data);
    setLive(undefined);
    if (!enabled) return;
    setBusy(true);
    return startPolling(
      () => (partySupport.get(gameId) === false ? undefined : run()),
      () => (partySupport.get(gameId) === false ? IDLE_MS : LIVE_MS),
    );
  }, [gameId, enabled]);

  return { live, cached, busy, note };
}
