import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { GAME_RE, ID_RE } from "./util.js";
import { loadPackStrings, type Lang, type LoadedStrings } from "./strings.js";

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
  /** Stat shown in the stats page Collection section. */
  collection?: boolean;
  source?: "pack" | "runtime";
  /** Stat whose value is an object of per key numbers (§8.2). */
  breakdown?: { labels?: string; groups?: Record<string, string> };
  /** Ascending thresholds shown as progress to the next one. */
  tiers?: number[];
  /** Party character id the stat is about (hidden with them, spoilers). */
  character?: string;
  /** Shown only for these game variants ("360", "ps3"); absent means always. */
  variants?: string[];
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
  theme?: Record<string, string>;
  categories: Entry[];
  milestones: Entry[];
  stats: Entry[];
  achievements: Entry[];
  maps: { id: string; title?: string; image: string; width?: number; height?: number; markers?: unknown[]; variants?: string[]; group?: string; markers_src?: string; transform?: { sx: number; ox: number; sz: number; oz: number }; alt?: { group: string; label: string; icon?: string; order?: number } }[];
  /** Pack relative world overview files, one per variant set (spec 4). */
  overview?: { src: string; variants?: string[] }[];
  /** Variant assumed when a device has not reported one (e.g. "360"). */
  default_variant?: string;
  /** Capture variants the game can produce on request, e.g. ["full", "no_ui"]. */
  screenshot_variants?: string[];
  /** Landing screen of the PWA; every path is relative to the pack folder. */
  home?: unknown;
  /** The pack is the only source of truth: device definitions and unknown keys are dropped. */
  authoritative?: boolean;
  /** label tables for breakdown keys: table name to key to display text. */
  labels?: Record<string, Record<string, string>>;
  /** A list of things to do somewhere, each with rewards earned by holding items (§4.3). */
  challenges?: Challenges;
  /** Every weapon, armor piece and accessory with where to find it (§4.4). */
  equipment?: Equipment;
  /** The Party screen's roster (§4.5). */
  party?: PartyRoster;
  /** The in-game photo album's title and grade tiers (§4.6). */
  album?: Album;
  /** Id of the stat holding play time in seconds, used for the per day summary. */
  play_time_stat?: string;
  /** Icons of the stats page Collection rows the app computes itself (session_rewards, equipment_found). */
  collection?: Record<string, string>;
  /** False turns off community numbers for this game. */
  community?: boolean;
  /** First 16 hex chars of the SHA-256 of the pack.json bytes; set by the registry. */
  catalogue_version: string;
}

export interface ChallengeReward {
  title?: string;
  /** Names the reward by a milestone's title instead of `title`. */
  milestone?: string;
  /** What is given instead when the reward cannot be (for example, already owned). */
  instead?: string;
  /** Pack relative image shown before the name. */
  icon?: string;
  /** Game flag set once the reward was collected. */
  flag?: number;
  /** Rank of the result that earns it, 1 the best. */
  tier: number;
  /** Milestone ids of the items that earn it. */
  items: string[];
  variants?: string[];
}

export interface ChallengeEntry {
  id: string;
  title: string;
  subtitle?: string;
  variants?: string[];
  markers?: { map_id: string; x: number; y: number; variants?: string[] }[];
  rewards: ChallengeReward[];
}

export interface Challenges {
  title?: string;
  description?: string;
  /** Milestone id to the flag that says the loaded save holds that item. */
  held?: Record<string, number>;
  entries: ChallengeEntry[];
}

export interface EquipmentSource {
  kind: string;
  title: string;
  /** Game flag set once this source was looted. */
  flag?: number;
  /** Id of the challenges entry for a session reward. */
  challenge?: string;
  markers?: { map_id: string; x: number; y: number; variants?: string[] }[];
  variants?: string[];
}

export interface EquipmentEntry {
  id: string;
  title: string;
  group: string;
  icon?: string;
  owners?: string[];
  variant_owners?: Record<string, string[]>;
  order?: number;
  sources?: EquipmentSource[];
  variants?: string[];
}

export interface Equipment {
  title?: string;
  groups: { id: string; title: string }[];
  entries: EquipmentEntry[];
}

export interface PartyMagic {
  id: number;
  name: string;
  kind: "light" | "dark";
  /** Character level at which it is learned. */
  level: number;
  /** Echo cost. */
  echoes?: number;
  icon?: string;
  variants?: string[];
}

