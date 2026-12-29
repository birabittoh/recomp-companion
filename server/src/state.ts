import { type Entry, type Pack, VARIANT_RE } from "./packs.js";
import { readMilestone } from "./derive.js";
import { HttpError } from "./util.js";

export interface MS { done: boolean; progress: number; at: number }
export interface AS { unlocked: boolean; at: number }
export interface Actor { id: string; x: number; y: number; heading?: number; kind?: string; label?: string }
export interface Loc { map_id: string; x: number; y: number; heading?: number; label?: string; actors?: Actor[]; t: number }
/** Base64 bitset: bit i (LSB first in each byte) is flag first+i. */
export interface Flags { first: number; bits: string; t: number }

/** Tests one flag; undefined outside the range the bitset covers, so unknown is not "clear". */
export function flagReader(f: Pick<Flags, "first" | "bits">): (n: number) => boolean | undefined {
  const bytes = Buffer.from(f.bits, "base64");
  return (n) => {
    const i = n - f.first;
    if (!Number.isInteger(i) || i < 0 || i >> 3 >= bytes.length) return undefined;
    return ((bytes[i >> 3] >> (i & 7)) & 1) === 1;
  };
}
/** What the loaded save holds: loose item counts and what each holder wears. */
export interface Inventory { items: Record<string, number>; worn: Record<string, string[]>; t: number }
/** One picture of an in-game album with the numeric fields the game reports; the pack says what they mean. */
export interface AlbumEntry { key: string; taken_at: number; fields: Record<string, number>; image?: string }
/** An opaque document the game reports (a save image), base64; `h` is the start of its SHA-256. */
export interface Blob { data: string; h: string; size: number; t: number }
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
export const BLOB_RE = /^[a-z0-9_-]{1,32}$/;
export const MAX_BLOBS = { n: 8, bytes: 128 * 1024 };
/** The bytes of a base64 document in a request. */
export function blobBytes(v: unknown): Buffer {
  if (typeof v !== "string" || v.length % 4 !== 0 || !B64_RE.test(v)) throw new HttpError(400, "bad_request");
  return Buffer.from(v, "base64");
}
/** A blob as its last bytes with some pieces changed: { from: their hash, patch: [offset, base64, ...] } (spec 4.4). */
export function patchBlob(was: Blob | undefined, d: Record<string, unknown>): Buffer {
  const p = d.patch;
  if (typeof d.from !== "string" || !Array.isArray(p) || !p.length || p.length % 2) throw new HttpError(400, "bad_request");
  // The device sends it whole next.
  if (!was || was.h !== d.from) throw new HttpError(409, "blob_changed");
  const out = Buffer.from(was.data, "base64");
  for (let i = 0; i < p.length; i += 2) {
    const at: unknown = p[i];
    const bytes = blobBytes(p[i + 1]);
    if (typeof at !== "number" || !Number.isInteger(at) || at < 0 || at + bytes.length > out.length) throw new HttpError(400, "bad_request");
    bytes.copy(out, at);
  }
  return out;
}
export interface Sess { playing: boolean; label?: string; variant?: string; t: number }

/** Internal per-device (or archived) state; stats carry a timestamp for last-writer-wins. */
export interface StateDoc {
  milestones: Record<string, MS>;
  stats: Record<string, { v: number; t: number }>;
  achievements: Record<string, AS>;
  /** Breakdown stats: per key values with their own timestamps. Absent in old documents. */
  breakdowns?: Record<string, Record<string, { v: number; t: number }>>;
  location?: Loc;
  session?: Sess;
  flags?: Flags;
  inventory?: Inventory;
  blobs?: Record<string, Blob>;
  /** Replaced as a whole; the newest device wins. */
  album?: { entries: AlbumEntry[]; t: number };
  /** Every item id ever reported held or worn, with the first time seen. Never lowered. */
  inventory_seen?: Record<string, number>;
}

export interface Defs {
  categories: Entry[];
  milestones: Entry[];
  stats: Entry[];
  achievements: Entry[];
}

export const emptyState = (): StateDoc => ({ milestones: {}, stats: {}, achievements: {} });
export const emptyDefs = (): Defs => ({ categories: [], milestones: [], stats: [], achievements: [] });

