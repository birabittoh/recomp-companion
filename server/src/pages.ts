import { ID_RE } from "./util.js";

/**
 * Pack pages (spec 4.3): each page is a module the pack registers with its own data. The module
 * defines what a page type does; the pack says what it is called and what its entries mean.
 */

export interface Link {
  page: string;
  id: string;
}

export interface PackMarker {
  map_id: string;
  x: number;
  y: number;
  variants?: string[];
}

export interface EventRule {
  /** Event kind stored and matched against shot triggers; defaults to the page id. */
  kind?: string;
  /** Shown on the timeline beside the event. */
  label: string;
  /** Checklist pages: an item event recorded this many seconds before the flag folds into it. */
  merge_s?: number;
}

export interface CollectionRow {
  title: string;
  icon?: string;
}

interface PageBase {
  id: string;
  title?: string;
  variants?: string[];
  events?: EventRule;
  collection?: CollectionRow;
}

export interface ChecklistReward {
  title?: string;
  /** Named by this milestone's title instead of `title`; such a reward leaves its event to the milestone. */
  milestone?: string;
  instead?: string;
  icon?: string;
  /** Game flag set once collected. */
  flag?: number;
  /** Rank of the result that earns it, 1 the best. */
  tier: number;
  /** Milestone ids of what earns it. */
  items: string[];
  /** Another page's entry this reward is (an item it gives). */
  link?: Link;
  variants?: string[];
}

export interface ChecklistEntry {
  id: string;
  title: string;
  subtitle?: string;
  variants?: string[];
  markers?: PackMarker[];
  rewards: ChecklistReward[];
}

export interface ChecklistPage extends PageBase {
  type: "checklist";
  description?: string;
  /** Heading over the milestones that earn a reward. */
  items_title?: string;
  /** Short display text per milestone id. */
  labels?: Record<string, string>;
  /** Milestone id to the flag that says the loaded save holds it. */
  held?: Record<string, number>;
  entries: ChecklistEntry[];
}

export interface ItemSource {
  kind: string;
  title: string;
  flag?: number;
  link?: Link;
  markers?: PackMarker[];
  variants?: string[];
}

export interface ItemEntry {
  /** Matched against the game's inventory. */
  id: string;
  title: string;
  group: string;
  icon?: string;
  /** Roster character names that can use it. */
  owners?: string[];
  variant_owners?: Record<string, string[]>;
  order?: number;
  sources?: ItemSource[];
  variants?: string[];
}

export interface ItemsPage extends PageBase {
  type: "items";
  groups: { id: string; title: string }[];
  /** Display text per source kind. */
  kinds?: Record<string, string>;
  entries: ItemEntry[];
}

export interface Ability {
  id: number;
  name: string;
  kind?: string;
  /** Level at which it is learned. */
  level: number;
  icon?: string;
  /** Extra values shown as "<label>: <value>", labelled by the page's `ability_fields`. */
  fields?: Record<string, number | string>;
  variants?: string[];
}

export interface RosterCharacter {
  id: string;
  name: string;
  portrait: string;
  portrait_big?: string;
  /** Milestone done once the character has joined. */
  joined?: string;
  variants?: string[];
  abilities: Ability[];
  /** Milestones listed on the character page, e.g. their outfits. */
  milestones?: string[];
}

export interface AbilityKind {
  id: string;
  title: string;
  /** Built-in `sun`, `moon` or a pack relative image. */
  icon?: string;
  shape?: "circle" | "diamond" | "square" | "triangle";
  color?: string;
}

export interface Gauge {
  /** Member answer keys of the current and full value. */
  value: string;
  max: string;
  label: string;
  /** Colours spread over the whole track, left to right. */
  colors?: string[];
}

