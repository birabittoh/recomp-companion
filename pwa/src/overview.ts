import { packUrl } from "./api";
import { track } from "./progress";
import { clampView, fitScale } from "./viewport";
import type { Size, View } from "./viewport";
import type { GameMap, Overview, OverviewLink, OverviewMap, OverviewMarker, SceneModel } from "./types";

/** Zoom ceiling: thumbnails hold about two pixels per overview unit, so 3 is plenty. */
export const OVERVIEW_MAX_SCALE = 3;

/** Screen pixels kept free around the overview, so it never touches the box edges. */
export const OVERVIEW_PAD = 56;

/** The overview's fit scale, inside the padding. */
export const overviewFit = (content: Size, box: Size) =>
  fitScale(content, { w: Math.max(1, box.w - 2 * OVERVIEW_PAD), h: Math.max(1, box.h - 2 * OVERVIEW_PAD) });

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseModel(v: unknown): SceneModel | undefined {
  const m = v as SceneModel | undefined;
  const three = (a: unknown) => Array.isArray(a) && a.length === 3 && a.every(num);
  return m && typeof m.src === "string" && typeof m.tiles === "string" && num(m.tile) && m.tile > 0 && num(m.layers) && three(m.count) && three(m.at) && m.at[0] > 0 &&
    Array.isArray(m.sea) && m.sea.every((s) => !!s && num(s.tile) && num(s.y) && num(s.size) && s.size > 0) ? m : undefined;
}

/** Keeps the well formed parts of an overview file; null when nothing usable is left. */
export function parseOverview(j: unknown): Overview | null {
  const o = j as Partial<Overview> | null;
  if (!o || !num(o.width) || !num(o.height) || o.width <= 0 || o.height <= 0 || !Array.isArray(o.maps)) return null;
  const maps = o.maps.filter(
    (m): m is OverviewMap =>
      !!m && typeof m.id === "string" && typeof m.thumb === "string" && [m.x, m.y, m.w, m.h, m.k, m.ox, m.oy].every(num) && m.w > 0 && m.h > 0,
  );
  const links = (Array.isArray(o.links) ? o.links : []).filter(
    (l): l is OverviewLink => !!l && typeof l.a === "string" && typeof l.b === "string" && [l.x1, l.y1, l.x2, l.y2].every(num),
  );
  const title = typeof o.title === "string" ? o.title : undefined;
  const icon = typeof o.icon === "string" ? o.icon : undefined;
  const color = typeof o.color === "string" && /^#[0-9a-f]{3,8}$/i.test(o.color) ? o.color : undefined;
  const g = o.globe;
  const globe = Array.isArray(g) && g.length === 4 && g.every(num) && g[2] > 0 && g[3] > 0 ? g : undefined;
  const model = parseModel(o.model);
  const markers = (Array.isArray(o.markers) ? o.markers : []).filter(
    (k): k is OverviewMarker => !!k && typeof k.kind === "string" && num(k.x) && num(k.y),
  );
  return maps.length
    ? { ...(title ? { title } : {}), ...(icon ? { icon } : {}), ...(color ? { color } : {}), ...(globe ? { globe } : {}), ...(model ? { model } : {}), width: o.width, height: o.height, maps, links, ...(markers.length ? { markers } : {}) }
    : null;
}

/** The overview restricted to maps the (variant filtered) pack has; null when none remain. */
export function visibleOverview(ov: Overview, maps: GameMap[]): Overview | null {
  const ids = new Set(maps.map((m) => m.id));
  const list = ov.maps.filter((m) => ids.has(m.id));
  const shown = new Set(list.map((m) => m.id));
  return list.length
    ? {
        ...ov,
        maps: list,
        links: ov.links.filter((l) => shown.has(l.a) && shown.has(l.b)),
        ...(ov.markers ? { markers: ov.markers.filter((k) => !k.map || shown.has(k.map)) } : {}),
      }
    : null;
}

/** The reply's overview files; an older server sent one string. */
export const overviewSources = (v: string[] | string | null | undefined): string[] =>
  Array.isArray(v) ? v.filter((s) => typeof s === "string") : typeof v === "string" ? [v] : [];

/** The overviews with a map of the pack, and the index of the one holding the current map (else 0). */
export function pickOverview(files: (Overview | null)[], maps: GameMap[], currentId: string): { all: Overview[]; at: number } | null {
  const all = files.map((f) => f && visibleOverview(f, maps)).filter((f): f is Overview => !!f);
  if (!all.length) return null;
  return { all, at: Math.max(0, all.findIndex((f) => f.maps.some((m) => m.id === currentId))) };
}

export type Rect = [number, number, number, number];

