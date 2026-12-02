import { locale, t } from "./i18n";
import { pt } from "./packstrings";
import type { GameState, ItemEntry, ItemsPage } from "./types";

/** held: in the inventory or worn now. seen: held at some earlier time. none: never. unknown: the game reports no inventory. */
export type Possession = "held" | "seen" | "none" | "unknown";
export type EquipFilter = "all" | "left" | "done";

/** Item ids the loaded save holds, loose or worn; undefined while the game has not reported an inventory. */
export function heldIds(state: Pick<GameState, "inventory">): Set<string> | undefined {
  const inv = state.inventory;
  if (!inv) return undefined;
  const out = new Set(Object.keys(inv.items ?? {}));
  for (const slots of Object.values(inv.worn ?? {})) for (const id of slots) if (id && id !== "0") out.add(id);
  return out;
}

/** No inventory reported stays unknown, never "not held"; an id seen earlier still counts. */
export function possession(id: string, held: Set<string> | undefined, seen: Record<string, number> | undefined): Possession {
  if (held?.has(id)) return "held";
  if (seen && Object.prototype.hasOwnProperty.call(seen, id)) return "seen";
  return held ? "none" : "unknown";
}

/** Done means ever held. */
export const isDone = (p: Possession): boolean => p === "held" || p === "seen";

export const matchesFilter = (p: Possession, f: EquipFilter): boolean => f === "all" || (f === "done" ? isDone(p) : !isDone(p));

/** Entries of one group in pack order, optionally narrowed to one character's items. */
export function groupEntries(entries: ItemEntry[], group: string, owner: string | null): ItemEntry[] {
  return entries
    .filter((e) => e.group === group && (!owner || !e.owners?.length || e.owners.includes(owner)))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title));
}

/** Characters named by the group's entries, in first seen order. */
export function groupOwners(entries: ItemEntry[], group: string): string[] {
  const out: string[] = [];
  for (const e of entries) if (e.group === group) for (const o of e.owners ?? []) if (!out.includes(o)) out.push(o);
  return out;
}

/** Everything one character can use (named in the entry's owners, already resolved per release), in group then pack order. */
export function usableBy(eq: Pick<ItemsPage, "groups" | "entries">, name: string): ItemEntry[] {
  const rank = new Map(eq.groups.map((g, i) => [g.id, i]));
  return eq.entries
    .filter((e) => e.owners?.includes(name))
    .sort((a, b) => (rank.get(a.group) ?? 0) - (rank.get(b.group) ?? 0) || (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title));
}

/** Who can use an item: "Everyone", "Everyone but X and Y" when most can, else the names. */
export function ownersText(owners: string[], roster: string[]): string {
  const missing = roster.filter((r) => !owners.includes(r));
  if (!missing.length) return t("Everyone");
  if (missing.length < owners.length)
    return t("Everyone but {names}", { names: new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(missing.map((n) => pt(n))) });
  return owners.map((n) => pt(n)).join(", ");
}
