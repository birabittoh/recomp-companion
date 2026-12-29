import { noteRelay, parseRelay, takeRelay } from "./relay.js";
import type { Context, Hono } from "hono";
import { tx } from "./db.js";
import {
  type Ctx, type DeviceRow, authDevice, authFailure, clientIp, defsFor, mergedState, readJson, loadBase, nowS, publicUser, removeDevice, saveBase, type UserRow,
} from "./ctx.js";
import { GAME_RE, HttpError, ID_RE, newPairCode, normalizePairCode, randomB64u, randomHex, safeEqual, sha256Hex } from "./util.js";
import {
  BLOB_RE, MAX_BLOBS, blobBytes, emptyState, patchBlob, flagReader, mergeCatalogue, publicState, splitKey, type Actor, type AlbumEntry, type AS, type Defs, type Flags, type Inventory, type Loc, type MS, type StateDoc,
} from "./state.js";
import { shotQuota, storeShot } from "./shots.js";
import { albumMissing, storeAlbumImage } from "./album.js";
import { pendingFor, pushBlobs, queueEventShot, storeResponses } from "./live.js";
import { type Entry, type Pack, VARIANT_RE } from "./packs.js";
import { recordEvents, recordSnapshot } from "./history.js";
import { readFlags, readMilestone, readValue } from "./derive.js";

const PAIR_TTL_S = 600;
const MAX_PENDING_PAIRS = 5000;
const LIM = { milestones: 2000, stats: 500, achievements: 500, categories: 200 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number, d = ""): string => (typeof v === "string" ? v.trim().slice(0, max) : d);

function checkId(v: unknown): string {
  if (typeof v !== "string" || !ID_RE.test(v)) throw new HttpError(400, "bad_id");
  return v;
}

function text(v: unknown, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new HttpError(400, "bad_request");
  if (v.length > max) throw new HttpError(413, "too_large");
  return v;
}

function num(v: unknown, d = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : d;
}

function parseList(v: unknown, limit: number, shape: (e: Record<string, unknown>, id: string) => Entry): Entry[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new HttpError(400, "bad_request");
  if (v.length > limit) throw new HttpError(413, "too_many");
  return v.map((e) => {
    if (!isObj(e)) throw new HttpError(400, "bad_request");
    const id = checkId(e.id);
    const title = text(e.title, 128);
    if (!title) throw new HttpError(400, "bad_request");
    return { ...shape(e, id), id, title };
  });
}

function common(e: Record<string, unknown>): Partial<Entry> {
  const o: Partial<Entry> = {};
  const d = text(e.description, 512);
  if (d !== undefined) o.description = d;
  const cat = text(e.category, 64);
  if (cat) o.category = cat;
  if (typeof e.order === "number" && Number.isFinite(e.order)) o.order = e.order;
  if (typeof e.secret === "boolean") o.secret = e.secret;
  if (Array.isArray(e.variants)) {
    const v = e.variants.filter((x): x is string => typeof x === "string" && VARIANT_RE.test(x)).slice(0, 8);
    if (v.length) o.variants = v;
  }
  return o;
}

function parseDefs(v: unknown): Defs | null {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  return {
    categories: parseList(v.categories, LIM.categories, (e) => ({ ...common(e), id: "", title: "" })),
    milestones: parseList(v.milestones, LIM.milestones, (e) => ({
      ...common(e), id: "", title: "", ...(typeof e.total === "number" && e.total > 0 ? { total: Math.floor(e.total) } : {}),
    })),
    stats: parseList(v.stats, LIM.stats, (e) => ({ ...common(e), id: "", title: "", unit: str(e.unit, 16) || "raw" })),
    achievements: parseList(v.achievements, LIM.achievements, (e) => ({
      ...common(e), id: "", title: "", ...(typeof e.gamerscore === "number" ? { gamerscore: Math.floor(e.gamerscore) } : {}),
    })),
  };
}

function mergeDefs(base: Defs, add: Defs): Defs {
  const m = (a: Entry[], b: Entry[]): Entry[] => {
    const map = new Map(a.map((e) => [e.id, e]));
    for (const e of b) map.set(e.id, e);
    return [...map.values()];
  };
  return {
    categories: m(base.categories, add.categories).slice(0, LIM.categories),
    milestones: m(base.milestones, add.milestones).slice(0, LIM.milestones),
    stats: m(base.stats, add.stats).slice(0, LIM.stats),
    achievements: m(base.achievements, add.achievements).slice(0, LIM.achievements),
  };
}