export interface RosterPage extends PageBase {
  type: "roster";
  /** Live request kind the running game answers with its members. */
  request?: string;
  /** Items page whose entries name these characters as owners. */
  items?: string;
  characters: RosterCharacter[];
  ability_kinds?: AbilityKind[];
  ability_fields?: { id: string; label: string }[];
  abilities_title?: string;
  /** Heading of the characters' `milestones` section. */
  milestones_title?: string;
  /** Ascending totals: levels[i] is the experience at which level i + 1 starts. */
  levels?: number[];
  gauges?: Gauge[];
}

export interface Cond {
  field: string;
  min?: number;
  max?: number;
}

export interface AlbumField {
  id: string;
  label?: string;
  format?: "number" | "percent" | "label";
  /** format "label": the value (as a string) to its display name and icon. */
  labels?: Record<string, { name: string; icon?: string }>;
  show_when?: Cond;
}

export interface AlbumEffect {
  field: string;
  kind: "veil" | "desaturate" | "blur";
  color?: string;
  invert?: boolean;
}

export interface AlbumPage extends PageBase {
  type: "album";
  fields?: AlbumField[];
  image?: { effects?: AlbumEffect[]; transition_s?: number; save_when?: Cond; pending_label?: string };
}

/** Drawn by a component the app's extension registers; the module passes `data` through untouched. */
export interface CustomPage extends PageBase {
  type: "custom";
  component: string;
  data?: Record<string, unknown>;
}

export type Page = ChecklistPage | ItemsPage | RosterPage | AlbumPage | CustomPage;

/** Built-in views; a page id may not take one of these routes. */
export const BUILTIN_VIEWS = ["overview", "goals", "stats", "trophies", "photos", "map", "community", "settings", "timeline"];
const LEGACY_VIEWS = ["milestones", "achievements", "shots", "maps"];
export const PAGE_ID_RE = /^[a-z0-9_-]{1,32}$/;
const KIND_RE = /^[a-z0-9_]{1,32}$/;
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const VARIANT_RE = /^[a-z0-9_-]{1,16}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFlag = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1_000_000;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const badVariants = (v: unknown): boolean => !Array.isArray(v) || !v.length || v.some((x) => typeof x !== "string" || !VARIANT_RE.test(x));
export const safeRel = (v: unknown): v is string =>
  typeof v === "string" && !!v && v.length <= 200 && !v.includes("..") && !v.includes("\\") && !v.includes("\0") && !v.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(v);
const optStr = (v: unknown, max = 200): boolean => v === undefined || (typeof v === "string" && v.length <= max);

