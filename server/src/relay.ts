import fs from "node:fs";
import path from "node:path";
import type { Ctx, DeviceRow } from "./ctx.js";
import { BLOB_RE, MAX_BLOBS, blobBytes } from "./state.js";
import { HttpError, sha256Hex } from "./util.js";

// Documents a game passes to its player's app through the server (spec 4.4a). A device says which it
// has by their SHA-256. Only those on the pack's list (relay.json) are taken, from the first device
// that has them, and each is held once, in memory, for all players: no player can put anything of
// their own here.

interface Doc { h: string; t: number }
interface Held { user: string; game: string; /** Last heard of (ms). */ at: number; docs: Map<string, Doc | null> }
/** What a device is told of each: `send` its bytes, `held` already, not on the list, or that it said it has none. */
export type RelayStatus = "send" | "held" | "refused" | "none";
/** null: the game has none, or none the server takes. */
export type PublicRelay = Record<string, { hash: string; size: number; updated_at: number } | null>;

/** A device not heard of for this long no longer counts. */
export const RELAY_IDLE_MS = 10 * 60_000;
const HASH_RE = /^[0-9a-f]{64}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export class RelayStore {
  /** In the order they were last heard of. */
  readonly devices = new Map<string, Held>();
  /** By game, name and hash. */
  readonly docs = new Map<string, Buffer>();
  private lists = new Map<string, { stamp: string; keys: Set<string> }>();
  constructor(
    private packsDir: string,
    private log: (level: "info" | "warn" | "error", msg: string) => void = () => {},
  ) {}

  /** Whether `<packs>/<game>/relay.json` has it: `{ "<name>": [{ "sha256": "...", "title": "..." }] }`. Read again when the file changes. */
  approved(game: string, name: string, h: string): boolean {
    const file = path.join(this.packsDir, game, "relay.json");
    const st = fs.statSync(file, { throwIfNoEntry: false });
    const stamp = st ? `${st.mtimeMs}:${st.size}` : "";
    let list = this.lists.get(game);
    if (list?.stamp !== stamp) {
      list = { stamp, keys: st ? this.read(file, list?.keys) : new Set() };
      this.lists.set(game, list);
      for (const k of this.docs.keys()) if (k.startsWith(`${game}/`) && !list.keys.has(k.slice(game.length + 1))) this.docs.delete(k);
    }
    return list.keys.has(`${name}/${h}`);
  }

  private read(file: string, last: Set<string> | undefined): Set<string> {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!isObj(v)) throw new Error("not an object");
      const keys = new Set<string>();
      for (const [name, all] of Object.entries(v)) {
        if (!BLOB_RE.test(name) || !Array.isArray(all)) throw new Error(`bad entry ${name}`);
        for (const e of all) {
          if (!isObj(e) || typeof e.sha256 !== "string" || !HASH_RE.test(e.sha256)) throw new Error(`bad sha256 in ${name}`);
          keys.add(`${name}/${e.sha256}`);
        }
      }
      this.log("info", `${file}: ${keys.size} approved`);
      return keys;
    } catch (e) {
      // A list half written or mistyped approves nothing new.
      this.log("error", `${file}: ${(e as Error).message}`);
      return last ?? new Set();
    }
  }
}

const keyOf = (game: string, name: string, h: string): string => `${game}/${name}/${h}`;

/** The `relay` of a sync's state, checked: hashes by name. */
export function parseRelay(state: unknown): Map<string, string | null> | undefined {
  const v = isObj(state) ? state.relay : undefined;
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  const out = new Map<string, string | null>();
  for (const [name, h] of Object.entries(v)) {
    if (!BLOB_RE.test(name)) throw new HttpError(400, "bad_id");
    if (h !== null && (typeof h !== "string" || !HASH_RE.test(h))) throw new HttpError(400, "bad_request");
    out.set(name, h);
  }
  if (out.size > MAX_BLOBS.n) throw new HttpError(413, "too_many");
  return out;
}

