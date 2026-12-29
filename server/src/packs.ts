import fs from "node:fs";
import { type SavePreview, badPreview } from "./savepreview.js";
import crypto from "node:crypto";
import path from "node:path";
import { GAME_RE, ID_RE } from "./util.js";
import { LANGS, loadPackStrings, type Lang, type LoadedStrings } from "./strings.js";
import { BUILTIN_VIEWS, PAGE_ID_RE, type Page, badParams, safeRel, validatePages } from "./pages.js";
import { type FlagRead, flagReadOk, type Read, readOk } from "./derive.js";

export interface Entry {
  id: string;
  title: string;
  description?: string;
  category?: string;
  order?: number;
  secret?: boolean;
  total?: number;
  marker?: { map_id: string; x: number; y: number };
  markers?: { map_id: string; x: number; y: number; detail?: string; variants?: string[] }[];
  unit?: string;
  gamerscore?: number;
  icon?: string;
  /** Pack relative picture shown below a milestone. */
  image?: string;
  /** The page entry a milestone is about: the goal links to it (spec 4.3). */
  link?: { page: string; id: string; params?: Record<string, string> };
  /** Milestones: more pages that show its progress (their home tiles mark new progress). */
  pages?: string[];
  /** Stat shown in the stats page Collection section. */
  collection?: boolean;
  source?: "pack" | "runtime";
  /** Stat whose value is an object of per key numbers (§8.2). */
  breakdown?: { labels?: string; groups?: Record<string, string> };
  /** Ascending thresholds shown as progress to the next one. */
  tiers?: number[];
  /** Milestones: one goal reached step by step (ascending counts, the last is `total`); each step is an event. */
  steps?: number[];
  /** Milestones: reported by the game on each day played (its progress the local day number); each day is an event. */
  per_day?: boolean;
  /** Milestones with a `read`: what it counts can be taken back, so its state goes down with the newest blob. */
  lowers?: boolean;
  /** Milestones: the progress everybody begins with; up to it nothing is new. */
  start?: number;
  /** Roster character id the stat is about (hidden with them, spoilers). */
  character?: string;
  /** Stats: false leaves it out of the daily data; `daily_total` shows the running total under the day's change. */
  daily?: boolean;
  daily_total?: boolean;
  /** Shown only for these game variants ("pc", "console"); absent means always. */
  variants?: string[];
  /** Milestones and stats: where a reported blob holds the value (spec 4.4). */
  read?: Read;
}

/** How the PWA shows a kind of map marker (spec 4). */
export interface MarkerKind {
  id: string;
  label: string;
  one?: string;
  icon?: string;
  color?: string;
  hidden?: boolean;
  spoiler?: "plain" | "name" | "kind" | "hide";
}

export const VARIANT_RE = /^[a-z0-9_-]{1,16}$/;

const badVariants = (v: unknown): boolean =>
  !Array.isArray(v) || !v.length || v.some((x) => typeof x !== "string" || !VARIANT_RE.test(x));