const BKEY_RE = /^(?:[a-z0-9_.:-]{1,32}\/)?[a-z0-9_.:-]{1,64}$/;
const MAX_BREAKDOWN_KEYS = 1000;

export interface Ignored { milestones: number; stats: number; achievements: number }
/** What a sync changed: ids done or unlocked, item ids held for the first time and flags that went from clear to set. */
export interface Touched { milestones: string[]; achievements: string[]; items: string[]; flags: number[]; steps: { id: string; step: number }[]; days: { id: string; day: number }[] }

/** Applies a state payload; with an authoritative pack anything it does not list is dropped and counted. */
function applyState(cur: StateDoc, v: unknown, full: boolean, t: number, pack?: Pack): { doc: StateDoc; ignored: Ignored; touched: Touched } {
  const out: StateDoc = full
    ? { ...emptyState(), ...(cur.inventory_seen ? { inventory_seen: { ...cur.inventory_seen } } : {}) }
    : { ...cur, milestones: { ...cur.milestones }, stats: { ...cur.stats }, achievements: { ...cur.achievements }, breakdowns: cloneBreakdowns(cur.breakdowns), ...(cur.inventory_seen ? { inventory_seen: { ...cur.inventory_seen } } : {}) };
  const ignored: Ignored = { milestones: 0, stats: 0, achievements: 0 };
  const touched: Touched = { milestones: [], achievements: [], items: [], flags: [], steps: [], days: [] };
  if (v === undefined || v === null) return { doc: out, ignored, touched };
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  const auth = pack?.authoritative === true ? pack : undefined;
  const ids = (list: Entry[]) => new Set(list.map((e) => e.id));
  const known = auth && { milestones: ids(auth.milestones), stats: new Map(auth.stats.map((e) => [e.id, e])), achievements: ids(auth.achievements) };
  const section = (k: string, limit: number): [string, unknown][] => {
    const s = v[k];
    if (s === undefined) return [];
    if (!isObj(s)) throw new HttpError(400, "bad_request");
    const ent = Object.entries(s);
    if (ent.length > limit) throw new HttpError(413, "too_many");
    for (const [id] of ent) checkId(id);
    return ent;
  };
  for (const [id, m] of section("milestones", LIM.milestones)) {
    if (!isObj(m)) throw new HttpError(400, "bad_request");
    if (known && !known.milestones.has(id)) {
      ignored.milestones++;
      continue;
    }
    const ms: MS = { done: m.done === true, progress: Math.max(0, Math.floor(num(m.progress))), at: Math.max(0, Math.floor(num(m.at))) };
    out.milestones[id] = ms;
    touched.milestones.push(id);
  }
  for (const [id, s] of section("stats", LIM.stats)) {
    const def = known?.stats.get(id);
    if (known && !def) {
      ignored.stats++;
      continue;
    }
    if (isObj(s)) {
      if (def && !def.breakdown) {
        ignored.stats++;
        continue;
      }
      applyBreakdown(out, id, s, t, auth, def, ignored);
      continue;
    }
    if (typeof s !== "number" || !Number.isFinite(s)) throw new HttpError(400, "bad_request");
    if (def?.breakdown) {
      ignored.stats++;
      continue;
    }
    out.stats[id] = { v: s, t };
    if (out.breakdowns) delete out.breakdowns[id];
  }
  for (const [id, a] of section("achievements", LIM.achievements)) {
    if (!isObj(a)) throw new HttpError(400, "bad_request");
    if (known && !known.achievements.has(id)) {
      ignored.achievements++;
      continue;
    }
    const as: AS = { unlocked: a.unlocked === true, at: Math.max(0, Math.floor(num(a.at))) };
    out.achievements[id] = as;
    touched.achievements.push(id);
  }
  if (v.location === null) delete out.location;
  else if (v.location !== undefined) {
    out.location = parseLocation(v.location, t);
  }
  if (v.flags === null) delete out.flags;
  else if (v.flags !== undefined) {
    out.flags = parseFlags(v.flags, t);
    // The first flags a device reports are its baseline, not news.
    if (cur.flags) touched.flags = newFlags(watchedFlags(pack), cur.flags, out.flags);
  }
  if (v.inventory === null) delete out.inventory;
  else if (v.inventory !== undefined) {
    out.inventory = parseInventory(v.inventory, t);
    const hadSeen = Object.keys(cur.inventory_seen ?? {}).length > 0;
    const added = markSeen(out, out.inventory, t);
    if (hadSeen) touched.items = added;
  }
  if (v.blobs === null) delete out.blobs;
  else if (v.blobs !== undefined) out.blobs = parseBlobs(v.blobs, cur.blobs, t);
  // A full sync sent before a save is loaded has no blobs: the last ones stay.
  else if (full && cur.blobs) out.blobs = cur.blobs;
  derive(out, cur, t, pack, touched);
  stepsReached(out, cur, pack, touched);
  daysPlayed(out, cur, pack, touched);
  if (v.album === null) delete out.album;
  else if (v.album !== undefined) out.album = { entries: parseAlbum(v.album), t };
  if (v.session === null) delete out.session;
  else if (v.session !== undefined) {
    const s = v.session;
    if (!isObj(s)) throw new HttpError(400, "bad_request");
    out.session = {
      playing: s.playing === true,
      t,
      ...(typeof s.label === "string" ? { label: s.label.slice(0, 128) } : {}),
      ...(typeof s.variant === "string" && VARIANT_RE.test(s.variant) ? { variant: s.variant } : {}),
    };
  }
  return { doc: out, ignored, touched };
}

