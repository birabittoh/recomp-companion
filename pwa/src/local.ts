import { useEffect, useState } from "preact/hooks";
import { fromBase64, toBase64 } from "./blobs";
import { readFlags, readMilestone, readValue } from "./derive";
import type { Catalogue, GameData } from "./types";

// Blobs opened in this browser (a guest's, or a signed-in player with no game paired): never
// uploaded. The pack's rules are applied here as the server does for a paired game.
const KEY = "rcomp:local:";
const EVT = "rcomp:local";

type Blobs = Record<string, Uint8Array>;
const mem = new Map<string, Blobs | null>();

export function localBlobs(gameId: string): Blobs | null {
  if (!mem.has(gameId)) {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY + gameId) ?? "null") as Record<string, string> | null;
      mem.set(gameId, raw && Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, fromBase64(v)])));
    } catch {
      mem.set(gameId, null);
    }
  }
  return mem.get(gameId) ?? null;
}

/** Whether a save of any game is open in this browser. */
export function anyLocalBlobs(): boolean {
  if ([...mem.values()].some(Boolean)) return true;
  try {
    return Object.keys(localStorage).some((k) => k.startsWith(KEY) && !mem.has(k.slice(KEY.length)));
  } catch {
    return false;
  }
}

/** Calls back when a save is opened or closed. */
export function onLocalBlobs(fn: () => void): () => void {
  window.addEventListener(EVT, fn);
  return () => window.removeEventListener(EVT, fn);
}

/** Opens blobs as a guest's own state; null closes them. */
export function setLocalBlobs(gameId: string, blobs: Blobs | null): void {
  mem.set(gameId, blobs);
  try {
    if (blobs) localStorage.setItem(KEY + gameId, JSON.stringify(Object.fromEntries(Object.entries(blobs).map(([k, v]) => [k, toBase64(v)]))));
    else localStorage.removeItem(KEY + gameId);
  } catch {
    /* quota or private mode: they last this page only */
  }
  window.dispatchEvent(new Event(EVT));
}

export function useLocalBlobs(gameId: string): Blobs | null {
  const [b, set] = useState(() => localBlobs(gameId));
  useEffect(() => {
    const on = () => set(localBlobs(gameId));
    on();
    return onLocalBlobs(on);
  }, [gameId]);
  return b;
}

const hash = (b: Uint8Array): string => {
  let h = 0x811c9dc5;
  for (const x of b) h = Math.imul(h ^ x, 0x01000193) >>> 0;
  return `local-${h.toString(16)}-${b.length}`;
};

function redact(cat: Catalogue, done: (id: string) => boolean): Catalogue {
  return {
    ...cat,
    milestones: cat.milestones.map((m) => (m.secret && !done(m.id) ? { id: m.id, secret: true, title: "Secret", ...(m.category ? { category: m.category } : {}), ...(m.order !== undefined ? { order: m.order } : {}) } : m)),
  };
}

/** The pack alone with this browser's save blobs as its state (a guest, or a game not paired). */
export function withLocal(data: GameData, blobs: Blobs, spoilers: boolean): GameData {
  const milestones: NonNullable<GameData["state"]["milestones"]> = {};
  for (const m of data.catalogue.milestones) {
    const r = readMilestone(blobs, m);
    if (r) milestones[m.id] = r;
  }
  const stats: NonNullable<GameData["state"]["stats"]> = {};
  for (const s of data.catalogue.stats) {
    const v = s.read && readValue(blobs, s.read);
    if (v !== undefined) stats[s.id] = v;
  }
  const fr = data.pack?.flags_read;
  const bits = fr && readFlags(blobs, fr);
  const done = data.catalogue.milestones.filter((m) => milestones[m.id]?.done).length;
  const total = data.catalogue.milestones.length;
  return {
    ...data,
    local: true,
    catalogue: spoilers ? data.catalogue : redact(data.catalogue, (id) => !!milestones[id]?.done),
    state: {
      ...data.state,
      milestones,
      stats,
      ...(bits ? { flags: { first: fr!.first, bits: toBase64(bits) } } : {}),
      blobs: Object.fromEntries(Object.entries(blobs).map(([k, b]) => [k, { hash: hash(b), size: b.length, updated_at: 0, bytes: b }])),
    },
    summary: { ...data.summary, milestones_done: done, milestones_total: total, percent: total ? Math.round((done / total) * 1000) / 10 : 0 },
  };
}