export interface PartyCharacter {
  id: string;
  name: string;
  portrait: string;
  portrait_big?: string;
  /** Milestone done once the character has joined. */
  joined?: string;
  variants?: string[];
  /** In display order. */
  magic: PartyMagic[];
}

/** Every character of the release with the magic they learn (§4.5). */
export interface PartyRoster {
  title?: string;
  characters: PartyCharacter[];
}

export interface AlbumGrade {
  id: number;
  name: string;
  icon?: string;
}

/** Title and grade tiers of an in-game photo album (§4.6). */
export interface Album {
  title?: string;
  /** Show the album as a tab of the screenshots view instead of its own tile. */
  in_photos?: boolean;
  grades?: AlbumGrade[];
}

/** The album block as sent to the PWA: grade icons become absolute pack URLs. */
export function albumOut(gameId: string, a: Album | undefined): Album | null {
  if (!a) return null;
  return {
    ...(a.title !== undefined ? { title: a.title } : {}),
    ...(a.in_photos ? { in_photos: true } : {}),
    grades: (a.grades ?? []).map((g) => ({ id: g.id, name: g.name, ...(g.icon ? { icon: `/packs/${gameId}/${g.icon}` } : {}) })),
  };
}

export const HOME_VIEWS = ["album", "overview", "goals", "stats", "trophies", "photos", "map", "community", "party", "settings", "timeline", "challenges", "equipment"];

export interface HomeOut {
  background?: string;
  logo?: string;
  tile_frame?: { light?: string; dark?: string };
  tiles?: { view: string; title?: string; icon?: string; style?: "light" | "dark"; params?: { category?: string }; variants?: string[] }[];
}

