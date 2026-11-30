import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";

/** UI languages the companion knows; `en` is the source and needs no file. */
export const LANGS = ["en", "it", "fr", "de", "es", "ja"] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: string): v is Lang => (LANGS as readonly string[]).includes(v);

type Fields = Record<string, { title?: string; description?: string; unit?: string }>;

/** Translations of pack text for one language (spec section 4.2). All keys optional. */
export interface PackStrings {
  catalogue: {
    milestones?: Fields;
    stats?: Fields;
    achievements?: Fields;
    categories?: Record<string, string>;
    tiles?: Record<string, string>;
    maps?: Record<string, string>;
    groups?: Record<string, string>;
  };
  text: Record<string, string>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const MAX_LEN = 2000;
const FIELD_KEYS = ["title", "description", "unit"];

function strMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isObj(v)) for (const [k, s] of Object.entries(v)) if (typeof s === "string" && s && s.length <= MAX_LEN) out[k] = s;
  return out;
}

function fieldMap(v: unknown): Fields {
  const out: Fields = {};
  if (!isObj(v)) return out;
  for (const [id, f] of Object.entries(v)) {
    if (!isObj(f)) continue;
    const e: Record<string, string> = {};
    for (const k of FIELD_KEYS) if (typeof f[k] === "string" && f[k] && (f[k] as string).length <= MAX_LEN) e[k] = f[k] as string;
    if (Object.keys(e).length) out[id] = e;
  }
  return out;
}

/** Keeps only the known shape; unknown keys and non string values are dropped. */
export function cleanStrings(raw: unknown): PackStrings {
  const r = isObj(raw) ? raw : {};
  const c = isObj(r.catalogue) ? r.catalogue : {};
  return {
    catalogue: {
      milestones: fieldMap(c.milestones),
      stats: fieldMap(c.stats),
      achievements: fieldMap(c.achievements),
      categories: strMap(c.categories),
      tiles: strMap(c.tiles),
      maps: strMap(c.maps),
      groups: strMap(c.groups),
    },
    text: strMap(r.text),
  };
}

const FIELD_SECTIONS = ["milestones", "stats", "achievements"] as const;
const MAP_SECTIONS = ["categories", "tiles", "maps", "groups"] as const;

/** `over` wins on every field it sets; the rest of `base` stays. */
export function mergeStrings(base: PackStrings, over: PackStrings): PackStrings {
  const out = cleanStrings({});
  for (const s of FIELD_SECTIONS) {
    const m: Fields = { ...base.catalogue[s] };
    for (const [id, f] of Object.entries(over.catalogue[s] ?? {})) m[id] = { ...m[id], ...f };
    out.catalogue[s] = m;
  }
  for (const s of MAP_SECTIONS) out.catalogue[s] = { ...base.catalogue[s], ...over.catalogue[s] };
  out.text = { ...base.text, ...over.text };
  return out;
}

export interface LoadedStrings {
  data: PackStrings;
  /** Short content hash; changes whenever the merged strings change. */
  hash: string;
  body: string;
}

function readOne(file: string, log: (l: "warn", m: string) => void): PackStrings | null {
  let bytes: string;
  try {
    bytes = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    return cleanStrings(JSON.parse(bytes));
  } catch (e) {
    log("warn", `strings ${file} ignored: ${(e as Error).message}`);
    return null;
  }
}

/** Merged strings per language found in `<packDir>/strings/`; never throws. */
export function loadPackStrings(packDir: string, log: (l: "warn", m: string) => void): Map<Lang, LoadedStrings> {
  const out = new Map<Lang, LoadedStrings>();
  const dir = path.join(packDir, "strings");
  for (const lang of LANGS) {
    const game = readOne(path.join(dir, `${lang}.game.json`), log);
    const own = readOne(path.join(dir, `${lang}.json`), log);
    if (!game && !own) continue;
    const data = mergeStrings(game ?? cleanStrings({}), own ?? cleanStrings({}));
    const body = JSON.stringify(data);
    out.set(lang, { data, body, hash: crypto.createHash("sha256").update(body).digest("hex").slice(0, 12) });
  }
  return out;
}