/** Named base64 documents, replaced one by one; null removes one. */
function parseBlobs(v: unknown, cur: StateDoc["blobs"], t: number): StateDoc["blobs"] {
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  const out = { ...cur };
  for (const [name, d] of Object.entries(v)) {
    if (!BLOB_RE.test(name)) throw new HttpError(400, "bad_id");
    if (d === null) {
      delete out[name];
      continue;
    }
    const patched = isObj(d);
    const bytes = patched ? patchBlob(cur?.[name], d) : blobBytes(d);
    out[name] = { data: patched ? bytes.toString("base64") : d as string, h: sha256Hex(bytes).slice(0, 16), size: bytes.length, t };
  }
  const all = Object.values(out);
  if (all.length > MAX_BLOBS.n) throw new HttpError(413, "too_many");
  if (all.reduce((n, b) => n + b.size, 0) > MAX_BLOBS.bytes) throw new HttpError(413, "too_large");
  return out;
}

/**
 * A goal with `steps` is news step by step, not when it is done: each step its progress passed since
 * the last sync. A goal seen for the first time is a baseline.
 */
function stepsReached(out: StateDoc, cur: StateDoc, pack: Pack | undefined, touched: Touched): void {
  for (const m of pack?.milestones ?? []) {
    if (!m.steps) continue;
    touched.milestones = touched.milestones.filter((id) => id !== m.id);
    const was = cur.milestones?.[m.id];
    const now = out.milestones[m.id];
    if (!was || !now) continue;
    const last = m.steps[m.steps.length - 1];
    const reach = (s: MS) => (s.done ? Math.max(s.progress, last) : s.progress);
    for (const step of m.steps) if (reach(was) < step && reach(now) >= step) touched.steps.push({ id: m.id, step });
  }
}

/**
 * A `per_day` goal: the game reports it done with the local day number as its progress, and each day
 * is news once (recordEvents), however often it is sent. The stored progress is the number of days,
 * which recordEvents counts; a full sync that leaves the goal out keeps it.
 */
function daysPlayed(out: StateDoc, cur: StateDoc, pack: Pack | undefined, touched: Touched): void {
  for (const m of pack?.milestones ?? []) {
    if (!m.per_day) continue;
    const sent = touched.milestones.includes(m.id) ? out.milestones[m.id] : undefined;
    touched.milestones = touched.milestones.filter((id) => id !== m.id);
    const was = cur.milestones?.[m.id];
    if (was) out.milestones[m.id] = was;
    else delete out.milestones[m.id];
    if (sent?.done && sent.progress > 0) touched.days.push({ id: m.id, day: sent.progress });
  }
}

/**
 * Milestones, stats and flags the pack reads out of the blobs (spec 4.4). Milestones are sticky
 * across saves, but those that say `lowers`. What the first blobs of a device already hold is its baseline, not news.
 */