/** Notes what a device says it has. A full sync has all of it. */
export function noteRelay(c: Ctx, d: DeviceRow, sent: Map<string, string | null> | undefined, full: boolean): void {
  if (!sent?.size) {
    if (full) c.relay.devices.delete(d.id);
    return;
  }
  const t = c.now();
  const docs = new Map(full ? undefined : c.relay.devices.get(d.id)?.docs);
  for (const [name, h] of sent) docs.set(name, h === null ? null : { h, t });
  if (docs.size > MAX_BLOBS.n) throw new HttpError(413, "too_many");
  c.relay.devices.delete(d.id);
  c.relay.devices.set(d.id, { user: d.user_id, game: d.game_id, at: t, docs });
  for (const [id, h] of c.relay.devices) {
    if (t - h.at <= RELAY_IDLE_MS) break;
    c.relay.devices.delete(id);
  }
}

function statusOf(c: Ctx, game: string, name: string, doc: Doc | null): RelayStatus {
  if (!doc) return "none";
  if (!c.relay.approved(game, name, doc.h)) return "refused";
  return c.relay.docs.has(keyOf(game, name, doc.h)) ? "held" : "send";
}

/** For the reply to a device; it says again what is missing here. */
export function relayStatus(c: Ctx, d: DeviceRow): Record<string, RelayStatus> {
  const h = c.relay.devices.get(d.id);
  if (!h) return {};
  const t = c.now();
  c.relay.devices.delete(d.id);
  if (t - h.at > RELAY_IDLE_MS) return {};
  h.at = t;
  c.relay.devices.set(d.id, h);
  return Object.fromEntries([...h.docs].map(([name, doc]) => [name, statusOf(c, d.game_id, name, doc)]));
}

/** The bytes of a document the device was asked for. */
export function takeRelay(c: Ctx, d: DeviceRow, b: Record<string, unknown>): void {
  if (typeof b.name !== "string" || !BLOB_RE.test(b.name)) throw new HttpError(400, "bad_id");
  const data = blobBytes(b.data);
  if (data.length > MAX_BLOBS.bytes) throw new HttpError(413, "too_large");
  const h = sha256Hex(data);
  if (!c.relay.approved(d.game_id, b.name, h)) throw new HttpError(403, "not_approved");
  c.relay.docs.set(keyOf(d.game_id, b.name, h), data);
}

/** The documents of the player's devices for a game; of a name two have, the one said last. */
function relayOf(c: Ctx, userId: string, gameId: string): Map<string, Doc | null> {
  const out = new Map<string, Doc | null>();
  for (const h of c.relay.devices.values()) {
    if (h.user !== userId || h.game !== gameId || c.now() - h.at > RELAY_IDLE_MS) continue;
    for (const [name, doc] of h.docs) {
      const o = out.get(name);
      // A device with none does not hide another's.
      if (o === undefined || (doc && (!o || doc.t >= o.t))) out.set(name, doc);
    }
  }
  return out;
}

export function publicRelay(c: Ctx, userId: string, gameId: string): { relay?: PublicRelay } {
  const relay: PublicRelay = {};
  for (const [name, doc] of relayOf(c, userId, gameId)) {
    const s = statusOf(c, gameId, name, doc);
    // Asked for and not here yet: nothing is said of it.
    if (s === "send") continue;
    relay[name] = s === "held" ? { hash: doc!.h.slice(0, 16), size: c.relay.docs.get(keyOf(gameId, name, doc!.h))!.length, updated_at: Math.floor(doc!.t / 1000) } : null;
  }
  return Object.keys(relay).length ? { relay } : {};
}

export function relayDoc(c: Ctx, userId: string, gameId: string, name: string): Buffer | undefined {
  const doc = relayOf(c, userId, gameId).get(name);
  return doc && c.relay.approved(gameId, name, doc.h) ? c.relay.docs.get(keyOf(gameId, name, doc.h)) : undefined;
}

export function dropRelay(c: Ctx, userId: string): void {
  for (const [id, h] of c.relay.devices) if (h.user === userId) c.relay.devices.delete(id);
}
