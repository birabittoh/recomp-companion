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

/**
 * Keeps the map from being dragged out of view; `pad` px stay free at the edges. Content smaller
 * than the box may sit anywhere inside it rather than snap to the centre, so zooming out and back
 * in about one point retraces the same views.
 */
export function clampView(v: View, content: Size, box: Size, max = MAX_SCALE, pad = 0, loose = false): View {
  const min = fitScale(content, { w: Math.max(1, box.w - 2 * pad), h: Math.max(1, box.h - 2 * pad) });
  const scale = Math.min(max, Math.max(min, v.scale));
  const cw = content.w * scale;
  const ch = content.h * scale;
  // Loose: only the box centre must stay over the content, so zooming about it is never clamped.
  const clamp = (pos: number, c: number, b: number) =>
    loose
      ? Math.min(b / 2, Math.max(b / 2 - c, pos))
      : c <= b - 2 * pad ? Math.min(b - c - pad, Math.max(pad, pos)) : Math.min(pad, Math.max(b - c - pad, pos));
  return { scale, x: clamp(v.x, cw, box.w), y: clamp(v.y, ch, box.h) };
}

/** Zooms by `factor` keeping the screen point (px, py) fixed. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const scale = v.scale * factor;
  const k = scale / v.scale;
  return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}

/** The whole content at its fit scale, centred. */
export function fitView(content: Size, box: Size, pad = 0): View {
  const scale = fitScale(content, { w: Math.max(1, box.w - 2 * pad), h: Math.max(1, box.h - 2 * pad) });
  return { scale, x: (box.w - content.w * scale) / 2, y: (box.h - content.h * scale) / 2 };
}

export function centerOn(cx: number, cy: number, scale: number, box: Size): View {
  return { scale, x: box.w / 2 - cx * scale, y: box.h / 2 - cy * scale };
}

/** `x,y` of a map link's `at` parameter, in pack pixels; null when missing or malformed. */
export function parseAt(v: string | null | undefined): { x: number; y: number } | null {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(v ?? "");
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}
