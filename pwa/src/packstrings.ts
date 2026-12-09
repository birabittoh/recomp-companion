import { api } from "./api";
import { cacheGet, cacheSet } from "./cache";
import type { Lang } from "./i18n";
import type { Catalogue, GameData, GameMap, Home, Pack, Page } from "./types";

type Fields = Record<string, { title?: string; description?: string; unit?: string }>;

/** A pack's translations for one language, already merged by the server (spec 4.2). */
export interface PackStrings {
  catalogue?: {
    milestones?: Fields;
    stats?: Fields;
    achievements?: Fields;
    categories?: Record<string, string>;
    tiles?: Record<string, string>;
    maps?: Record<string, string>;
    groups?: Record<string, string>;
  };
  text?: Record<string, string>;
}

const KNOWN_UNITS = ["count", "seconds", "currency", "percent", "distance", "raw"];

let active: PackStrings | null = null;

/** Strings the views read through the helpers below; set by the game view, cleared on leave. */
export const setPackStrings = (s: PackStrings | null): void => void (active = s);

const own = (o: object | undefined, k: string): boolean => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** Lookup by exact English source text (marker titles, details, labels); the source text when unknown. */
export function pt(text: string, s?: PackStrings | null): string;
export function pt(text: string | null | undefined, s?: PackStrings | null): string | undefined;
export function pt(text: string | null | undefined, s: PackStrings | null = active): string | undefined {
  if (!text) return text ?? undefined;
  const m = s?.text;
  return own(m, text) ? m![text] : text;
}

type Section = "milestones" | "stats" | "achievements";

/** A catalogue field by entry id; the fallback when the pack has no translation. */
export function ptEntry(section: Section, id: string, field: "title" | "description", fallback: string, s?: PackStrings | null): string;
export function ptEntry(section: Section, id: string, field: "title" | "description", fallback: string | null | undefined, s?: PackStrings | null): string | undefined;
export function ptEntry(section: Section, id: string, field: "title" | "description", fallback: string | null | undefined, s: PackStrings | null = active): string | undefined {
  const sec = s?.catalogue?.[section];
  return (own(sec, id) ? sec![id][field] : undefined) ?? fallback ?? undefined;
}

/** Title of a home tile: `<view>:<category>` first, then `<view>`; undefined when not translated. */
export function tileTitle(view: string, category?: string, s: PackStrings | null = active): string | undefined {
  const m = s?.catalogue?.tiles;
  if (category && own(m, `${view}:${category}`)) return m![`${view}:${category}`];
  return own(m, view) ? m![view] : undefined;
}

/** A secret the server redacted keeps its bare "Secret" stub; translating it by id would leak the title. */
const stub = (e: { secret?: boolean; title?: string | null; description?: string | null }) =>
  !!e.secret && !e.description && (!e.title || e.title === "Secret");

function localizeMap(m: GameMap, s: PackStrings): GameMap {
  const c = s.catalogue;
  const title = (own(c?.maps, m.id) ? c!.maps![m.id] : undefined) ?? pt(m.title, s);
  const group = m.group === undefined ? undefined : (own(c?.groups, m.group) ? c!.groups![m.group] : undefined) ?? pt(m.group, s);
  return {
    ...m,
    ...(title !== undefined && { title }),
    ...(group !== undefined && { group }),
    ...(m.alt && { alt: { ...m.alt, label: pt(m.alt.label, s) } }),
    markers: m.markers?.map((k) => ({ ...k, title: pt(k.title, s), detail: pt(k.detail, s) })),
  };
}

function localizeHome(h: Home | null | undefined, s: PackStrings): Home | null | undefined {
  if (!h?.tiles) return h;
  return {
    ...h,
    tiles: h.tiles.map((t) => {
      const tr = tileTitle(t.view, t.params?.category, s) ?? pt(t.title, s);
      return tr === undefined ? t : { ...t, title: tr };
    }),
  };
}

