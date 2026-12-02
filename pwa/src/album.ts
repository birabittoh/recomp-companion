import { useEffect, useRef } from "preact/hooks";
import type { AlbumEffect, AlbumEntry, AlbumField, AlbumPage, Cond } from "./types";

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** A pack condition on one field; a field the entry lacks fails it, no condition passes. */
export function meets(e: Pick<AlbumEntry, "fields">, c: Cond | undefined): boolean {
  if (!c) return true;
  const v = e.fields?.[c.field];
  if (typeof v !== "number") return false;
  return (c.min === undefined || v >= c.min) && (c.max === undefined || v <= c.max);
}

/** The page's fields the entry has and may show now, in page order. */
export const shownFields = (page: AlbumPage, e: AlbumEntry): AlbumField[] =>
  (page.fields ?? []).filter((f) => typeof e.fields?.[f.id] === "number" && meets(e, f.show_when));

/** Strength 0..1 of one effect for an entry. */
export function effectAmount(fx: AlbumEffect, e: Pick<AlbumEntry, "fields">): number {
  const v = clamp01(e.fields?.[fx.field] ?? 0);
  return fx.invert ? 1 - v : v;
}

export interface ImageLook {
  /** Colour and opacity of a layer over the picture. */
  veil?: { color: string; opacity: number };
  /** CSS filter on the picture. */
  filter?: string;
}

/** How the page's effects draw an entry's picture. */
export function imageLook(page: AlbumPage, e: AlbumEntry): ImageLook {
  const out: ImageLook = {};
  const filters: string[] = [];
  for (const fx of page.image?.effects ?? []) {
    const a = effectAmount(fx, e);
    if (fx.kind === "veil") out.veil = { color: fx.color ?? "#ffffff", opacity: a };
    else if (fx.kind === "desaturate") filters.push(`saturate(${(1 - a).toFixed(3)})`);
    else if (fx.kind === "blur") filters.push(`blur(${(a * 8).toFixed(2)}px)`);
  }
  if (filters.length) out.filter = filters.join(" ");
  return out;
}

/** One number per effect, so a jump can be told from live change. */
export const lookKey = (page: AlbumPage, e: AlbumEntry): number[] => (page.image?.effects ?? []).map((fx) => effectAmount(fx, e));

/**
 * True when the effects should be drawn at once rather than eased: on the first draw and on any
 * jump bigger than live change makes between polls (a cached value replaced, another save).
 */
export function useSnap(values: number[]): boolean {
  const prev = useRef<number[] | null>(null);
  const snap = prev.current === null || prev.current.length !== values.length || values.some((v, i) => Math.abs(v - prev.current![i]) > 0.1);
  useEffect(() => {
    prev.current = values;
  });
  return snap;
}