function derive(out: StateDoc, cur: StateDoc, t: number, pack: Pack | undefined, touched: Touched): void {
  if (!pack || !out.blobs) return;
  const bytes = Object.fromEntries(Object.entries(out.blobs).map(([k, b]) => [k, new Uint8Array(Buffer.from(b.data, "base64"))]));
  const first = !cur.blobs || !Object.keys(cur.blobs).length;
  for (const m of pack.milestones) {
    const r = m.read && readMilestone(bytes, m);
    if (!r) continue;
    const was = cur.milestones?.[m.id];
    const done = r.done || (!m.lowers && !!was?.done);
    out.milestones[m.id] = { done, progress: m.lowers ? r.progress : Math.max(r.progress, was?.progress ?? 0), at: !done ? 0 : was?.done ? was.at : !first ? t : 0 };
    if (done && !was?.done && !first) touched.milestones.push(m.id);
  }
  for (const s of pack.stats) {
    const v = s.read && readValue(bytes, s.read);
    if (v !== undefined) out.stats[s.id] = { v, t };
  }
  const bits = pack.flags_read && readFlags(bytes, pack.flags_read);
  if (bits) {
    out.flags = { first: pack.flags_read!.first, bits: Buffer.from(bits).toString("base64"), t };
    if (cur.flags) touched.flags.push(...newFlags(watchedFlags(pack), cur.flags, out.flags));
  }
}

/** Validates a location from a device; an empty map_id is a label-only location with no coordinates. */
export function parseLocation(l: unknown, t: number): Loc {
  if (!isObj(l) || typeof l.map_id !== "string") throw new HttpError(400, "bad_request");
  const labelOnly = l.map_id === "";
  if (!labelOnly && (typeof l.x !== "number" || typeof l.y !== "number" || !Number.isFinite(l.x) || !Number.isFinite(l.y))) throw new HttpError(400, "bad_request");
  // Radians; direction (sin h, cos h) in the location's own x/y space.
  if (l.heading !== undefined && (typeof l.heading !== "number" || !Number.isFinite(l.heading))) throw new HttpError(400, "bad_request");
  const heading = labelOnly ? undefined : (l.heading as number | undefined);
  const actors = labelOnly ? undefined : parseActors(l.actors);
  return {
    map_id: l.map_id.slice(0, 64), x: labelOnly ? 0 : (l.x as number), y: labelOnly ? 0 : (l.y as number), ...(heading !== undefined ? { heading } : {}), t,
    ...(typeof l.label === "string" ? { label: l.label.slice(0, 128) } : {}), ...(actors ? { actors } : {}),
  };
}

const MAX_INV = { items: 2048, holders: 64, slots: 16, seen: 8192 };
const MAX_COUNT = 2 ** 31;

/** Loose item counts and worn slots; "" and "0" mark an empty slot. */
function parseInventory(v: unknown, t: number): Inventory {
  if (!isObj(v)) throw new HttpError(400, "bad_request");
  const items: Record<string, number> = {};
  const worn: Record<string, string[]> = {};
  if (v.items !== undefined) {
    if (!isObj(v.items)) throw new HttpError(400, "bad_request");
    const ent = Object.entries(v.items);
    if (ent.length > MAX_INV.items) throw new HttpError(413, "too_many");
    for (const [id, n] of ent) {
      checkId(id);
      if (typeof n !== "number" || !Number.isFinite(n)) throw new HttpError(400, "bad_request");
      if (n >= 1) items[id] = Math.min(MAX_COUNT, Math.floor(n));
    }
  }
  if (v.worn !== undefined) {
    if (!isObj(v.worn)) throw new HttpError(400, "bad_request");
    const ent = Object.entries(v.worn);
    if (ent.length > MAX_INV.holders) throw new HttpError(413, "too_many");
    for (const [holder, slots] of ent) {
      checkId(holder);
      if (!Array.isArray(slots)) throw new HttpError(400, "bad_request");
      if (slots.length > MAX_INV.slots) throw new HttpError(413, "too_many");
      for (const s of slots) if (typeof s !== "string" || (s !== "" && !ID_RE.test(s))) throw new HttpError(400, "bad_id");
      worn[holder] = slots as string[];
    }
  }
  return { items, worn, t };
}

/** ORs the reported ids into the sticky "ever held" set; returns the ids it added. */
function markSeen(doc: StateDoc, inv: Inventory, t: number): string[] {
  const seen = (doc.inventory_seen ??= {});
  const added: string[] = [];
  const add = (id: string) => {
    if (!id || id === "0" || seen[id] !== undefined || Object.keys(seen).length >= MAX_INV.seen) return;
    seen[id] = t;
    added.push(id);
  };
  Object.keys(inv.items).forEach(add);
  Object.values(inv.worn).forEach((slots) => slots.forEach(add));
  return added;
}

