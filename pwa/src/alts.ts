import type { GameMap, Overview } from "./types";
import { centerOn } from "./viewport";
import type { Size, View } from "./viewport";

/** The member last viewed per group, for this page session. */
const chosen = new Map<string, string>();
export const rememberAlt = (m: GameMap | undefined): void => {
  if (m?.alt) chosen.set(m.alt.group, m.id);
};
export const resetAlts = (): void => chosen.clear();

export const altGroup = (m: GameMap | undefined): string | undefined => m?.alt?.group;
export const sameAltGroup = (a: GameMap | undefined, b: GameMap | undefined): boolean => !!a?.alt && a.alt.group === b?.alt?.group;

const byOrder = (a: GameMap, b: GameMap) => (a.alt?.order ?? 0) - (b.alt?.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The members of `m`'s group in switch order; just `m` when it has no alternates. */
export function altMembers(maps: GameMap[], m: GameMap): GameMap[] {
  const g = altGroup(m);
  return g ? maps.filter((x) => altGroup(x) === g).sort(byOrder) : [m];
}

/** The member to show for a group: first of `prefer` ids that belongs to it, else the chosen one, else the lowest order. */
export function preferredAlt(members: GameMap[], prefer: (string | null | undefined)[] = []): GameMap {
  const sorted = [...members].sort(byOrder);
  for (const id of prefer) {
    const hit = id ? sorted.find((m) => m.id === id) : undefined;
    if (hit) return hit;
  }
  const c = chosen.get(sorted[0]?.alt?.group ?? "");
  return sorted.find((m) => m.id === c) ?? sorted[0];
}

/** One map per alt group (at the position of its first member), the rest untouched. */
export function collapseAlts(maps: GameMap[], prefer: (string | null | undefined)[] = []): GameMap[] {
  const out: GameMap[] = [];
  const seen = new Set<string>();
  for (const m of maps) {
    const g = altGroup(m);
    if (!g) out.push(m);
    else if (!seen.has(g)) {
      seen.add(g);
      out.push(preferredAlt(maps.filter((x) => altGroup(x) === g), prefer));
    }
  }
  return out;
}

/** A location of `from` as a point on `to` (map pixels): through world coordinates when both have a transform, else by relative position. */
export function locOnSibling(from: GameMap, to: GameMap, x: number, y: number): { x: number; y: number } {
  const a = from.transform;
  const b = to.transform;
  if (a && b) return { x: b.sx * x + b.ox, y: b.sz * y + b.oz };
  const px = a ? a.sx * x + a.ox : x;
  const py = a ? a.sz * y + a.oz : y;
  return { x: (px / from.width) * to.width, y: (py / from.height) * to.height };
}

/** The view of `to` showing what `view` of `from` shows: same world point and scale, else same relative point and zoom. */
export function altView(view: View, box: Size, from: GameMap, to: GameMap): View {
  const cx = (box.w / 2 - view.x) / view.scale;
  const cy = (box.h / 2 - view.y) / view.scale;
  const a = from.transform;
  const b = to.transform;
  if (a && b && a.sx && a.sz) {
    const wx = (cx - a.ox) / a.sx;
    const wz = (cy - a.oz) / a.sz;
    return centerOn(b.sx * wx + b.ox, b.sz * wz + b.oz, (view.scale * Math.abs(a.sx)) / (Math.abs(b.sx) || 1), box);
  }
  return centerOn((cx / from.width) * to.width, (cy / from.height) * to.height, (view.scale * from.width) / to.width, box);
}

/**
 * The overview with one member drawn per alt group: the player's, else the chosen one, else the lowest order.
 * `drawn` maps any map id to the one drawn for its place.
 */
export function drawOneAlt(ov: Overview, maps: GameMap[], playerId: string | null): { ov: Overview; drawn: (id: string) => string } {
  const byId = new Map(maps.map((m) => [m.id, m]));
  const groups = new Map<string, GameMap[]>();
  for (const e of ov.maps) {
    const m = byId.get(e.id);
    if (m?.alt) groups.set(m.alt.group, [...(groups.get(m.alt.group) ?? []), m]);
  }
  const pick = new Map<string, string>();
  for (const [g, ms] of groups) pick.set(g, preferredAlt(ms, [playerId]).id);
  const hidden = new Set<string>();
  for (const [g, ms] of groups) for (const m of ms) if (m.id !== pick.get(g)) hidden.add(m.id);
  const drawn = (id: string) => {
    const g = byId.get(id)?.alt?.group;
    return (g !== undefined && pick.get(g)) || id;
  };
  if (!hidden.size) return { ov, drawn };
  return {
    drawn,
    ov: {
      ...ov,
      maps: ov.maps.filter((m) => !hidden.has(m.id)),
      links: ov.links.filter((l) => !hidden.has(l.a) && !hidden.has(l.b)),
      ...(ov.markers ? { markers: ov.markers.filter((k) => !k.map || !hidden.has(k.map)) } : {}),
    },
  };
}
