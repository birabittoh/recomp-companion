import { withBase } from "./base";
import { useEffect, useState } from "preact/hooks";
import type { BlobInfo, GameData } from "./types";

export const toBase64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// The last copy of each blob, so moving between pages does not fetch again.
const held = new Map<string, { hash: string; bytes: Uint8Array }>();

async function load(gameId: string, name: string, info: BlobInfo): Promise<Uint8Array> {
  const key = `${gameId}/${name}`;
  const hit = held.get(key);
  if (hit?.hash === info.hash) return hit.bytes;
  const res = await fetch(withBase(`/api/v1/games/${encodeURIComponent(gameId)}/blobs/${encodeURIComponent(name)}?v=${info.hash}`), { credentials: "same-origin" });
  if (!res.ok) throw new Error(`blob ${name}: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  held.set(key, { hash: info.hash, bytes });
  return bytes;
}

/** Bytes that came with the news of a change (livesock.ts), so nothing fetches them. */
export const holdBlob = (gameId: string, name: string, hash: string, bytes: Uint8Array): void => void held.set(`${gameId}/${name}`, { hash, bytes });

/** A blob ahead of the page that reads it; null when there is none. */
export async function loadBlob(data: GameData, gameId: string, name: string): Promise<Uint8Array | null> {
  const info = data.state.blobs?.[name];
  return info ? (info.bytes ?? (await load(gameId, name, info))) : null;
}

/** The named blobs of the game's state that are here; the others arrive with a later render. */
export function useBlobs(data: GameData, gameId: string, names: string[]): Record<string, Uint8Array | undefined> {
  const [got, setGot] = useState<Record<string, Uint8Array | undefined>>({});
  const key = names.map((n) => `${n}:${data.state.blobs?.[n]?.hash ?? ""}`).join();
  useEffect(() => {
    let live = true;
    Promise.all(
      names.map(async (n) => {
        const info = data.state.blobs?.[n];
        return [n, info && (info.bytes ?? (await load(gameId, n, info).catch(() => undefined)))] as const;
      }),
    ).then((l) => live && setGot(Object.fromEntries(l)));
    return () => void (live = false);
  }, [gameId, key]);
  return got;
}

/** A blob of the game's state; null when there is none, undefined while it loads. An update keeps the old bytes until the new ones are here. */
export function useBlob(data: GameData, gameId: string, name: string): Uint8Array | null | undefined {
  const info = data.state.blobs?.[name];
  const now = info ? (info.bytes ?? (held.get(`${gameId}/${name}`)?.hash === info.hash ? held.get(`${gameId}/${name}`)!.bytes : undefined)) : null;
  const [last, setLast] = useState<Uint8Array | null | undefined>(now);
  useEffect(() => {
    if (!info) return setLast(null);
    if (info.bytes) return setLast(info.bytes);
    let live = true;
    load(gameId, name, info).then((b) => live && setLast(b), () => {});
    return () => void (live = false);
  }, [gameId, name, info?.hash]);
  return now === undefined ? last : now;
}