/** Keeps only known fields and turns pack relative paths into absolute pack URLs; drops anything escaping the folder. */
export function projectHome(gameId: string, raw: unknown): HomeOut | null {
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
  if (isObj(raw.tile_frame)) {
    const light = url(raw.tile_frame.light);
    const dark = url(raw.tile_frame.dark);
    if (light || dark) out.tile_frame = { ...(light && { light }), ...(dark && { dark }) };
  }
  if (Array.isArray(raw.tiles)) {
    out.tiles = [];
    for (const t of raw.tiles.slice(0, 24)) {
      if (!isObj(t) || typeof t.view !== "string" || !HOME_VIEWS.includes(t.view)) continue;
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

const safeRel = (v: unknown): v is string =>
  typeof v === "string" && !!v && v.length <= 200 && !v.includes("..") && !v.includes("\\") && !v.includes("\0") && !v.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(v);

/** Optional map fields: group, markers_src, transform, alt and the typed marker fields. */
function validateMap(m: Record<string, unknown>, i: number, errors: string[]): void {
  const at = `maps[${i}]`;
  if (m.group !== undefined && (typeof m.group !== "string" || m.group.length > 100)) errors.push(`${at}: bad group`);
  if (m.markers_src !== undefined && !safeRel(m.markers_src)) errors.push(`${at}: bad markers_src`);
  if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${at}: variants must be a non empty array of variant ids`);
  if (m.transform !== undefined) {
    const t = m.transform;
    if (!isObj(t) || ["sx", "ox", "sz", "oz"].some((k) => typeof t[k] !== "number" || !Number.isFinite(t[k]))) errors.push(`${at}: transform needs finite sx, ox, sz, oz`);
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
      if (k.dest !== undefined && typeof k.dest !== "string") errors.push(`${at}.markers[${j}]: bad dest`);
      if (k.flag !== undefined && typeof k.flag !== "number") errors.push(`${at}.markers[${j}]: bad flag`);
      if (k.flags !== undefined && (!Array.isArray(k.flags) || !k.flags.length || k.flags.some((f) => !isFlag(f)))) errors.push(`${at}.markers[${j}]: bad flags`);
      if (k.challenge !== undefined && (typeof k.challenge !== "string" || !ID_RE.test(k.challenge))) errors.push(`${at}.markers[${j}]: bad challenge`);
      if (k.icon !== undefined && !safeRel(k.icon)) errors.push(`${at}.markers[${j}]: bad icon`);
      if (k.variants !== undefined && badVariants(k.variants)) errors.push(`${at}.markers[${j}]: bad variants`);
    });
  }
}

/** Breakdown, tier, label and flag checks (§8.1, §8.2). */
function validateExtras(raw: Record<string, unknown>, errors: string[]): void {
  if (raw.authoritative !== undefined && typeof raw.authoritative !== "boolean") errors.push("authoritative must be a boolean");
  if (raw.community !== undefined && typeof raw.community !== "boolean") errors.push("community must be a boolean");
  if (raw.collection !== undefined && (!isObj(raw.collection) || Object.values(raw.collection).some((v) => !safeRel(v)))) errors.push("bad collection");
  if (raw.play_time_stat !== undefined && (typeof raw.play_time_stat !== "string" || !ID_RE.test(raw.play_time_stat))) errors.push("bad play_time_stat");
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
      if (isObj(m) && m.image !== undefined && !safeRel(m.image)) errors.push(`milestones[${i}]: bad image`);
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
    if (s.tiers !== undefined) {
      const t = s.tiers;
      if (!Array.isArray(t) || !t.length || t.some((v, j) => typeof v !== "number" || !Number.isFinite(v) || (j > 0 && v <= (t[j - 1] as number))))
        errors.push(`stats[${i}]: tiers must be ascending numbers`);
    }
  });
}

const isFlag = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1_000_000;

function validateChallenges(c: unknown, errors: string[]): void {
  if (c === undefined) return;
  if (!isObj(c)) return void errors.push("challenges must be an object");
  for (const k of ["title", "description"]) if (c[k] !== undefined && typeof c[k] !== "string") errors.push(`challenges.${k} must be a string`);
  if (c.held !== undefined && (!isObj(c.held) || Object.entries(c.held).some(([k, v]) => !ID_RE.test(k) || !isFlag(v))))
    errors.push("challenges.held must map milestone ids to flags");
  if (!Array.isArray(c.entries)) return void errors.push("challenges.entries must be an array");
  const seen = new Set<string>();
  c.entries.forEach((e, i) => {
    const at = `challenges.entries[${i}]`;
    if (!isObj(e) || typeof e.id !== "string" || !ID_RE.test(e.id)) return void errors.push(`${at}: bad id`);
    if (typeof e.title !== "string" || !e.title) errors.push(`${at}: title required`);
    if (e.subtitle !== undefined && typeof e.subtitle !== "string") errors.push(`${at}: bad subtitle`);
    if (e.variants !== undefined && badVariants(e.variants)) errors.push(`${at}: bad variants`);
    const key = `${e.id}|${Array.isArray(e.variants) ? e.variants.join(",") : ""}`;
    if (seen.has(key)) errors.push(`${at}: duplicate id ${e.id}`);
    seen.add(key);
    if (e.markers !== undefined) {
      if (!Array.isArray(e.markers)) errors.push(`${at}: markers must be an array`);
      else
        e.markers.forEach((m, j) => {
          if (!isObj(m) || typeof m.map_id !== "string" || typeof m.x !== "number" || typeof m.y !== "number") errors.push(`${at}.markers[${j}]: bad marker`);
          else if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${at}.markers[${j}]: bad variants`);
        });
    }
    if (!Array.isArray(e.rewards)) return void errors.push(`${at}: rewards must be an array`);
    e.rewards.forEach((r, j) => {
      const rt = `${at}.rewards[${j}]`;
      if (!isObj(r)) return void errors.push(`${rt}: must be an object`);
      if (typeof r.title !== "string" && typeof r.milestone !== "string") errors.push(`${rt}: title or milestone required`);
      if (r.title !== undefined && typeof r.title !== "string") errors.push(`${rt}: bad title`);
      if (r.milestone !== undefined && (typeof r.milestone !== "string" || !ID_RE.test(r.milestone))) errors.push(`${rt}: bad milestone`);
      if (r.instead !== undefined && typeof r.instead !== "string") errors.push(`${rt}: bad instead`);
      if (r.icon !== undefined && !safeRel(r.icon)) errors.push(`${rt}: bad icon`);
      if (r.flag !== undefined && !isFlag(r.flag)) errors.push(`${rt}: bad flag`);
      if (typeof r.tier !== "number" || !Number.isInteger(r.tier) || r.tier < 1) errors.push(`${rt}: tier must be a positive integer`);
      if (!Array.isArray(r.items) || r.items.some((x) => typeof x !== "string" || !ID_RE.test(x))) errors.push(`${rt}: items must be milestone ids`);
      if (r.variants !== undefined && badVariants(r.variants)) errors.push(`${rt}: bad variants`);
    });
  });
}