function markersOk(ms: unknown, at: string, errors: string[]): void {
  if (ms === undefined) return;
  if (!Array.isArray(ms)) return void errors.push(`${at}: markers must be an array`);
  ms.forEach((m, j) => {
    if (!isObj(m) || typeof m.map_id !== "string" || typeof m.x !== "number" || typeof m.y !== "number") errors.push(`${at}.markers[${j}]: bad marker`);
    else if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${at}.markers[${j}]: bad variants`);
  });
}

/** A link's optional query parameters: up to 4 short ones. */
export function badParams(p: unknown): boolean {
  if (p === undefined) return false;
  return !isObj(p) || Object.keys(p).length > 4 || Object.entries(p).some(([k, v]) => !PAGE_ID_RE.test(k) || typeof v !== "string" || !ID_RE.test(v));
}

function linkOk(l: unknown, at: string, ids: Set<string>, errors: string[]): void {
  if (l === undefined) return;
  if (!isObj(l) || typeof l.page !== "string" || !ids.has(l.page) || typeof l.id !== "string" || !ID_RE.test(l.id)) errors.push(`${at}: link needs an existing page and an id`);
  else if (badParams(l.params)) errors.push(`${at}: bad link params`);
}

function condOk(c: unknown, at: string, errors: string[]): void {
  if (c === undefined) return;
  if (!isObj(c) || typeof c.field !== "string" || !ID_RE.test(c.field) || (c.min !== undefined && !isNum(c.min)) || (c.max !== undefined && !isNum(c.max))) errors.push(`${at}: needs a field and numeric min or max`);
}

function baseOk(p: Record<string, unknown>, at: string, errors: string[]): void {
  if (!optStr(p.title, 100)) errors.push(`${at}: bad title`);
  if (p.variants !== undefined && badVariants(p.variants)) errors.push(`${at}: bad variants`);
  if (p.events !== undefined) {
    const e = p.events;
    if (!isObj(e) || typeof e.label !== "string" || !e.label || e.label.length > 64) errors.push(`${at}.events: label required`);
    else {
      if (e.kind !== undefined && (typeof e.kind !== "string" || !KIND_RE.test(e.kind) || e.kind === "milestone" || e.kind === "achievement")) errors.push(`${at}.events: bad kind`);
      if (e.merge_s !== undefined && (!isNum(e.merge_s) || e.merge_s < 0 || e.merge_s > 3600)) errors.push(`${at}.events: merge_s must be 0 to 3600`);
    }
  }
  if (p.collection !== undefined) {
    const c = p.collection;
    if (!isObj(c) || typeof c.title !== "string" || !c.title || c.title.length > 100 || (c.icon !== undefined && !safeRel(c.icon))) errors.push(`${at}.collection: title required, icon a pack path`);
  }
}

function checklistOk(p: Record<string, unknown>, at: string, ids: Set<string>, errors: string[]): void {
  for (const k of ["description", "items_title"]) if (!optStr(p[k], 1000)) errors.push(`${at}.${k} must be a string`);
  if (p.labels !== undefined && (!isObj(p.labels) || Object.values(p.labels).some((v) => typeof v !== "string"))) errors.push(`${at}.labels must map ids to strings`);
  if (p.held !== undefined && (!isObj(p.held) || Object.entries(p.held).some(([k, v]) => !ID_RE.test(k) || !isFlag(v)))) errors.push(`${at}.held must map milestone ids to flags`);
  if (!Array.isArray(p.entries)) return void errors.push(`${at}.entries must be an array`);
  const seen = new Set<string>();
  p.entries.forEach((e, i) => {
    const et = `${at}.entries[${i}]`;
    if (!isObj(e) || typeof e.id !== "string" || !ID_RE.test(e.id)) return void errors.push(`${et}: bad id`);
    if (typeof e.title !== "string" || !e.title) errors.push(`${et}: title required`);
    if (!optStr(e.subtitle, 500)) errors.push(`${et}: bad subtitle`);
    if (e.variants !== undefined && badVariants(e.variants)) errors.push(`${et}: bad variants`);
    const key = `${e.id}|${Array.isArray(e.variants) ? e.variants.join(",") : ""}`;
    if (seen.has(key)) errors.push(`${et}: duplicate id ${e.id}`);
    seen.add(key);
    markersOk(e.markers, et, errors);
    if (!Array.isArray(e.rewards)) return void errors.push(`${et}: rewards must be an array`);
    e.rewards.forEach((r, j) => {
      const rt = `${et}.rewards[${j}]`;
      if (!isObj(r)) return void errors.push(`${rt}: must be an object`);
      if (typeof r.title !== "string" && typeof r.milestone !== "string") errors.push(`${rt}: title or milestone required`);
      if (!optStr(r.title, 200) || !optStr(r.instead, 200)) errors.push(`${rt}: bad title or instead`);
      if (r.milestone !== undefined && (typeof r.milestone !== "string" || !ID_RE.test(r.milestone))) errors.push(`${rt}: bad milestone`);
      if (r.icon !== undefined && !safeRel(r.icon)) errors.push(`${rt}: bad icon`);
      if (r.flag !== undefined && !isFlag(r.flag)) errors.push(`${rt}: bad flag`);
      if (typeof r.tier !== "number" || !Number.isInteger(r.tier) || r.tier < 1) errors.push(`${rt}: tier must be a positive integer`);
      if (!Array.isArray(r.items) || r.items.some((x) => typeof x !== "string" || !ID_RE.test(x))) errors.push(`${rt}: items must be milestone ids`);
      linkOk(r.link, rt, ids, errors);
      if (r.variants !== undefined && badVariants(r.variants)) errors.push(`${rt}: bad variants`);
    });
  });
}

function itemsOk(p: Record<string, unknown>, at: string, ids: Set<string>, errors: string[]): void {
  if (p.kinds !== undefined && (!isObj(p.kinds) || Object.entries(p.kinds).some(([k, v]) => !ID_RE.test(k) || typeof v !== "string"))) errors.push(`${at}.kinds must map kinds to text`);
  if (!Array.isArray(p.groups) || !Array.isArray(p.entries)) return void errors.push(`${at}: groups and entries must be arrays`);
  const groups = new Set<string>();
  p.groups.forEach((g, i) => {
    if (!isObj(g) || typeof g.id !== "string" || !ID_RE.test(g.id) || typeof g.title !== "string" || !g.title) return void errors.push(`${at}.groups[${i}]: id and title required`);
    if (groups.has(g.id)) errors.push(`${at}.groups[${i}]: duplicate id ${g.id}`);
    groups.add(g.id);
  });
  const seen = new Set<string>();
  p.entries.forEach((e, i) => {
    const et = `${at}.entries[${i}]`;
    if (!isObj(e) || typeof e.id !== "string" || !ID_RE.test(e.id)) return void errors.push(`${et}: bad id`);
    if (typeof e.title !== "string" || !e.title) errors.push(`${et}: title required`);
    if (seen.has(e.id)) errors.push(`${et}: duplicate id ${e.id}`);
    seen.add(e.id);
    if (typeof e.group !== "string" || !groups.has(e.group)) errors.push(`${et}: unknown group`);
    if (e.icon !== undefined && !safeRel(e.icon)) errors.push(`${et}: bad icon`);
    if (e.order !== undefined && !isNum(e.order)) errors.push(`${et}: bad order`);
    const names = (l: unknown) => Array.isArray(l) && l.every((o) => typeof o === "string" && !!o);
    if (e.owners !== undefined && !names(e.owners)) errors.push(`${et}: owners must be a list of names`);
    if (e.variant_owners !== undefined && (!isObj(e.variant_owners) || !Object.values(e.variant_owners).every(names))) errors.push(`${et}: variant_owners must map variants to lists of names`);
    if (e.variants !== undefined && badVariants(e.variants)) errors.push(`${et}: bad variants`);
    if (e.sources === undefined) return;
    if (!Array.isArray(e.sources)) return void errors.push(`${et}: sources must be an array`);
    e.sources.forEach((s, j) => {
      const st = `${et}.sources[${j}]`;
      if (!isObj(s)) return void errors.push(`${st}: must be an object`);
      if (typeof s.kind !== "string" || !ID_RE.test(s.kind)) errors.push(`${st}: bad kind`);
      if (typeof s.title !== "string" || !s.title) errors.push(`${st}: title required`);
      if (s.flag !== undefined && !isFlag(s.flag)) errors.push(`${st}: bad flag`);
      linkOk(s.link, st, ids, errors);
      if (s.variants !== undefined && badVariants(s.variants)) errors.push(`${st}: bad variants`);
      markersOk(s.markers, st, errors);
    });
  });
}

function rosterOk(p: Record<string, unknown>, at: string, ids: Set<string>, errors: string[]): void {
  if (p.request !== undefined && (typeof p.request !== "string" || !KIND_RE.test(p.request))) errors.push(`${at}.request: bad request kind`);
  if (p.items !== undefined && (typeof p.items !== "string" || !ids.has(p.items))) errors.push(`${at}.items: no such page`);
  if (!optStr(p.abilities_title, 100)) errors.push(`${at}.abilities_title must be a string`);
  if (!optStr(p.milestones_title, 100)) errors.push(`${at}.milestones_title must be a string`);
  const kinds = new Set<string>();
  if (p.ability_kinds !== undefined) {
    if (!Array.isArray(p.ability_kinds)) errors.push(`${at}.ability_kinds must be an array`);
    else
      p.ability_kinds.forEach((k, i) => {
        const kt = `${at}.ability_kinds[${i}]`;
        if (!isObj(k) || typeof k.id !== "string" || !ID_RE.test(k.id) || typeof k.title !== "string" || !k.title) return void errors.push(`${kt}: id and title required`);
        kinds.add(k.id);
        if (k.icon !== undefined && !(k.icon === "sun" || k.icon === "moon" || safeRel(k.icon))) errors.push(`${kt}: bad icon`);
        if (k.shape !== undefined && !["circle", "diamond", "square", "triangle"].includes(k.shape as string)) errors.push(`${kt}: bad shape`);
        if (k.color !== undefined && (typeof k.color !== "string" || !COLOR_RE.test(k.color))) errors.push(`${kt}: bad color`);
      });
  }
  if (p.ability_fields !== undefined && (!Array.isArray(p.ability_fields) || p.ability_fields.some((f) => !isObj(f) || typeof f.id !== "string" || !ID_RE.test(f.id) || typeof f.label !== "string" || !f.label)))
    errors.push(`${at}.ability_fields: id and label required`);
  if (p.levels !== undefined) {
    const l = p.levels;
    if (!Array.isArray(l) || l.length < 2 || l.length > 10000 || l[0] !== 0 || l.some((v, j) => !isNum(v) || (j > 0 && v < (l[j - 1] as number))))
      errors.push(`${at}.levels must start at 0 and never go down`);
  }
  if (p.gauges !== undefined) {
    if (!Array.isArray(p.gauges)) errors.push(`${at}.gauges must be an array`);
    else
      p.gauges.forEach((g, i) => {
        const gt = `${at}.gauges[${i}]`;
        if (!isObj(g) || typeof g.value !== "string" || !KIND_RE.test(g.value) || typeof g.max !== "string" || !KIND_RE.test(g.max) || typeof g.label !== "string" || !g.label)
          return void errors.push(`${gt}: value, max and label required`);
        if (g.colors !== undefined && (!Array.isArray(g.colors) || !g.colors.length || g.colors.length > 8 || g.colors.some((c) => typeof c !== "string" || !COLOR_RE.test(c))))
          errors.push(`${gt}: colors must be 1 to 8 hex colours`);
      });
  }
  if (!Array.isArray(p.characters)) return void errors.push(`${at}.characters must be an array`);
  const cids = new Set<string>();
  p.characters.forEach((c, i) => {
    const ct = `${at}.characters[${i}]`;
    if (!isObj(c) || typeof c.id !== "string" || !ID_RE.test(c.id)) return void errors.push(`${ct}: bad id`);
    if (cids.has(c.id)) errors.push(`${ct}: duplicate id ${c.id}`);
    cids.add(c.id);
    if (typeof c.name !== "string" || !c.name) errors.push(`${ct}: name required`);
    if (!safeRel(c.portrait)) errors.push(`${ct}: bad portrait`);
    if (c.portrait_big !== undefined && !safeRel(c.portrait_big)) errors.push(`${ct}: bad portrait_big`);
    if (c.joined !== undefined && (typeof c.joined !== "string" || !ID_RE.test(c.joined))) errors.push(`${ct}: bad joined`);
    if (c.variants !== undefined && badVariants(c.variants)) errors.push(`${ct}: bad variants`);
    if (c.milestones !== undefined && (!Array.isArray(c.milestones) || c.milestones.length > 64 || c.milestones.some((m) => typeof m !== "string" || !ID_RE.test(m))))
      errors.push(`${ct}: milestones must be up to 64 milestone ids`);
    if (!Array.isArray(c.abilities)) return void errors.push(`${ct}: abilities must be an array`);
    const aids = new Map<string, Set<string> | null>();
    c.abilities.forEach((m, j) => {
      const mt = `${ct}.abilities[${j}]`;
      if (!isObj(m)) return void errors.push(`${mt}: must be an object`);
      if (typeof m.id !== "number" || !Number.isInteger(m.id) || m.id < 0) errors.push(`${mt}: bad id`);
      else {
        // A release specific row may repeat an id (of the same kind) when the variants are disjoint.
        const key = `${String(m.kind ?? "")}:${m.id}`;
        const vs = Array.isArray(m.variants) ? new Set(m.variants.filter((x): x is string => typeof x === "string")) : null;
        const seen = aids.get(key);
        if (seen === undefined) aids.set(key, vs);
        else if (seen === null || vs === null || [...vs].some((v) => seen.has(v))) errors.push(`${mt}: duplicate id ${m.id} without disjoint variants`);
        else vs.forEach((v) => seen.add(v));
      }
      if (typeof m.name !== "string" || !m.name) errors.push(`${mt}: name required`);
      if (m.kind !== undefined && (typeof m.kind !== "string" || (kinds.size > 0 && !kinds.has(m.kind)))) errors.push(`${mt}: unknown kind`);
      if (typeof m.level !== "number" || !Number.isInteger(m.level) || m.level < 1 || m.level > 10000) errors.push(`${mt}: level must be a positive integer`);
      if (m.icon !== undefined && !safeRel(m.icon)) errors.push(`${mt}: bad icon`);
      if (m.fields !== undefined && (!isObj(m.fields) || Object.entries(m.fields).some(([k, v]) => !ID_RE.test(k) || !(isNum(v) || (typeof v === "string" && v.length <= 100)))))
        errors.push(`${mt}: fields must map ids to numbers or short text`);
      if (m.variants !== undefined && badVariants(m.variants)) errors.push(`${mt}: bad variants`);
    });
  });
}

function albumOk(p: Record<string, unknown>, at: string, errors: string[]): void {
  if (p.fields !== undefined) {
    if (!Array.isArray(p.fields) || p.fields.length > 16) errors.push(`${at}.fields must be an array of at most 16`);
    else
      p.fields.forEach((f, i) => {
        const ft = `${at}.fields[${i}]`;
        if (!isObj(f) || typeof f.id !== "string" || !ID_RE.test(f.id)) return void errors.push(`${ft}: bad id`);
        if (!optStr(f.label, 100)) errors.push(`${ft}: bad label`);
        if (f.format !== undefined && !["number", "percent", "label"].includes(f.format as string)) errors.push(`${ft}: bad format`);
        if (f.labels !== undefined && (!isObj(f.labels) || Object.values(f.labels).some((l) => !isObj(l) || typeof l.name !== "string" || !l.name || (l.icon !== undefined && !safeRel(l.icon)))))
          errors.push(`${ft}: labels must map values to a name and an optional icon`);
        condOk(f.show_when, `${ft}.show_when`, errors);
      });
  }
  if (p.image !== undefined) {
    const im = p.image;
    if (!isObj(im)) return void errors.push(`${at}.image must be an object`);
    if (im.transition_s !== undefined && (!isNum(im.transition_s) || im.transition_s < 0 || im.transition_s > 600)) errors.push(`${at}.image.transition_s must be 0 to 600`);
    if (!optStr(im.pending_label, 100)) errors.push(`${at}.image.pending_label must be a string`);
    condOk(im.save_when, `${at}.image.save_when`, errors);
    if (im.effects !== undefined) {
      if (!Array.isArray(im.effects) || im.effects.length > 4) errors.push(`${at}.image.effects must be an array of at most 4`);
      else
        im.effects.forEach((e, i) => {
          if (!isObj(e) || typeof e.field !== "string" || !ID_RE.test(e.field) || !["veil", "desaturate", "blur"].includes(e.kind as string)) errors.push(`${at}.image.effects[${i}]: field and kind required`);
          else if ((e.color !== undefined && (typeof e.color !== "string" || !COLOR_RE.test(e.color))) || (e.invert !== undefined && typeof e.invert !== "boolean")) errors.push(`${at}.image.effects[${i}]: bad color or invert`);
        });
    }
  }
}

/** Validates `pack.pages`; ids must be unique and must not shadow a built-in view. */
export function validatePages(pages: unknown, errors: string[]): void {
  if (pages === undefined) return;
  if (!Array.isArray(pages) || pages.length > 32) return void errors.push("pages must be an array of at most 32");
  const ids = new Set<string>();
  const kinds = new Set<string>();
  pages.forEach((p, i) => {
    if (!isObj(p) || typeof p.id !== "string" || !PAGE_ID_RE.test(p.id)) return;
    if (ids.has(p.id)) errors.push(`pages[${i}]: duplicate id ${p.id}`);
    if (BUILTIN_VIEWS.includes(p.id) || LEGACY_VIEWS.includes(p.id)) errors.push(`pages[${i}]: id ${p.id} is a built-in view`);
    ids.add(p.id);
  });
  pages.forEach((p, i) => {
    const at = `pages[${i}]`;
    if (!isObj(p) || typeof p.id !== "string" || !PAGE_ID_RE.test(p.id)) return void errors.push(`${at}: bad id`);
    baseOk(p, at, errors);
    if (isObj(p.events)) {
      const k = typeof p.events.kind === "string" ? p.events.kind : p.id;
      if (kinds.has(k)) errors.push(`${at}.events: kind ${k} already used`);
      kinds.add(k);
    }
    if (p.type === "checklist") checklistOk(p, at, ids, errors);
    else if (p.type === "items") itemsOk(p, at, ids, errors);
    else if (p.type === "roster") rosterOk(p, at, ids, errors);
    else if (p.type === "album") albumOk(p, at, errors);
    else if (p.type === "custom") {
      if (typeof p.component !== "string" || !PAGE_ID_RE.test(p.component)) errors.push(`${at}: bad component`);
      if (p.data !== undefined && !isObj(p.data)) errors.push(`${at}: data must be an object`);
    } else errors.push(`${at}: unknown type`);
    if (p.events !== undefined && p.type !== "checklist" && p.type !== "items") errors.push(`${at}.events: only checklist and items pages record events`);
    if (p.collection !== undefined && p.type !== "checklist" && p.type !== "items") errors.push(`${at}.collection: only checklist and items pages have one`);
  });
}

const matches = (variants: string[] | undefined, variant: string | undefined): boolean => !variants || (!!variant && variants.includes(variant));

/** The pages, and every entry, source, reward, marker and ability in them, meant for one variant. */
export function pagesForVariant(pages: Page[] | undefined, variant: string | undefined): Page[] {
  const ok = (v: string[] | undefined) => matches(v, variant);
  const marks = <T extends { markers?: PackMarker[] }>(x: T): T => (x.markers ? { ...x, markers: x.markers.filter((m) => ok(m.variants)) } : x);
  return (pages ?? [])
    .filter((p) => ok(p.variants))
    .map((p): Page => {
      switch (p.type) {
        case "checklist":
          return { ...p, entries: p.entries.filter((e) => ok(e.variants)).map((e) => ({ ...marks(e), rewards: e.rewards.filter((r) => ok(r.variants)) })) };
        case "items":
          return {
            ...p,
            entries: p.entries
              .filter((e) => ok(e.variants))
              .map(({ variant_owners, ...e }) => ({
                ...e,
                ...((variant && variant_owners?.[variant]) || e.owners ? { owners: (variant && variant_owners?.[variant]) || e.owners } : {}),
                ...(e.sources ? { sources: e.sources.filter((s) => ok(s.variants)).map(marks) } : {}),
              })),
          };
        case "roster":
          return { ...p, characters: p.characters.filter((c) => ok(c.variants)).map((c) => ({ ...c, abilities: c.abilities.filter((m) => ok(m.variants)) })) };
        default:
          return p;
      }
    });
}

/** The event kind a page records under, if it records any. */
export const eventKind = (p: Page): string | undefined => (p.events ? (p.events.kind ?? p.id) : undefined);