/** Flags whose change is an event: rewards of checklist pages that record events, except rewards a milestone names. */
function watchedFlags(pack: Pack | undefined): Set<number> {
  const out = new Set<number>();
  for (const p of pack?.pages ?? [])
    if (p.type === "checklist" && p.events) for (const e of p.entries) for (const r of e.rewards) if (typeof r.flag === "number" && !r.milestone) out.add(r.flag);
  return out;
}

/** Watched flags that were clear before and are set now. */
function newFlags(watched: Set<number>, before: Flags, after: Flags): number[] {
  const was = flagReader(before);
  const is = flagReader(after);
  return [...watched].filter((f) => was(f) === false && is(f) === true);
}

const MAX_ALBUM = 64;

const MAX_FIELDS = 16;

/**
 * The album, in display order: each entry is a key, a capture time and numeric fields. A repeated
 * key keeps its first entry. Numeric keys other than key and taken_at count as fields when
 * `fields` is absent, which is how a client before ABI minor 10 sent them.
 */
function parseAlbum(v: unknown): AlbumEntry[] {
  if (!Array.isArray(v)) throw new HttpError(400, "bad_request");
  if (v.length > MAX_ALBUM) throw new HttpError(413, "too_many");
  const seen = new Set<string>();
  const out: AlbumEntry[] = [];
  for (const e of v) {
    if (!isObj(e)) throw new HttpError(400, "bad_request");
    const key = checkId(e.key);
    const raw = e.fields === undefined ? Object.fromEntries(Object.entries(e).filter(([k, x]) => k !== "key" && k !== "taken_at" && typeof x === "number")) : e.fields;
    if (!isObj(raw)) throw new HttpError(400, "bad_request");
    const ent = Object.entries(raw);
    if (ent.length > MAX_FIELDS) throw new HttpError(413, "too_many");
    const fields: Record<string, number> = {};
    for (const [k, x] of ent) {
      checkId(k);
      if (typeof x !== "number" || !Number.isFinite(x)) throw new HttpError(400, "bad_request");
      fields[k] = x;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, taken_at: Math.max(0, Math.floor(num(e.taken_at))), fields });
  }
  return out;
}

const MAX_ACTORS = 96;
const MAX_FLAG_BYTES = 4096;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Other moving things on the map, in the location's x/y space. Entries past the cap are dropped. */
function parseActors(v: unknown): Actor[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new HttpError(400, "bad_request");
  return v.slice(0, MAX_ACTORS).map((a): Actor => {
    if (!isObj(a) || typeof a.id !== "string" || !a.id || a.id.length > 32) throw new HttpError(400, "bad_request");
    if (typeof a.x !== "number" || typeof a.y !== "number" || !Number.isFinite(a.x) || !Number.isFinite(a.y)) throw new HttpError(400, "bad_request");
    if (a.heading !== undefined && (typeof a.heading !== "number" || !Number.isFinite(a.heading))) throw new HttpError(400, "bad_request");
    if ((a.kind !== undefined && typeof a.kind !== "string") || (a.label !== undefined && typeof a.label !== "string")) throw new HttpError(400, "bad_request");
    return {
      id: a.id, x: a.x, y: a.y, ...(a.heading !== undefined ? { heading: a.heading } : {}),
      ...(a.kind ? { kind: a.kind.slice(0, 16) } : {}), ...(a.label ? { label: a.label.slice(0, 64) } : {}),
    };
  });
}

/** A base64 bitset of game flags starting at flag `first`; at most 4096 bytes. */
function parseFlags(v: unknown, t: number): { first: number; bits: string; t: number } {
  if (!isObj(v) || typeof v.first !== "number" || !Number.isInteger(v.first) || v.first < 0 || v.first > 1_000_000) throw new HttpError(400, "bad_request");
  if (typeof v.bits !== "string" || v.bits.length > Math.ceil(MAX_FLAG_BYTES / 3) * 4 || v.bits.length % 4 !== 0 || !B64_RE.test(v.bits)) throw new HttpError(400, "bad_request");
  if (Buffer.from(v.bits, "base64").length > MAX_FLAG_BYTES) throw new HttpError(413, "too_large");
  return { first: v.first, bits: v.bits, t };
}

