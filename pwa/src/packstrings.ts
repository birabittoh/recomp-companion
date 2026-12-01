import { api } from "./api";
import { cacheGet, cacheSet } from "./cache";
import type { Lang } from "./i18n";
import type { Catalogue, GameData, GameMap, Home, Pack } from "./types";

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
    challenges: data.pack.challenges && {
      ...data.pack.challenges,
      title: pt(data.pack.challenges.title, s),
      description: pt(data.pack.challenges.description, s),
      items_title: pt(data.pack.challenges.items_title, s),
      entries: data.pack.challenges.entries.map((e) => ({
        ...e,
        title: pt(e.title, s),
        subtitle: pt(e.subtitle, s),
        rewards: e.rewards.map((r) => ({ ...r, title: pt(r.title, s), instead: pt(r.instead, s) })),
      })),
    },
    equipment: data.pack.equipment && {
      ...data.pack.equipment,
      title: pt(data.pack.equipment.title, s),
      groups: data.pack.equipment.groups.map((g) => ({ ...g, title: pt(g.title, s) })),
      entries: data.pack.equipment.entries.map((e) => ({
        ...e,
        title: pt(e.title, s),
        sources: e.sources?.map((x) => ({ ...x, title: pt(x.title, s) })),
      })),
    },
    // Character names stay English (they key the equipment owners) and are translated where shown.
    party: data.pack.party && {
      ...data.pack.party,
      title: pt(data.pack.party.title, s),
      characters: data.pack.party.characters.map((c) => ({ ...c, magic: c.magic.map((m) => ({ ...m, name: pt(m.name, s) })) })),
    },
    album: data.pack.album && {
      ...data.pack.album,
      title: pt(data.pack.album.title, s),
      grades: data.pack.album.grades?.map((g) => ({ ...g, name: pt(g.name, s) })),
    },
    labels: labelTables(data.pack.labels, s),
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
