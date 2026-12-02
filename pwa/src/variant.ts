import type { GameData, Page } from "./types";

/** Entries without `variants` always show; restricted ones need a matching variant. */
export const matchesVariant = (variants: string[] | null | undefined, variant: string | null | undefined): boolean =>
  !variants || (!!variant && variants.includes(variant));

/** What the device reported, else the pack's default (maps and goals of an older client). */
export const effectiveVariant = (data: GameData): string | null =>
  data.variant ?? data.pack?.default_variant ?? null;

/** Drops catalogue entries, maps, pages and inline markers meant for other variants. Idempotent, so it is safe over a server that already filtered. */
export function applyVariant(data: GameData): GameData {
  const v = effectiveVariant(data);
  const ok = <T extends { variants?: string[] | null }>(e: T) => matchesVariant(e.variants, v);
  const cat = data.catalogue;
  return {
    ...data,
    catalogue: { ...cat, milestones: cat.milestones.filter(ok).map((m) => (m.markers ? { ...m, markers: m.markers.filter(ok) } : m)), stats: cat.stats.filter(ok), achievements: cat.achievements.filter(ok) },
    pack: data.pack && {
      ...data.pack,
      maps: data.pack.maps?.filter(ok).map((m) => (m.markers ? { ...m, markers: m.markers.filter(ok) } : m)),
      pages: data.pack.pages?.filter(ok).map((p): Page => {
        switch (p.type) {
          case "checklist":
            return { ...p, entries: p.entries.filter(ok).map((e) => ({ ...e, markers: e.markers?.filter(ok), rewards: e.rewards.filter(ok) })) };
          case "items":
            return {
              ...p,
              entries: p.entries
                .filter(ok)
                .map(({ variant_owners, ...e }) => ({ ...e, owners: (v && variant_owners?.[v]) || e.owners, sources: e.sources?.filter(ok).map((s) => ({ ...s, markers: s.markers?.filter(ok) })) })),
            };
          case "roster":
            return { ...p, characters: p.characters.filter(ok).map((c) => ({ ...c, abilities: c.abilities.filter(ok) })) };
          default:
            return p;
        }
      }),
    },
  };
}