export interface Pack {
  schema: number;
  id: string;
  title: string;
  short_title?: string;
  icon?: string;
  theme?: Record<string, string | number>;
  categories: Entry[];
  milestones: Entry[];
  stats: Entry[];
  achievements: Entry[];
  maps: { id: string; title?: string; image: string; width?: number; height?: number; markers?: unknown[]; variants?: string[]; group?: string; markers_src?: string; transform?: { sx: number; ox: number; sz: number; oz: number }; alt?: { group: string; label: string; icon?: string; order?: number }; model?: { src: string; tiles: string } }[];
  /** Pack relative world overview files, one per variant set (spec 4). */
  overview?: { src: string; variants?: string[] }[];
  /** Variant assumed when a device has not reported one (e.g. "pc"). */
  default_variant?: string;
  /** Display names of variant ids, e.g. { "pc": "PC" }; used where a guest picks a release. */
  variant_labels?: Record<string, string>;
  /** Capture variants the game can produce on request, e.g. ["full", "no_ui"]. */
  screenshot_variants?: (string | { id: string; label?: string })[];
  /** Landing screen of the PWA; every path is relative to the pack folder. */
  home?: unknown;
  /** The pack is the only source of truth: device definitions and unknown keys are dropped. */
  authoritative?: boolean;
  /** label tables for breakdown keys: table name to key to display text. */
  labels?: Record<string, Record<string, string>>;
  /** Pages the pack registers (spec 4.3). */
  pages?: Page[];
  /** Marker kinds this game adds or restyles. */
  marker_kinds?: MarkerKind[];
  /** Where a reported blob holds the flag bitset (spec 4.4). */
  flags_read?: FlagRead;
  /** The map's progress slider: a value read from a blob and the stops it steps through. */
  timeline?: { read: Read; stops: { value: number; label: string; detail?: string }[] };
  /** Id of the stat holding play time in seconds, used for the per day summary. */
  play_time_stat?: string;
  /** False turns off community numbers for this game. */
  community?: boolean;
  /** True puts the daily progress timeline first on the Goals page, as a Recent tab. */
  goals_recent?: boolean;
  /** True: goals the server finds done (read from blobs) ask the playing device for a screenshot. */
  event_shots?: boolean;
  /** Cloud saves (spec 4.6): devices keep the save file on the server. `max_bytes` defaults to 1 MiB,
   *  `slots` (separate saves of the game) to 1, `ext` (of the files the app downloads) to sav; `preview` is where a save keeps its picture. */
  cloud_save?: boolean | { max_bytes?: number; slots?: number; ext?: string; preview?: SavePreview };
  /** Showcase (creations): kinds made in the browser, whether screenshots can be shared, and the tags. */
  showcase?: { kinds: string[]; photos?: boolean; tags: string[] };
  /** First 16 hex chars of the SHA-256 of the pack.json bytes; set by the registry. */
  catalogue_version: string;
}

/** Tiles may open a built-in view or one of the pack's pages. */
const isHomeView = (v: string, pages: string[]): boolean => BUILTIN_VIEWS.includes(v) || pages.includes(v);

export interface HomeOut {
  background?: string;
  logo?: string;
  /** The logo in other languages, by language code. */
  logos?: Partial<Record<Lang, string>>;
  tile_frame?: { light?: string; dark?: string };
  tiles?: { view: string; title?: string; icon?: string; style?: "light" | "dark"; params?: { category?: string }; variants?: string[] }[];
}