const earliest = (a: number, b: number): number => (a && b ? Math.min(a, b) : a || b);

/** OR milestones/achievements, newest stat wins, newest location/session wins. */
export function mergeStates(docs: StateDoc[]): StateDoc {
  const out = emptyState();
  for (const d of docs) {
    for (const [id, m] of Object.entries(d.milestones ?? {})) {
      const o = out.milestones[id];
      out.milestones[id] = o
        ? { done: o.done || m.done, progress: Math.max(o.progress, m.progress), at: earliest(o.at, m.at) }
        : { ...m };
    }
    for (const [id, a] of Object.entries(d.achievements ?? {})) {
      const o = out.achievements[id];
      out.achievements[id] = o ? { unlocked: o.unlocked || a.unlocked, at: earliest(o.at, a.at) } : { ...a };
    }
    for (const [id, s] of Object.entries(d.stats ?? {})) {
      const o = out.stats[id];
      if (!o || s.t >= o.t) out.stats[id] = { ...s };
    }
    for (const [id, keys] of Object.entries(d.breakdowns ?? {})) {
      const o = ((out.breakdowns ??= {})[id] ??= {});
      for (const [k, e] of Object.entries(keys)) if (!o[k] || e.t >= o[k].t) o[k] = { ...e };
    }
    if (d.location && (!out.location || d.location.t >= out.location.t)) out.location = { ...d.location };
    if (d.flags && (!out.flags || d.flags.t >= out.flags.t)) out.flags = { ...d.flags };
    if (d.inventory && (!out.inventory || d.inventory.t >= out.inventory.t)) out.inventory = { ...d.inventory };
    for (const [name, b] of Object.entries(d.blobs ?? {})) {
      const o = (out.blobs ??= {});
      if (!o[name] || b.t >= o[name].t) o[name] = b;
    }
    if (d.album && (!out.album || d.album.t >= out.album.t)) out.album = { ...d.album };
    for (const [id, at] of Object.entries(d.inventory_seen ?? {})) {
      const seen = (out.inventory_seen ??= {});
      seen[id] = seen[id] ? Math.min(seen[id], at) : at;
    }
    if (d.session && (!out.session || d.session.t >= out.session.t)) out.session = { ...d.session };
  }
  return out;
}

/** Goals that say `lowers` are what the newest blob says, whatever other devices or the past had (spec 4.4b). */
export function lowered(state: StateDoc, pack: Pack | undefined): StateDoc {
  const goals = pack?.milestones.filter((m) => m.lowers && m.read && state.milestones[m.id]);
  if (!goals?.length || !state.blobs) return state;
  const names = new Set(goals.map((m) => m.read!.blob));
  const bytes = Object.fromEntries(Object.entries(state.blobs).filter(([k]) => names.has(k)).map(([k, b]) => [k, new Uint8Array(Buffer.from(b.data, "base64"))]));
  for (const m of goals) {
    const r = readMilestone(bytes, m);
    if (r) state.milestones[m.id] = { ...r, at: r.done ? state.milestones[m.id].at : 0 };
  }
  return state;
}

/**
 * Milestones never go down (but `lowers`) and merge over all devices, but a page draws the newest blob alone. For
 * those read from a blob, `now` is what that blob says, where it differs (spec 3.6).
 */
export function withNow(milestones: StateDoc["milestones"], blobs: StateDoc["blobs"], pack: Pack | undefined): PublicState["milestones"] {
  const out: PublicState["milestones"] = { ...milestones };
  if (!pack || !blobs) return out;
  const bytes = Object.fromEntries(Object.entries(blobs).map(([k, b]) => [k, new Uint8Array(Buffer.from(b.data, "base64"))]));
  for (const m of pack.milestones) {
    const was = milestones[m.id];
    const now = was && m.read && readMilestone(bytes, m);
    if (now && (now.done !== was.done || now.progress !== was.progress)) out[m.id] = { ...was, now };
  }
  return out;
}

