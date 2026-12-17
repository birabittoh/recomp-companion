import type { Db } from "./db.js";
import { tx } from "./db.js";
import { HttpError, ID_RE } from "./util.js";
import { PAGE_ID_RE } from "./pages.js";

// What a player has seen of their goals' progress (spec 4, milestone `pages`): per goal the level
// the record started from (`base`), per place (the goal list, a page) the level it last showed, and
// per page the levels of its entries when it was last shown (`entries`).
// The PWA works out the levels; the server only keeps and merges them, so every device agrees.

export type Levels = Record<string, number>;
export interface Seen {
  base: Levels;
  places: Record<string, Levels>;
  /** Per page, its entries' levels when it was last shown. */
  entries: Record<string, Levels>;
}

const MAX_GOALS = 4096;
const MAX_PLACES = 64;

function levels(v: unknown, into: Levels, keep: (old: number | undefined, nv: number) => boolean): void {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new HttpError(400, "bad_request");
  for (const [id, n] of Object.entries(v)) {
    if (!ID_RE.test(id) || typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new HttpError(400, "bad_request");
    if (keep(into[id], n)) into[id] = n;
  }
  if (Object.keys(into).length > MAX_GOALS) throw new HttpError(400, "too_many_goals");
}

export async function readSeen(db: Db, userId: string, gameId: string): Promise<Seen | null> {
  const r = await db.prepare("SELECT data FROM seen WHERE user_id = ? AND game_id = ?").get(userId, gameId) as { data: string } | undefined;
  if (!r) return null;
  try {
    const s = JSON.parse(r.data) as Seen;
    return { base: s.base ?? {}, places: s.places ?? {}, entries: s.entries ?? {} };
  } catch {
    return null;
  }
}

/**
 * Merges a change: a base level only ever goes down (a goal new to the record sets it), a place's
 * level is what the device last showed. The first change starts the record.
 */
export async function patchSeen(db: Db, userId: string, gameId: string, body: Record<string, unknown>, now: number): Promise<Seen> {
  return await tx(db, async () => {
    const s = await readSeen(db, userId, gameId) ?? { base: {}, places: {}, entries: {} };
    if (body.base !== undefined) levels(body.base, s.base, (old, n) => old === undefined || n < old);
    if (body.places !== undefined) {
      const p = body.places;
      if (typeof p !== "object" || p === null || Array.isArray(p)) throw new HttpError(400, "bad_request");
      for (const [place, lv] of Object.entries(p)) {
        if (!PAGE_ID_RE.test(place)) throw new HttpError(400, "bad_request");
        levels(lv, (s.places[place] ??= {}), () => true);
      }
      if (Object.keys(s.places).length > MAX_PLACES) throw new HttpError(400, "too_many_places");
    }
    if (body.entries !== undefined) {
      const p = body.entries;
      if (typeof p !== "object" || p === null || Array.isArray(p)) throw new HttpError(400, "bad_request");
      for (const [place, lv] of Object.entries(p)) {
        if (!PAGE_ID_RE.test(place)) throw new HttpError(400, "bad_request");
        // Replaced: the page's entries as it last showed them.
        s.entries[place] = {};
        levels(lv, s.entries[place], () => true);
      }
      if (Object.keys(s.entries).length > MAX_PLACES) throw new HttpError(400, "too_many_places");
    }
    await db.prepare(
      "INSERT INTO seen (user_id, game_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, game_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    ).run(userId, gameId, JSON.stringify(s), now);
    return s;
  });
}