/** Keeps only known fields and turns pack relative paths into absolute pack URLs; drops anything escaping the folder. */
export function projectHome(gameId: string, raw: unknown, pages: string[] = []): HomeOut | null {
  if (!isObj(raw)) return null;
  const url = (v: unknown): string | undefined => {
    if (typeof v !== "string" || !v || v.length > 200) return undefined;
    if (v.includes("..") || v.includes("\\") || v.includes("\0") || v.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(v)) return undefined;
    return `/packs/${gameId}/${v.replace(/^\.\//, "")}`;
  };
  const str = (v: unknown, n: number) => (typeof v === "string" && v.length <= n ? v : undefined);
  const out: HomeOut = {};
  const bg = url(raw.background);
  if (bg) out.background = bg;
  const logo = url(raw.logo);
  if (logo) out.logo = logo;
  if (isObj(raw.logos)) {
    const logos: NonNullable<HomeOut["logos"]> = {};
    for (const l of LANGS) {
      const u = Object.hasOwn(raw.logos, l) ? url(raw.logos[l]) : undefined;
      if (u) logos[l] = u;
    }
    if (Object.keys(logos).length) out.logos = logos;
  }
  if (isObj(raw.tile_frame)) {
    const light = url(raw.tile_frame.light);
    const dark = url(raw.tile_frame.dark);
    if (light || dark) out.tile_frame = { ...(light && { light }), ...(dark && { dark }) };
  }
  if (Array.isArray(raw.tiles)) {
    out.tiles = [];
    for (const t of raw.tiles.slice(0, 24)) {
      if (!isObj(t) || typeof t.view !== "string" || !isHomeView(t.view, pages)) continue;
      const tile: NonNullable<HomeOut["tiles"]>[number] = { view: t.view };
      const title = str(t.title, 64);
      if (title) tile.title = title;
      const icon = url(t.icon);
      if (icon) tile.icon = icon;
      if (t.style === "light" || t.style === "dark") tile.style = t.style;
      if (isObj(t.params) && str(t.params.category, 64)) tile.params = { category: t.params.category as string };
      if (Array.isArray(t.variants) && !badVariants(t.variants)) tile.variants = t.variants as string[];
      out.tiles.push(tile);
    }
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function validateList(pack: Record<string, unknown>, key: string, errs: string[]): void {
  const v = pack[key];
  if (v === undefined) {
    pack[key] = [];
    return;
  }
  if (!Array.isArray(v)) {
    errs.push(`${key} must be an array`);
    return;
  }
  const seen = new Set<string>();
  v.forEach((e, i) => {
    if (!isObj(e) || typeof e.id !== "string" || !ID_RE.test(e.id)) return void errs.push(`${key}[${i}]: bad id`);
    if (typeof e.title !== "string" || !e.title) errs.push(`${key}[${i}]: title required`);
    if (seen.has(e.id)) errs.push(`${key}[${i}]: duplicate id ${e.id}`);
    seen.add(e.id);
    if (e.variants !== undefined && badVariants(e.variants))
      errs.push(`${key}[${i}]: variants must be a non empty array of variant ids`);
    if (e.marker !== undefined) {
      const m = e.marker;
      if (!isObj(m) || typeof m.map_id !== "string" || typeof m.x !== "number" || typeof m.y !== "number")
        errs.push(`${key}[${i}]: bad marker`);
    }
    if (e.markers !== undefined) {
      if (!Array.isArray(e.markers)) errs.push(`${key}[${i}]: markers must be an array`);
      else
        e.markers.forEach((m, j) => {
          if (!isObj(m) || typeof m.map_id !== "string" || typeof m.x !== "number" || typeof m.y !== "number")
            errs.push(`${key}[${i}].markers[${j}]: bad marker`);
          else {
            if (m.detail !== undefined && typeof m.detail !== "string") errs.push(`${key}[${i}].markers[${j}]: bad detail`);
            if (m.variants !== undefined && badVariants(m.variants)) errs.push(`${key}[${i}].markers[${j}]: bad variants`);
          }
        });
    }
  });
}

/** Optional map fields: group, markers_src, transform, alt and the typed marker fields. */
function validateMap(m: Record<string, unknown>, i: number, errors: string[]): void {
  const at = `maps[${i}]`;
  if (m.group !== undefined && (typeof m.group !== "string" || m.group.length > 100)) errors.push(`${at}: bad group`);
  if (m.markers_src !== undefined && !safeRel(m.markers_src)) errors.push(`${at}: bad markers_src`);
  if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${at}: variants must be a non empty array of variant ids`);
  if (m.parent !== undefined && typeof m.parent !== "string") errors.push(`${at}: bad parent`);
  if (m.world !== undefined) {
    const w = m.world;
    if (!isObj(w) || ["k", "ox", "oy"].some((k) => typeof w[k] !== "number" || !Number.isFinite(w[k]))) errors.push(`${at}: world needs finite k, ox, oy`);
  }
  if (m.transform !== undefined) {
    const t = m.transform;
    if (!isObj(t) || ["sx", "ox", "sz", "oz"].some((k) => typeof t[k] !== "number" || !Number.isFinite(t[k]))) errors.push(`${at}: transform needs finite sx, ox, sz, oz`);
  }
  if (m.model !== undefined) {
    const d = m.model;
    const nums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));
    if (!isObj(d) || !safeRel(d.src) || !safeRel(d.tiles) || !nums([d.tile, d.layers], 2) || ![3, 4, 5].some((n) => nums(d.count, n)) || !nums(d.box, 4)) errors.push(`${at}: model needs src, tiles, tile, layers, count, box`);
    else if (m.transform === undefined) errors.push(`${at}: model needs transform`);
    else if ((d.front !== undefined && typeof d.front !== "boolean") || (d.tilt !== undefined && !nums([d.tilt], 1))) errors.push(`${at}: model has a bad front or tilt`);
    else if (d.during !== undefined && !(isObj(d.during) && Object.entries(d.during).every(([n, v]) => Number(n) >= 1 && Number(n) <= ((d.count as number[])[4] ?? 0) && duringOk(v)))) errors.push(`${at}: model has a bad during`);
  }
  if (m.alt !== undefined) {
    const a = m.alt;
    if (!isObj(a)) errors.push(`${at}: alt must be an object`);
    else {
      if (typeof a.group !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(a.group)) errors.push(`${at}: bad alt.group`);
      if (typeof a.label !== "string" || !a.label || a.label.length > 40) errors.push(`${at}: bad alt.label`);
      // Built-in icon names are plain words; anything else must be a safe pack path.
      if (a.icon !== undefined && !(typeof a.icon === "string" && (["sun", "moon", "sunset"].includes(a.icon) || safeRel(a.icon)))) errors.push(`${at}: bad alt.icon`);
      if (a.order !== undefined && (typeof a.order !== "number" || !Number.isFinite(a.order))) errors.push(`${at}: bad alt.order`);
    }
  }
  if (m.markers !== undefined) {
    if (!Array.isArray(m.markers)) return void errors.push(`${at}: markers must be an array`);
    m.markers.forEach((k, j) => {
      if (!isObj(k) || typeof k.x !== "number" || typeof k.y !== "number") return void errors.push(`${at}.markers[${j}]: x and y required`);
      if (k.kind !== undefined && typeof k.kind !== "string") errors.push(`${at}.markers[${j}]: bad kind`);
      if (k.detail !== undefined && typeof k.detail !== "string") errors.push(`${at}.markers[${j}]: bad detail`);
      if (k.when !== undefined && (typeof k.when !== "string" || k.when.length > 200)) errors.push(`${at}.markers[${j}]: bad when`);
      if (k.dest !== undefined && typeof k.dest !== "string") errors.push(`${at}.markers[${j}]: bad dest`);
      if (k.flag !== undefined && typeof k.flag !== "number") errors.push(`${at}.markers[${j}]: bad flag`);
      if (k.height !== undefined && !Number.isFinite(k.height)) errors.push(`${at}.markers[${j}]: bad height`);
      if (k.part !== undefined && !(Number.isInteger(k.part) && (k.part as number) >= 1)) errors.push(`${at}.markers[${j}]: bad part`);
      if (k.beyond !== undefined && !(Array.isArray(k.beyond) && k.beyond.length === 2 && k.beyond.every(Number.isFinite))) errors.push(`${at}.markers[${j}]: bad beyond`);
      if (k.flags !== undefined && (!Array.isArray(k.flags) || !k.flags.length || k.flags.some((f) => !isFlag(f)))) errors.push(`${at}.markers[${j}]: bad flags`);
      if (k.read !== undefined && !readOk(k.read)) errors.push(`${at}.markers[${j}]: bad read`);
      if (k.focus !== undefined && (typeof k.focus !== "string" || !ID_RE.test(k.focus))) errors.push(`${at}.markers[${j}]: bad focus`);
      if (k.icon !== undefined && !safeRel(k.icon)) errors.push(`${at}.markers[${j}]: bad icon`);
      if (k.variants !== undefined && badVariants(k.variants)) errors.push(`${at}.markers[${j}]: bad variants`);
      if (k.during !== undefined && !duringOk(k.during)) errors.push(`${at}.markers[${j}]: bad during`);
      if (k.timeline_only !== undefined && typeof k.timeline_only !== "boolean") errors.push(`${at}.markers[${j}]: bad timeline_only`);
      if (k.shown !== undefined && (!Array.isArray(k.shown) || !k.shown.length || k.shown.length > 8 || !k.shown.every((r) => readOk(r)))) errors.push(`${at}.markers[${j}]: bad shown`);
    });
  }
}

/** A marker's `during`: [from, to] pairs of finite numbers, from not past to. */
const duringOk = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.length <= 256 && v.every((r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[0] <= r[1]);

/** Breakdown, tier, label and flag checks (§8.1, §8.2). */
function validateExtras(raw: Record<string, unknown>, errors: string[]): void {
  if (raw.variant_labels !== undefined) {
    const v = raw.variant_labels;
    if (!isObj(v) || Object.entries(v).some(([k, l]) => !VARIANT_RE.test(k) || typeof l !== "string")) errors.push("variant_labels must map variant ids to strings");
  }
  if (raw.flags_read !== undefined && !flagReadOk(raw.flags_read)) errors.push("bad flags_read");
  if (raw.timeline !== undefined) {
    const tl = raw.timeline;
    const stopOk = (s: unknown) => isObj(s) && Number.isFinite(s.value) && typeof s.label === "string" && !!s.label && s.label.length <= 200 && (s.detail === undefined || (typeof s.detail === "string" && s.detail.length <= 400));
    if (!isObj(tl) || !readOk(tl.read) || !Array.isArray(tl.stops) || !tl.stops.length || tl.stops.length > 1000 || !tl.stops.every(stopOk))
      errors.push("timeline needs a read and 1 to 1000 stops with a value and a label");
    else if (tl.stops.some((s, i) => i > 0 && (s as { value: number }).value <= (tl.stops as { value: number }[])[i - 1].value)) errors.push("timeline stops must be in ascending order");
  }
  for (const k of ["milestones", "stats"]) {
    const l = raw[k];
    if (Array.isArray(l)) l.forEach((e, i) => isObj(e) && e.read !== undefined && !readOk(e.read) && errors.push(`${k}[${i}]: bad read`));
  }
  if (raw.marker_kinds !== undefined) {
    if (!Array.isArray(raw.marker_kinds) || raw.marker_kinds.length > 64) errors.push("marker_kinds must be an array of at most 64");
    else
      raw.marker_kinds.forEach((k, i) => {
        const str = (v: unknown) => v === undefined || (typeof v === "string" && !!v && v.length <= 64);
        if (!isObj(k) || typeof k.id !== "string" || !/^[a-z0-9_]{1,16}$/.test(k.id) || !k.label || !str(k.label) || !str(k.one)) return void errors.push(`marker_kinds[${i}]: id and label required`);
        if (k.icon !== undefined && !safeRel(k.icon)) errors.push(`marker_kinds[${i}]: bad icon`);
        if (k.color !== undefined && (typeof k.color !== "string" || !/^#[0-9a-fA-F]{3,8}$/.test(k.color))) errors.push(`marker_kinds[${i}]: bad color`);
        if (k.hidden !== undefined && typeof k.hidden !== "boolean") errors.push(`marker_kinds[${i}]: bad hidden`);
        if (k.spoiler !== undefined && !["plain", "name", "kind", "hide"].includes(k.spoiler as string)) errors.push(`marker_kinds[${i}]: bad spoiler`);
      });
  }
  if (raw.authoritative !== undefined && typeof raw.authoritative !== "boolean") errors.push("authoritative must be a boolean");
  if (raw.community !== undefined && typeof raw.community !== "boolean") errors.push("community must be a boolean");
  if (raw.goals_recent !== undefined && typeof raw.goals_recent !== "boolean") errors.push("goals_recent must be a boolean");
  if (raw.event_shots !== undefined && typeof raw.event_shots !== "boolean") errors.push("event_shots must be a boolean");
  if (raw.cloud_save !== undefined && typeof raw.cloud_save !== "boolean") {
    const cs = raw.cloud_save as Record<string, unknown> | null;
    const mb = cs && typeof cs === "object" && !Array.isArray(cs) ? cs.max_bytes : null;
    if (mb !== undefined && (typeof mb !== "number" || !Number.isInteger(mb) || mb < 1 || mb > 4 * 1024 * 1024)) errors.push("cloud_save must be a boolean or {max_bytes} up to 4 MiB");
    const slots = cs?.slots;
    if (slots !== undefined && (typeof slots !== "number" || !Number.isInteger(slots) || slots < 1 || slots > 16)) errors.push("cloud_save.slots must be 1 to 16");
    if (cs?.ext !== undefined && (typeof cs.ext !== "string" || !/^[a-z0-9]{1,8}$/.test(cs.ext))) errors.push("bad cloud_save.ext");
    if (cs?.preview !== undefined && badPreview(cs.preview)) errors.push("bad cloud_save.preview");
  }
  if (raw.play_time_stat !== undefined && (typeof raw.play_time_stat !== "string" || !ID_RE.test(raw.play_time_stat))) errors.push("bad play_time_stat");
  validateShowcase(raw.showcase, errors);
  let tables: Record<string, unknown> = {};
  if (raw.labels !== undefined) {
    if (!isObj(raw.labels)) errors.push("labels must be an object");
    else {
      tables = raw.labels;
      for (const [name, t] of Object.entries(raw.labels)) {
        if (!isObj(t) || Object.values(t).some((v) => typeof v !== "string")) errors.push(`labels.${name} must map keys to strings`);
        else if (Object.keys(t).some((k) => !ID_RE.test(k))) errors.push(`labels.${name}: bad key`);
      }
    }
  }
  if (Array.isArray(raw.milestones)) {
    raw.milestones.forEach((m, i) => {
      if (!isObj(m)) return;
      if (m.steps !== undefined) {
        const s = m.steps;
        if (!Array.isArray(s) || !s.length || s.length > 64 || s.some((v, j) => !Number.isInteger(v) || (v as number) < 1 || (j > 0 && (v as number) <= (s[j - 1] as number))))
          errors.push(`milestones[${i}]: steps must be ascending positive integers`);
        else if (m.total !== undefined && m.total !== s[s.length - 1]) errors.push(`milestones[${i}]: total must be the last step`);
      }
      if (m.per_day !== undefined) {
        if (typeof m.per_day !== "boolean") errors.push(`milestones[${i}]: per_day must be a boolean`);
        else if (m.per_day && (m.steps !== undefined || m.read !== undefined || m.total !== undefined)) errors.push(`milestones[${i}]: a per_day goal has no steps, read or total`);
      }
      if (m.lowers !== undefined && (typeof m.lowers !== "boolean" || (m.lowers && m.read === undefined))) errors.push(`milestones[${i}]: lowers must be a boolean, on a goal with a read`);
      if (m.start !== undefined && (!Number.isInteger(m.start) || (m.start as number) < 1)) errors.push(`milestones[${i}]: start must be a positive integer`);
      if (m.image !== undefined && !safeRel(m.image)) errors.push(`milestones[${i}]: bad image`);
      if (m.link !== undefined) {
        const l = m.link;
        if (!isObj(l) || typeof l.page !== "string" || !PAGE_ID_RE.test(l.page) || typeof l.id !== "string" || !ID_RE.test(l.id))
          errors.push(`milestones[${i}]: link needs a page id and an entry id`);
        else if (badParams(l.params)) errors.push(`milestones[${i}]: bad link params`);
      }
      if (m.pages !== undefined) {
        const p = m.pages;
        if (!Array.isArray(p) || p.length > 16 || p.some((v) => typeof v !== "string" || !PAGE_ID_RE.test(v)))
          errors.push(`milestones[${i}]: pages must be up to 16 page ids`);
      }
    });
  }
  if (!Array.isArray(raw.stats)) return;
  raw.stats.forEach((s, i) => {
    if (!isObj(s)) return;
    if (s.icon !== undefined && !safeRel(s.icon)) errors.push(`stats[${i}]: bad icon`);
    if (s.breakdown !== undefined) {
      const b = s.breakdown;
      if (!isObj(b)) return void errors.push(`stats[${i}]: breakdown must be an object`);
      if (b.labels !== undefined && (typeof b.labels !== "string" || !isObj(tables[b.labels]))) errors.push(`stats[${i}]: labels table "${String(b.labels)}" not found`);
      if (b.groups !== undefined) {
        if (!isObj(b.groups) || Object.entries(b.groups).some(([k, v]) => !ID_RE.test(k) || typeof v !== "string"))
          errors.push(`stats[${i}]: breakdown.groups must map ids to strings`);
      }
    }
    if (s.character !== undefined && (typeof s.character !== "string" || !ID_RE.test(s.character))) errors.push(`stats[${i}]: bad character`);
    for (const k of ["daily", "daily_total"]) if (s[k] !== undefined && typeof s[k] !== "boolean") errors.push(`stats[${i}]: ${k} must be a boolean`);
    if (s.tiers !== undefined) {
      const t = s.tiers;
      if (!Array.isArray(t) || !t.length || t.some((v, j) => typeof v !== "number" || !Number.isFinite(v) || (j > 0 && v <= (t[j - 1] as number))))
        errors.push(`stats[${i}]: tiers must be ascending numbers`);
    }
  });
}

const isFlag = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1_000_000;

/** Showcase tags are ids the database stores: they are never renamed once deployed (see the companion handoff). */
export const SHOWCASE_TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const SHOWCASE_KIND_RE = /^[a-z0-9_-]{1,16}$/;

function validateShowcase(s: unknown, errors: string[]): void {
  if (s === undefined) return;
  if (!isObj(s)) return void errors.push("showcase must be an object");
  const kinds = s.kinds;
  if (!Array.isArray(kinds) || kinds.length < 1 || kinds.length > 8 || kinds.some((k) => typeof k !== "string" || !SHOWCASE_KIND_RE.test(k) || k === "photo"))
    errors.push("showcase.kinds must be 1 to 8 kind ids (a-z, 0-9, _ -; not photo)");
  else if (new Set(kinds).size !== kinds.length) errors.push("showcase.kinds must be unique");
  if (s.photos !== undefined && typeof s.photos !== "boolean") errors.push("showcase.photos must be a boolean");
  const tags = s.tags;
  if (!Array.isArray(tags) || tags.length > 512 || tags.some((t) => typeof t !== "string" || !SHOWCASE_TAG_RE.test(t))) errors.push("showcase.tags must be up to 512 tag ids");
  else if (new Set(tags).size !== tags.length) errors.push("showcase.tags must be unique");
}

/** A map id may repeat when the entries name disjoint variants (one set of maps per release). */
function validateMapVariants(maps: unknown, errors: string[]): void {
  if (!Array.isArray(maps)) return;
  const byId = new Map<string, Set<string> | null>();
  maps.forEach((m, i) => {
    if (!isObj(m) || typeof m.id !== "string") return;
    const vs = Array.isArray(m.variants) ? (m.variants.filter((x) => typeof x === "string") as string[]) : null;
    const seen = byId.get(m.id);
    if (seen === undefined) return void byId.set(m.id, vs && new Set(vs));
    if (seen === null || vs === null || vs.some((v) => seen.has(v))) return void errors.push(`maps[${i}]: duplicate id ${m.id} without disjoint variants`);
    vs.forEach((v) => seen.add(v));
  });
}

/** Overview files; a variant may have several (a dungeon apart from the world). */
function validateOverview(ov: unknown, errors: string[]): void {
  if (ov === undefined) return;
  if (!Array.isArray(ov)) return void errors.push("overview must be an array");
  ov.forEach((e, i) => {
    const at = `overview[${i}]`;
    if (!isObj(e) || !safeRel(e.src)) return void errors.push(`${at}: src must be a safe relative path`);
    if (e.variants !== undefined && badVariants(e.variants)) errors.push(`${at}: variants must be a non empty array of variant ids`);
  });
}

/** Returns the validated pack or a list of errors. */
export function validatePack(raw: unknown, folder: string): { pack?: Pack; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { errors: ["pack.json must be an object"] };
  if (raw.schema !== 1) errors.push("schema must be 1");
  if (typeof raw.id !== "string" || !GAME_RE.test(raw.id)) errors.push("bad id");
  else if (raw.id !== folder) errors.push(`id "${raw.id}" does not match folder "${folder}"`);
  if (typeof raw.title !== "string" || !raw.title) errors.push("title required");
  for (const k of ["categories", "milestones", "stats", "achievements"]) validateList(raw, k, errors);
  if (raw.maps === undefined) raw.maps = [];
  else if (!Array.isArray(raw.maps)) errors.push("maps must be an array");
  else
    raw.maps.forEach((m, i) => {
      if (!isObj(m) || typeof m.id !== "string" || typeof m.image !== "string") return void errors.push(`maps[${i}]: id and image required`);
      validateMap(m, i, errors);
    });
  validateMapVariants(raw.maps, errors);
  validateOverview(raw.overview, errors);
  if (raw.default_variant !== undefined && (typeof raw.default_variant !== "string" || !VARIANT_RE.test(raw.default_variant))) errors.push("bad default_variant");
  validateExtras(raw, errors);
  validatePages(raw.pages, errors);
  if (raw.theme !== undefined && !isObj(raw.theme)) errors.push("theme must be an object");
  return errors.length ? { errors } : { pack: raw as unknown as Pack, errors };
}

/** Every variant the pack names anywhere, default first, with its display name. */
const variantsMemo = new WeakMap<Pack, { id: string; label: string }[]>();
export function packVariants(pack: Pack): { id: string; label: string }[] {
  const hit = variantsMemo.get(pack);
  if (hit) return hit;
  const ids = new Set<string>();
  if (pack.default_variant) ids.add(pack.default_variant);
  for (const k of Object.keys(pack.variant_labels ?? {})) ids.add(k);
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (k === "variants" && Array.isArray(x)) for (const id of x) if (typeof id === "string" && VARIANT_RE.test(id)) ids.add(id);
      walk(x);
    }
  };
  walk([pack.categories, pack.milestones, pack.stats, pack.achievements, pack.maps, pack.overview, pack.pages, pack.home]);
  const out = [...ids].map((id) => ({ id, label: pack.variant_labels?.[id] ?? id }));
  variantsMemo.set(pack, out);
  return out;
}

export class PackRegistry {
  private packs = new Map<string, Pack>();
  private strings = new Map<string, Map<Lang, LoadedStrings>>();
  constructor(
    private dir: string,
    private log: (level: "info" | "warn" | "error", msg: string) => void = () => {},
  ) {
    this.load();
  }
  get dirPath(): string {
    return this.dir;
  }
  load(): void {
    const next = new Map<string, Pack>();
    const nextStrings = new Map<string, Map<Lang, LoadedStrings>>();
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      this.log("warn", `packs dir not readable: ${this.dir}`);
    }
    for (const name of names) {
      const f = path.join(this.dir, name, "pack.json");
      if (!fs.existsSync(f)) continue;
      try {
        const bytes = fs.readFileSync(f);
        const { pack, errors } = validatePack(JSON.parse(bytes.toString("utf8")), name);
        if (!pack) {
          this.log("error", `pack ${name} rejected: ${errors.join("; ")}`);
          continue;
        }
        // markers_src and overview files are checked too, so a missing one shows up at load time.
        for (const asset of [pack.icon, ...pack.maps.flatMap((m) => [m.image, m.markers_src, m.model?.src, m.model?.tiles, m.alt?.icon && safeRel(m.alt.icon) && !/^(sun|moon|sunset)$/.test(m.alt.icon) ? m.alt.icon : undefined]), ...(pack.overview ?? []).map((o) => o.src)]) {
          if (asset && !fs.existsSync(path.join(this.dir, name, asset))) this.log("warn", `pack ${name}: missing file ${asset}`);
        }
        pack.catalogue_version = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
        next.set(name, pack);
        try {
          const st = loadPackStrings(path.join(this.dir, name), (l, m) => this.log(l, `pack ${name}: ${m}`));
          if (st.size) nextStrings.set(name, st);
        } catch (e) {
          this.log("warn", `pack ${name}: strings unreadable: ${(e as Error).message}`);
        }
      } catch (e) {
        this.log("error", `pack ${name} unreadable: ${(e as Error).message}`);
      }
    }
    this.packs = next;
    this.strings = nextStrings;
    this.log("info", `loaded ${next.size} pack(s)`);
  }
  get(id: string): Pack | undefined {
    return this.packs.get(id);
  }
  /** Merged strings of a pack, by language. */
  stringsFor(id: string): Map<Lang, LoadedStrings> | undefined {
    return this.strings.get(id);
  }
  ids(): string[] {
    return [...this.packs.keys()];
  }
}