/** A page's own text, translated by its English source; character names stay English (item owners use them) and are translated where shown. */
function localizePage(p: Page, s: PackStrings): Page {
  const base = { title: pt(p.title, s), ...(p.events && { events: { ...p.events, label: pt(p.events.label, s) } }), ...(p.collection && { collection: { ...p.collection, title: pt(p.collection.title, s) } }) };
  switch (p.type) {
    case "checklist":
      return {
        ...p,
        ...base,
        description: pt(p.description, s),
        items_title: pt(p.items_title, s),
        labels: p.labels && Object.fromEntries(Object.entries(p.labels).map(([k, v]) => [k, pt(v, s)])),
        entries: p.entries.map((e) => ({
          ...e,
          title: pt(e.title, s),
          subtitle: pt(e.subtitle, s),
          rewards: e.rewards.map((r) => ({ ...r, title: pt(r.title, s), instead: pt(r.instead, s) })),
        })),
      };
    case "items":
      return {
        ...p,
        ...base,
        groups: p.groups.map((g) => ({ ...g, title: pt(g.title, s) })),
        kinds: p.kinds && Object.fromEntries(Object.entries(p.kinds).map(([k, v]) => [k, pt(v, s)])),
        entries: p.entries.map((e) => ({ ...e, title: pt(e.title, s), sources: e.sources?.map((x) => ({ ...x, title: pt(x.title, s) })) })),
      };
    case "roster":
      return {
        ...p,
        ...base,
        abilities_title: pt(p.abilities_title, s),
        ability_kinds: p.ability_kinds?.map((k) => ({ ...k, title: pt(k.title, s) })),
        ability_fields: p.ability_fields?.map((f) => ({ ...f, label: pt(f.label, s) })),
        gauges: p.gauges?.map((g) => ({ ...g, label: pt(g.label, s) })),
        characters: p.characters.map((c) => ({ ...c, abilities: c.abilities.map((a) => ({ ...a, name: pt(a.name, s) })) })),
      };
    case "album":
      return {
        ...p,
        ...base,
        fields: p.fields?.map((f) => ({
          ...f,
          label: pt(f.label, s),
          labels: f.labels && Object.fromEntries(Object.entries(f.labels).map(([k, l]) => [k, { ...l, name: pt(l.name, s) }])),
        })),
        image: p.image && { ...p.image, pending_label: pt(p.image.pending_label, s) },
      };
    case "custom":
      return { ...p, ...base };
  }
}

const labelTables = (t: Record<string, Record<string, string>> | undefined, s: PackStrings) =>
  t && Object.fromEntries(Object.entries(t).map(([n, tbl]) => [n, Object.fromEntries(Object.entries(tbl).map(([k, v]) => [k, pt(v, s)]))]));

/** Applies a pack's translations to the game reply; anything not translated stays as sent. Pure. */
export function localizeGame(data: GameData, s: PackStrings | null): GameData {
  if (!s) return data;
  const c = s.catalogue;
  const cat: Catalogue = data.catalogue;
  const catalogue: Catalogue = {
    ...cat,
    labels: labelTables(cat.labels, s),
    categories: cat.categories.map((x) => ({ ...x, title: (own(c?.categories, x.id) ? c!.categories![x.id] : undefined) ?? pt(x.title, s) })),
    milestones: cat.milestones.map((m) =>
      stub(m) ? m : { ...m, title: ptEntry("milestones", m.id, "title", m.title, s), description: ptEntry("milestones", m.id, "description", m.description, s) },
    ),
    achievements: cat.achievements.map((a) =>
      stub(a) ? a : { ...a, title: ptEntry("achievements", a.id, "title", a.title, s), description: ptEntry("achievements", a.id, "description", a.description, s) },
    ),
    stats: cat.stats.map((x) => {
      const unit = own(c?.stats, x.id) ? c!.stats![x.id].unit : undefined;
      return {
        ...x,
        title: ptEntry("stats", x.id, "title", x.title, s),
        // The unit drives number formatting, so only a custom label may be replaced.
        ...(unit && !KNOWN_UNITS.includes(x.unit ?? "raw") && { unit }),
        ...(x.breakdown?.groups && {
          breakdown: { ...x.breakdown, groups: Object.fromEntries(Object.entries(x.breakdown.groups).map(([k, v]) => [k, pt(v, s)])) },
        }),
      };
    }),
  };
  const pack: Pack | null = data.pack && {
    ...data.pack,
    maps: data.pack.maps?.map((m) => localizeMap(m, s)),
    home: localizeHome(data.pack.home, s),
    pages: data.pack.pages?.map((p) => localizePage(p, s)),
    screenshot_variants: data.pack.screenshot_variants,
    labels: labelTables(data.pack.labels, s),
    marker_kinds: data.pack.marker_kinds?.map((k) => ({ ...k, label: pt(k.label, s), one: pt(k.one, s) })),
  };
  return { ...data, catalogue, pack };
}

/**
 * Strings for the pack in `lang`, or null when the pack has none for it.
 * The listed URL carries a content hash, so the browser caches it for good; the last copy
 * also lives in localStorage for offline use.
 */
export function cachedPackStrings(gameId: string, lang: Lang, pack: Pack | null): PackStrings | null {
  const hit = cacheGet<{ url: string; data: PackStrings }>(`strings:${gameId}:${lang}`)?.data;
  return hit && (!pack || hit.url === pack.strings?.[lang]) ? hit.data : null;
}

export async function loadPackStrings(gameId: string, pack: Pack | null, lang: Lang): Promise<PackStrings | null> {
  const url = pack?.strings?.[lang];
  if (!url) return null;
  const key = `strings:${gameId}:${lang}`;
  const hit = cacheGet<{ url: string; data: PackStrings }>(key)?.data;
  if (hit && hit.url === url) return hit.data;
  try {
    const data = await api.packStrings(url);
    cacheSet(key, { url, data });
    return data;
  } catch {
    return hit?.data ?? null;
  }
}
