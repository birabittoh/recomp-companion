import { useEffect, useState } from "preact/hooks";
import { withBase } from "./base";
import { fromBase64, toBase64 } from "./blobs";
import { cacheGet, cacheSet } from "./cache";
import type { BlobInfo, GameData } from "./types";

// Documents the player's game passes to the app (spec 4.4a). The server has them only while the game
// is connected, so the last copy stays in this browser, with the other cached data (gone at logout).
interface Kept { hash: string; data: string }
const mem = new Map<string, { hash: string; bytes: Uint8Array | null }>();

const keyOf = (gameId: string, name: string): string => `relay:${gameId}:${name}`;

function kept(gameId: string, name: string): { hash: string; bytes: Uint8Array | null } | null {
  const key = keyOf(gameId, name);
  const c = cacheGet<Kept>(key)?.data;
  if (!c) return null;
  const hit = mem.get(key);
  if (hit?.hash === c.hash) return hit;
  try {
    const got = { hash: c.hash, bytes: c.hash ? fromBase64(c.data) : null };
    mem.set(key, got);
    return got;
  } catch {
    return null;
  }
}

const keep = (gameId: string, name: string, hash: string, bytes: Uint8Array | null): void => void cacheSet<Kept>(keyOf(gameId, name), { hash, data: bytes ? toBase64(bytes) : "" });

async function load(gameId: string, name: string, info: BlobInfo): Promise<Uint8Array> {
  const res = await fetch(withBase(`/api/v1/games/${encodeURIComponent(gameId)}/relay/${encodeURIComponent(name)}`), { credentials: "same-origin" });
  if (!res.ok) throw new Error(`relay ${name}: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  keep(gameId, name, info.hash, bytes);
  return bytes;
}

/** A document the player's game passes on: this session's, else the last one this browser got; null when there is none. */
export function useRelay(data: GameData, gameId: string, name: string): Uint8Array | null {
  const own = !data.guest && !data.local;
  const info = own ? data.state.relay?.[name] : undefined;
  const [fresh, setFresh] = useState<{ of: string; hash: string; bytes: Uint8Array } | null>(null);
  const of = keyOf(gameId, name);
  useEffect(() => {
    if (info === null) {
      setFresh(null);
      return keep(gameId, name, "", null);
    }
    if (!info || kept(gameId, name)?.hash === info.hash) return;
    let live = true;
    load(gameId, name, info).then((bytes) => live && setFresh({ of, hash: info.hash, bytes }), () => {});
    return () => void (live = false);
  }, [of, info === null, info?.hash]);
  if (!own || info === null) return null;
  // Not in the cache when the browser keeps none.
  if (fresh?.of === of && (!info || fresh.hash === info.hash)) return fresh.bytes;
  return kept(gameId, name)?.bytes ?? null;
}
