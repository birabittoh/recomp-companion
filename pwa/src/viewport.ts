export interface View {
  x: number;
  y: number;
  scale: number;
}

export interface Size {
  w: number;
  h: number;
}

export const MAX_SCALE = 8;

/** Smallest scale that fits the whole map; never above 1 for small maps. */
export const fitScale = (content: Size, box: Size) => Math.min(box.w / content.w, box.h / content.h);

/** Keeps the map from being dragged out of view (centred when smaller than the box). */
export function clampView(v: View, content: Size, box: Size): View {
  const min = fitScale(content, box);
  const scale = Math.min(MAX_SCALE, Math.max(min, v.scale));
  const cw = content.w * scale;
  const ch = content.h * scale;
  const clamp = (pos: number, c: number, b: number) =>
    c <= b ? (b - c) / 2 : Math.min(0, Math.max(b - c, pos));
  return { scale, x: clamp(v.x, cw, box.w), y: clamp(v.y, ch, box.h) };
}

/** Zooms by `factor` keeping the screen point (px, py) fixed. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const scale = v.scale * factor;
  const k = scale / v.scale;
  return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}

export function centerOn(cx: number, cy: number, scale: number, box: Size): View {
  return { scale, x: box.w / 2 - cx * scale, y: box.h / 2 - cy * scale };
}

/** `x,y` of a map link's `at` parameter, in pack pixels; null when missing or malformed. */
export function parseAt(v: string | null | undefined): { x: number; y: number } | null {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(v ?? "");
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}