function cloneBreakdowns(b: StateDoc["breakdowns"]): StateDoc["breakdowns"] {
  if (!b) return undefined;
  return Object.fromEntries(Object.entries(b).map(([id, keys]) => [id, { ...keys }]));
}

/** Merges the changed keys of a breakdown stat; keys outside an authoritative label table or group list are dropped. */
function applyBreakdown(out: StateDoc, id: string, raw: Record<string, unknown>, t: number, auth: Pack | undefined, def: Entry | undefined, ignored: Ignored): void {
  const ent = Object.entries(raw);
  if (ent.length > MAX_BREAKDOWN_KEYS) throw new HttpError(413, "too_many");
  const table = def?.breakdown?.labels ? auth?.labels?.[def.breakdown.labels] : undefined;
  const groups = def?.breakdown?.groups;
  const cur = ((out.breakdowns ??= {})[id] ??= {});
  for (const [k, val] of ent) {
    if (!BKEY_RE.test(k)) throw new HttpError(400, "bad_id");
    if (typeof val !== "number" || !Number.isFinite(val)) throw new HttpError(400, "bad_request");
    if (auth) {
      const { group, key } = splitKey(k);
      if ((table && table[key] === undefined) || (group && groups && groups[group] === undefined)) {
        ignored.stats++;
        continue;
      }
    }
    cur[k] = { v: val, t };
  }
  if (Object.keys(cur).length > MAX_BREAKDOWN_KEYS) throw new HttpError(413, "too_many");
  delete out.stats[id];
}