/** Greedy placement in priority order: true for each rect that overlaps none kept before it. */
export function declutter(rects: (Rect | null)[], pad = 4): boolean[] {
  const kept: Rect[] = [];
  return rects.map((r) => {
    if (!r || kept.some((q) => r[0] < q[2] + pad && q[0] < r[2] + pad && r[1] < q[3] + pad && q[1] < r[3] + pad)) return false;
    kept.push(r);
    return true;
  });
}

/** The map under the overview point (x, y), if any. */
/** The map at a point; where pictures overlap, the one whose centre is nearest. */
export function mapAt(maps: OverviewMap[], x: number, y: number): OverviewMap | undefined {
  const far = (m: OverviewMap) => ((x - m.x - m.w / 2) / m.w) ** 2 + ((y - m.y - m.h / 2) / m.h) ** 2;
  let best: OverviewMap | undefined;
  for (const m of maps) if (x >= m.x && x <= m.x + m.w && y >= m.y && y <= m.y + m.h && (!best || far(m) < far(best))) best = m;
  return best;
}

/** Scale ceiling: past every map's handover scale, where zooming in opens the map instead. */
export const overviewMax = (maps: OverviewMap[], content: Size, box: Size, full: (id: string) => Size | undefined) =>
  Math.max(OVERVIEW_MAX_SCALE, overviewFit(content, box), ...maps.map((m) => {
    const f = full(m.id);
    return f ? 1.25 * handoverScale(m, f, box) : 0;
  }));

/** How much of the box a map covers along its tighter side: 1 is its own fit scale. */
export const fillRatio = (m: OverviewMap, scale: number, box: Size) => Math.max((m.w * scale) / box.w, (m.h * scale) / box.h);

/** A point in a map's own pixels, in overview units. */
export const toOverview = (m: Pick<OverviewMap, "k" | "ox" | "oy">, px: number, py: number) => ({ x: m.ox + m.k * px, y: m.oy + m.k * py });

/** Each group's label sits on its largest map: a scattered group's centroid can land on nothing. */
export function groupLabels(maps: OverviewMap[], groupOf: (id: string) => string | undefined): { group: string; x: number; y: number; n: number }[] {
  const big = new Map<string, OverviewMap>();
  for (const m of maps) {
    const g = groupOf(m.id);
    if (!g) continue;
    const b = big.get(g);
    if (!b || m.w * m.h > b.w * b.h) big.set(g, m);
  }
  const count = new Map<string, number>();
  for (const m of maps) {
    const g = groupOf(m.id);
    if (g) count.set(g, (count.get(g) ?? 0) + 1);
  }
  // Bigger regions first: they keep their label when labels collide.
  return [...big]
    .map(([group, m]) => ({ group, x: m.x + m.w / 2, y: m.y + m.h / 2, n: count.get(group) ?? 0 }))
    .sort((a, b) => b.n - a.n);
}

/** Region labels are fully shown near the fit scale and gone once zoomed in. */
export function labelAlpha(scale: number, fit: number): number {
  const r = scale / fit;
  return Math.min(1, Math.max(0, (3 - r) / 1.5));
}

/** The overview view that shows map `o` exactly as the map view `from` did. */
export function enterView(o: OverviewMap, from: View, content: Size, box: Size, max: number): View {
  const scale = Math.min(max, Math.max(overviewFit(content, box), from.scale / o.k));
  // Map pixel p sits at screen from.x + from.scale * p; keep that point (the box centre) still.
  const cx = box.w / 2;
  const cy = box.h / 2;
  const ux = o.ox + o.k * ((cx - from.x) / from.scale);
  const uy = o.oy + o.k * ((cy - from.y) / from.scale);
  return clampView({ scale, x: cx - ux * scale, y: cy - uy * scale }, content, box, max, OVERVIEW_PAD, true);
}

/** The map view that shows map `o` exactly as the overview view `v` does. */
export const mapView = (o: OverviewMap, v: View): View => ({ scale: v.scale * o.k, x: v.x + o.ox * v.scale, y: v.y + o.oy * v.scale });

/** Overview scale at which map `o` (full image `full` pixels) is at its own fit scale in the box. */
export const handoverScale = (o: OverviewMap, full: Size, box: Size) => fitScale(full, box) / o.k;

// One fetch per file for the life of the page; failures are not cached so a retry works.
const fileCache = new Map<string, Promise<Overview | null>>();
export function loadOverview(gameId: string, src: string): Promise<Overview | null> {
  const url = packUrl(gameId, src);
  let p = fileCache.get(url);
  if (!p) {
    p = track(fetch(url))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(parseOverview)
      .catch(() => null)
      .then((o) => {
        if (!o) fileCache.delete(url);
        return o;
      });
    fileCache.set(url, p);
  }
  return p;
}