function validateEquipment(q: unknown, errors: string[]): void {
  if (q === undefined) return;
  if (!isObj(q)) return void errors.push("equipment must be an object");
  if (q.title !== undefined && typeof q.title !== "string") errors.push("equipment.title must be a string");
  if (!Array.isArray(q.groups) || !Array.isArray(q.entries)) return void errors.push("equipment: groups and entries must be arrays");
  const groups = new Set<string>();
  q.groups.forEach((g, i) => {
    if (!isObj(g) || typeof g.id !== "string" || !ID_RE.test(g.id) || typeof g.title !== "string" || !g.title) return void errors.push(`equipment.groups[${i}]: id and title required`);
    if (groups.has(g.id)) errors.push(`equipment.groups[${i}]: duplicate id ${g.id}`);
    groups.add(g.id);
  });
  const seen = new Set<string>();
  q.entries.forEach((e, i) => {
    const at = `equipment.entries[${i}]`;
    if (!isObj(e) || typeof e.id !== "string" || !ID_RE.test(e.id)) return void errors.push(`${at}: bad id`);
    if (typeof e.title !== "string" || !e.title) errors.push(`${at}: title required`);
    if (seen.has(e.id)) errors.push(`${at}: duplicate id ${e.id}`);
    seen.add(e.id);
    if (typeof e.group !== "string" || !groups.has(e.group)) errors.push(`${at}: unknown group`);
    if (e.icon !== undefined && !safeRel(e.icon)) errors.push(`${at}: bad icon`);
    if (e.order !== undefined && (typeof e.order !== "number" || !Number.isFinite(e.order))) errors.push(`${at}: bad order`);
    if (e.variant_owners !== undefined && (!isObj(e.variant_owners) || Object.values(e.variant_owners).some((l) => !Array.isArray(l) || l.some((o) => typeof o !== "string" || !o)))) errors.push(`${at}: variant_owners must map variants to lists of names`);
    if (e.owners !== undefined && (!Array.isArray(e.owners) || e.owners.some((o) => typeof o !== "string" || !o))) errors.push(`${at}: owners must be a list of names`);
    if (e.variants !== undefined && badVariants(e.variants)) errors.push(`${at}: bad variants`);
    if (e.sources === undefined) return;
    if (!Array.isArray(e.sources)) return void errors.push(`${at}: sources must be an array`);
    e.sources.forEach((s, j) => {
      const st = `${at}.sources[${j}]`;
      if (!isObj(s)) return void errors.push(`${st}: must be an object`);
      if (typeof s.kind !== "string" || !ID_RE.test(s.kind)) errors.push(`${st}: bad kind`);
      if (typeof s.title !== "string" || !s.title) errors.push(`${st}: title required`);
      if (s.flag !== undefined && !isFlag(s.flag)) errors.push(`${st}: bad flag`);
      if (s.challenge !== undefined && (typeof s.challenge !== "string" || !ID_RE.test(s.challenge))) errors.push(`${st}: bad challenge`);
      if (s.variants !== undefined && badVariants(s.variants)) errors.push(`${st}: bad variants`);
      if (s.markers === undefined) return;
      if (!Array.isArray(s.markers)) return void errors.push(`${st}: markers must be an array`);
      s.markers.forEach((m, k) => {
        if (!isObj(m) || typeof m.map_id !== "string" || typeof m.x !== "number" || typeof m.y !== "number") errors.push(`${st}.markers[${k}]: bad marker`);
        else if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${st}.markers[${k}]: bad variants`);
      });
    });
  });
}

function validateAlbum(q: unknown, errors: string[]): void {
  if (q === undefined) return;
  if (!isObj(q)) return void errors.push("album must be an object");
  if (q.title !== undefined && (typeof q.title !== "string" || q.title.length > 100)) errors.push("album.title must be a string of at most 100 chars");
  if (q.in_photos !== undefined && typeof q.in_photos !== "boolean") errors.push("album.in_photos must be a boolean");
  if (q.grades === undefined) return;
  if (!Array.isArray(q.grades) || q.grades.length > 32) return void errors.push("album.grades must be an array of at most 32");
  const ids = new Set<number>();
  q.grades.forEach((g, i) => {
    const at = `album.grades[${i}]`;
    if (!isObj(g) || typeof g.id !== "number" || !Number.isInteger(g.id) || g.id < 0 || g.id > 99) return void errors.push(`${at}: id must be an integer from 0 to 99`);
    if (ids.has(g.id)) errors.push(`${at}: duplicate id ${g.id}`);
    ids.add(g.id);
    if (typeof g.name !== "string" || !g.name || g.name.length > 100) errors.push(`${at}: name required`);
    if (g.icon !== undefined && !safeRel(g.icon)) errors.push(`${at}: bad icon`);
  });
}

function validateParty(q: unknown, errors: string[]): void {
  if (q === undefined) return;
  if (!isObj(q)) return void errors.push("party must be an object");
  if (q.title !== undefined && typeof q.title !== "string") errors.push("party.title must be a string");
  if (!Array.isArray(q.characters)) return void errors.push("party.characters must be an array");
  const ids = new Set<string>();
  q.characters.forEach((c, i) => {
    const at = `party.characters[${i}]`;
    if (!isObj(c) || typeof c.id !== "string" || !ID_RE.test(c.id)) return void errors.push(`${at}: bad id`);
    if (ids.has(c.id)) errors.push(`${at}: duplicate id ${c.id}`);
    ids.add(c.id);
    if (typeof c.name !== "string" || !c.name) errors.push(`${at}: name required`);
    if (!safeRel(c.portrait)) errors.push(`${at}: bad portrait`);
    if (c.portrait_big !== undefined && !safeRel(c.portrait_big)) errors.push(`${at}: bad portrait_big`);
    if (c.joined !== undefined && (typeof c.joined !== "string" || !ID_RE.test(c.joined))) errors.push(`${at}: bad joined`);
    if (c.variants !== undefined && badVariants(c.variants)) errors.push(`${at}: bad variants`);
    if (!Array.isArray(c.magic)) return void errors.push(`${at}: magic must be an array`);
    const mids = new Map<number, Set<string> | null>();
    c.magic.forEach((m, j) => {
      const mt = `${at}.magic[${j}]`;
      if (!isObj(m)) return void errors.push(`${mt}: must be an object`);
      if (typeof m.id !== "number" || !Number.isInteger(m.id) || m.id < 0) errors.push(`${mt}: bad id`);
      else {
        // A release specific row may repeat an id when the variants are disjoint.
        const vs = Array.isArray(m.variants) ? new Set(m.variants.filter((x): x is string => typeof x === "string")) : null;
        const seen = mids.get(m.id);
        if (seen === undefined) mids.set(m.id, vs);
        else if (seen === null || vs === null || [...vs].some((v) => seen.has(v))) errors.push(`${mt}: duplicate id ${m.id} without disjoint variants`);
        else vs.forEach((v) => seen.add(v));
      }
      if (typeof m.name !== "string" || !m.name) errors.push(`${mt}: name required`);
      if (m.kind !== "light" && m.kind !== "dark") errors.push(`${mt}: kind must be light or dark`);
      if (typeof m.level !== "number" || !Number.isInteger(m.level) || m.level < 1 || m.level > 99) errors.push(`${mt}: level must be 1 to 99`);
      if (m.echoes !== undefined && (typeof m.echoes !== "number" || !Number.isInteger(m.echoes) || m.echoes < 0)) errors.push(`${mt}: bad echoes`);
      if (m.icon !== undefined && !safeRel(m.icon)) errors.push(`${mt}: bad icon`);
      if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${mt}: bad variants`);
    });
  });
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
  validateChallenges(raw.challenges, errors);
  validateEquipment(raw.equipment, errors);
  validateParty(raw.party, errors);
  validateAlbum(raw.album, errors);
  if (raw.theme !== undefined && !isObj(raw.theme)) errors.push("theme must be an object");
  return errors.length ? { errors } : { pack: raw as unknown as Pack, errors };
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
        for (const asset of [pack.icon, ...pack.maps.flatMap((m) => [m.image, m.markers_src, m.alt?.icon && safeRel(m.alt.icon) && !/^(sun|moon|sunset)$/.test(m.alt.icon) ? m.alt.icon : undefined]), ...(pack.overview ?? []).map((o) => o.src)]) {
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