export interface PublicState {
  milestones: Record<string, { done: boolean; progress: number; at: number; now?: { done: boolean; progress: number } }>;
  stats: Record<string, number | Record<string, number>>;
  achievements: Record<string, { unlocked: boolean; at: number }>;
  location: { map_id: string; x: number; y: number; heading?: number; label?: string; actors?: Actor[]; updated_at: number } | null;
  flags?: { first: number; bits: string };
  inventory?: { items: Record<string, number>; worn: Record<string, string[]> };
  album?: AlbumEntry[];
  /** Fetched apart (`/games/:id/blobs/:name`), so a poll stays small. */
  blobs?: Record<string, { hash: string; size: number; updated_at: number }>;
  inventory_seen?: Record<string, number>;
  session: { playing: boolean; label?: string; variant?: string; updated_at: number } | null;
}

export function breakdownValues(s: StateDoc): Record<string, Record<string, number>> {
  return Object.fromEntries(
    Object.entries(s.breakdowns ?? {}).map(([id, keys]) => [id, Object.fromEntries(Object.entries(keys).map(([k, e]) => [k, e.v]))]),
  );
}

export function publicState(s: StateDoc): PublicState {
  const { t: lt, ...loc } = s.location ?? ({} as Loc);
  const { t: st, ...sess } = s.session ?? ({} as Sess);
  return {
    milestones: s.milestones,
    stats: { ...Object.fromEntries(Object.entries(s.stats).map(([k, v]) => [k, v.v])), ...breakdownValues(s) },
    achievements: s.achievements,
    location: s.location ? { ...(loc as Omit<Loc, "t">), updated_at: lt } : null,
    session: s.session ? { ...(sess as Omit<Sess, "t">), updated_at: st } : null,
    ...(s.flags ? { flags: { first: s.flags.first, bits: s.flags.bits } } : {}),
    ...(s.inventory ? { inventory: { items: s.inventory.items, worn: s.inventory.worn } } : {}),
    ...(s.album ? { album: s.album.entries } : {}),
    ...(s.blobs && Object.keys(s.blobs).length ? { blobs: Object.fromEntries(Object.entries(s.blobs).map(([k, b]) => [k, { hash: b.h, size: b.size, updated_at: b.t }])) } : {}),
    ...(s.inventory_seen ? { inventory_seen: s.inventory_seen } : {}),
  };
}

const DISPLAY = ["variants", "title", "description", "category", "order", "secret", "total", "marker", "markers", "unit", "gamerscore", "icon", "image", "collection"] as const;

function mergeList(pack: Entry[], runtime: Entry[]): Entry[] {
  const seen = new Set(pack.map((e) => e.id));
  const out: Entry[] = pack.map((e) => ({ ...e, source: "pack" as const }));
  const byId = new Map(out.map((e) => [e.id, e]));
  for (const r of runtime) {
    const p = byId.get(r.id);
    if (p) {
      // Pack wins; runtime only fills display fields the pack left out.
      for (const k of DISPLAY) if (p[k] === undefined && r[k] !== undefined) (p as unknown as Record<string, unknown>)[k] = r[k];
    } else if (!seen.has(r.id)) {
      seen.add(r.id);
      out.push({ ...r, source: "runtime" });
    }
  }
  return out;
}

export interface Catalogue {
  categories: Entry[];
  milestones: Entry[];
  stats: Entry[];
  achievements: Entry[];
  /** Label tables narrowed to the keys the user has (PWA display only). */
  labels?: Record<string, Record<string, string>>;
}

/** Splits "<group>/<key>"; the group is null for a plain key. */
export function splitKey(k: string): { group: string | null; key: string } {
  const i = k.indexOf("/");
  return i < 0 ? { group: null, key: k } : { group: k.slice(0, i), key: k.slice(i + 1) };
}

/** Only the labels the user's breakdown keys need, so the reply stays small. */
export function usedLabels(pack: Pack | undefined, s: StateDoc): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const st of pack?.stats ?? []) {
    const table = st.breakdown?.labels;
    const src = table ? pack?.labels?.[table] : undefined;
    if (!table || !src) continue;
    for (const k of Object.keys(s.breakdowns?.[st.id] ?? {})) {
      const base = splitKey(k).key;
      if (src[base] !== undefined) (out[table] ??= {})[base] = src[base];
    }
  }
  return out;
}