export function registerDevice(app: Hono, c: Ctx): void {
  
  app.post("/api/v1/device/pair/start", async (h) => {
    c.limiter.check(`pairstart:${clientIp(c, h)}`, c.cfg.pairStartPerMin);
    const b = await readJson(h);
    if (typeof b.game_id !== "string" || !GAME_RE.test(b.game_id)) throw new HttpError(400, "bad_game_id");
    const t = nowS(c);
    await c.db.prepare("DELETE FROM pairs WHERE expires_at < ? AND device_id IS NULL").run(t);
    const pending = (await c.db.prepare("SELECT COUNT(*) AS n FROM pairs").get() as { n: number }).n;
    if (pending >= MAX_PENDING_PAIRS) throw new HttpError(503, "busy", 30);
    const secret = randomHex(32);
    let code = "";
    for (let i = 0; i < 5; i++) {
      code = newPairCode();
      try {
        await c.db
          .prepare("INSERT INTO pairs (code, secret_hash, game_id, game_version, platform, device_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(code, sha256Hex(secret), b.game_id, str(b.game_version, 32), str(b.platform, 32), str(b.device_name, 64) || "Unknown device", t, t + PAIR_TTL_S);
        break;
      } catch (e) {
        if (i === 4) throw e;
      }
    }
    return h.json({
      ok: true,
      pair_code: code,
      pair_secret: secret,
      pair_url: `${c.cfg.publicUrl}/pair?code=${code}`,
      expires_in: PAIR_TTL_S,
      poll_interval: 3,
    });
  });

  app.post("/api/v1/device/pair/poll", async (h) => {
    c.limiter.check(`pairpoll:${clientIp(c, h)}`, 240);
    const b = await readJson(h);
    const code = normalizePairCode(b.pair_code);
    if (!code || typeof b.pair_secret !== "string") throw new HttpError(400, "bad_request");
    const p = await c.db.prepare("SELECT * FROM pairs WHERE code = ?").get(code) as
      | { secret_hash: string; expires_at: number; device_id: string | null }
      | undefined;
    if (!p) return h.json({ ok: true, status: "expired" });
    if (!safeEqual(sha256Hex(b.pair_secret), p.secret_hash)) throw authFailure(c, clientIp(c, h), new HttpError(403, "forbidden"));
    if (!p.device_id) {
      if (p.expires_at < nowS(c)) {
        await c.db.prepare("DELETE FROM pairs WHERE code = ?").run(code);
        return h.json({ ok: true, status: "expired" });
      }
      return h.json({ ok: true, status: "pending" });
    }
    // Claimed: mint the token now so it only ever exists in plain form in this response.
    const token = randomB64u(32);
    const user = await tx(c.db, async () => {
      await c.db.prepare("UPDATE devices SET token_hash = ?, last_seen = ? WHERE id = ?").run(sha256Hex(token), nowS(c), p.device_id);
      await c.db.prepare("DELETE FROM pairs WHERE code = ?").run(code);
      return await c.db
        .prepare("SELECT u.id, u.name, u.avatar_url FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ?")
        .get(p.device_id) as unknown as UserRow;
    });
    return h.json({ ok: true, status: "claimed", device_token: token, user: publicUser(user) });
  });

  app.post("/api/v1/device/sync", async (h) => {
    const b = await readJson(h);
    const d = await authDevice(c, h, b);
    if (typeof b.game_id !== "string" || b.game_id !== d.game_id) throw new HttpError(403, "game_mismatch");
    const full = b.full === true;
    const pack = c.packs.get(d.game_id);
    const auth = pack?.authoritative === true;
    // Mods can add anything, so an authoritative pack never takes definitions from devices.
    const defs = auth ? null : parseDefs(b.definitions);
    let tz = d.tz_offset_min;
    if (b.tz_offset_min !== undefined) {
      const z = b.tz_offset_min;
      if (typeof z !== "number" || !Number.isInteger(z) || z < -840 || z > 840) throw new HttpError(400, "bad_request");
      tz = z;
    }
    const t = nowS(c);
    const relay = parseRelay(b.state);
    const cur = JSON.parse(d.state) as StateDoc;
    const { doc: next, ignored, touched } = applyState(cur, b.state, full, t, pack);
    await tx(c.db, async () => {
      // First: a per_day goal's count comes from its events.
      const bare = await recordEvents(c, d, tz, next, touched);
      await c.db
        .prepare("UPDATE devices SET state = ?, last_sync = ?, game_version = ?, tz_offset_min = ? WHERE id = ?")
        .run(JSON.stringify(next), t, str(b.game_version, 32) || d.game_version, tz, d.id);
      if (defs) await saveBase(c, d.user_id, d.game_id, undefined, mergeDefs((await loadBase(c, d.user_id, d.game_id)).defs, defs));
      if (pack?.event_shots) await queueEventShot(c, d, bare);
      await recordSnapshot(c, d, tz);
    });
    noteRelay(c, d, relay, full);
    await pushBlobs(c, d, cur.blobs, next.blobs);
    await storeResponses(c, d, b.responses);
    const missing = await albumMissing(c, d.user_id, d.game_id, next.album?.entries);
    return h.json({
      ok: true, next_sync_in: 15, ignored, screenshots: await shotQuota(c, d.user_id, d.game_id), ...(missing.length ? { album: { missing } } : {}), ...(await pendingFor(c, d)),
    });
  });

  app.post("/api/v1/device/catalogue", async (h) => {
    const d = await authDevice(c, h, await readJson(h));
    const cat = mergeCatalogue(c.packs.get(d.game_id), await defsFor(c, d.user_id, d.game_id));
    return h.json({ ok: true, version: c.packs.get(d.game_id)?.catalogue_version ?? "", ...cat });
  });

  app.post("/api/v1/device/state", async (h) => {
    const d = await authDevice(c, h, await readJson(h));
    const { location, session, blobs: _b, ...rest } = publicState(await mergedState(c, d.user_id, d.game_id));
    const strip = <T extends { updated_at: number }>(o: T | null) => (o ? (({ updated_at: _u, ...r }) => r)(o) : undefined);
    return h.json({ ok: true, state: { ...rest, ...(location && { location: strip(location) }), ...(session && { session: strip(session) }) } });
  });

  // A document a reply asked for (relay.ts).
  app.post("/api/v1/device/relay", async (h) => {
    const b = await readJson(h);
    takeRelay(c, await authDevice(c, h, b), b);
    return h.json({ ok: true });
  });

  // Uploads decode a large body and write a blob; only a few run at once.
  const upload = (store: (c: Ctx, d: DeviceRow, b: Record<string, unknown>) => Promise<object>) => async (h: Context) => {
    if (!c.uploads.enter()) throw new HttpError(503, "busy", 5);
    try {
      const b = await readJson(h);
      const d = await authDevice(c, h, b, false);
      return h.json({ ok: true, ...(await store(c, d, b)) });
    } finally {
      c.uploads.leave();
    }
  };
  app.post("/api/v1/device/screenshot", upload(storeShot));
  app.post("/api/v1/device/album_image", upload(storeAlbumImage));

  app.post("/api/v1/device/unpair", async (h) => {
    const d: DeviceRow = await authDevice(c, h, await readJson(h));
    await removeDevice(c, d);
    return h.json({ ok: true });
  });
}