export interface Summary {
  percent: number;
  milestones_done: number;
  milestones_total: number;
  achievements_done: number;
  achievements_total: number;
  /** Equipment and session rewards: the pages with a `collection`. */
  collected_done: number;
  collected_total: number;
}

export function mergeCatalogue(pack: Pack | undefined, defs: Defs): Catalogue {
  return {
    categories: mergeList(pack?.categories ?? [], defs.categories),
    milestones: mergeList(pack?.milestones ?? [], defs.milestones),
    stats: mergeList(pack?.stats ?? [], defs.stats),
    achievements: mergeList(pack?.achievements ?? [], defs.achievements),
  };
}

/** Entries restricted to other variants are dropped; with no known variant every restricted entry is. State ids are untouched. */
export const matchesVariant = (variants: string[] | undefined, variant: string | undefined): boolean =>
  !variants || (!!variant && variants.includes(variant));

/** The variant to filter by: what the device reported, else the pack's default. */
export const effectiveVariant = (pack: Pack | undefined, reported: string | undefined): string | undefined => reported ?? pack?.default_variant;

/** One map set per variant: entries (and inline markers) for other variants are dropped. */
export function mapsForVariant(maps: Pack["maps"], variant: string | undefined): Pack["maps"] {
  return maps
    .filter((m) => matchesVariant(m.variants, variant))
    .map((m) =>
      Array.isArray(m.markers)
        ? { ...m, markers: m.markers.filter((k) => matchesVariant((k as { variants?: string[] }).variants, variant)) }
        : m,
    );
}

/** The overview files for one variant. */
export function overviewForVariant(ov: Pack["overview"], variant: string | undefined): string[] {
  return (ov ?? []).filter((e) => matchesVariant(e.variants, variant)).map((e) => e.src);
}

export function forVariant(cat: Catalogue, variant: string | undefined): Catalogue {
  const ok = (e: Entry) => matchesVariant(e.variants, variant);
  const withMarkers = (e: Entry): Entry =>
    e.markers ? { ...e, markers: e.markers.filter((k) => matchesVariant(k.variants, variant)) } : e;
  return { ...cat, milestones: cat.milestones.filter(ok).map(withMarkers), stats: cat.stats.filter(ok), achievements: cat.achievements.filter(ok) };
}

export function summarize(cat: Catalogue, s: StateDoc, extra: { done: number; total: number } = { done: 0, total: 0 }): Summary {
  const md = cat.milestones.filter((m) => s.milestones[m.id]?.done).length;
  const ad = cat.achievements.filter((a) => s.achievements[a.id]?.unlocked).length;
  const total = cat.milestones.length + cat.achievements.length + extra.total;
  return {
    percent: total ? Math.round(((md + ad + extra.done) / total) * 1000) / 10 : 0,
    milestones_done: md,
    milestones_total: cat.milestones.length,
    achievements_done: ad,
    achievements_total: cat.achievements.length,
    collected_done: extra.done,
    collected_total: extra.total,
  };
}

/** Hides secrets the player has not found yet. Ids stay so state can be keyed. */
export function redact(cat: Catalogue, s: StateDoc): Catalogue {
  const hide = (e: Entry, done: boolean): Entry => {
    if (!e.secret || done) return e;
    // Category, order and source stay so a hidden entry keeps its place and badge.
    const stub: Entry = { id: e.id, secret: true, title: "Secret" };
    if (e.category !== undefined) stub.category = e.category;
    if (e.order !== undefined) stub.order = e.order;
    if (e.source !== undefined) stub.source = e.source;
    // Kept so gamerscore totals add up; it does not reveal what the entry is.
    if (e.gamerscore !== undefined) stub.gamerscore = e.gamerscore;
    return stub;
  };
  return {
    ...cat,
    milestones: cat.milestones.map((m) => hide(m, !!s.milestones[m.id]?.done)),
    achievements: cat.achievements.map((a) => hide(a, !!s.achievements[a.id]?.unlocked)),
  };
}
