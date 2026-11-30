import type { MapTransform } from "./types";

/**
 * Screen angle in degrees, clockwise from straight up, for a heading in the
 * location's own (x, y) space (direction (sin h, cos h)). A transform maps the
 * direction to pixels the same way it maps positions, so flipped axes work.
 */
export function pinAngle(heading: number, t?: MapTransform): number {
  const dx = (t ? t.sx : 1) * Math.sin(heading);
  const dy = (t ? t.sz : 1) * Math.cos(heading);
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}

/** `next` shifted by whole turns so it lies within 180 degrees of `prev`: the short way round. */
export function unwrapAngle(prev: number, next: number): number {
  return next - 360 * Math.round((next - prev) / 360);
}

export interface Track {
  x: number;
  y: number;
  /** Cumulative degrees, or null when there is no heading. */
  a: number | null;
  /** Transition length for the move that produced this value; 0 on first show. */
  ms: number;
  at: number;
}

export const MIN_GLIDE_MS = 250;
export const MAX_GLIDE_MS = 6000;

/**
 * Next animation state for a pin. Moves glide over the time since the previous
 * update (so a steady stream looks continuous); the first value does not animate.
 */
export function nextTrack(prev: Track | null, x: number, y: number, angle: number | null, now: number): Track {
  if (!prev) return { x, y, a: angle, ms: 0, at: now };
  if (prev.x === x && prev.y === y && (angle === null ? prev.a === null : prev.a !== null && unwrapAngle(prev.a, angle) === prev.a)) return prev;
  const ms = Math.min(MAX_GLIDE_MS, Math.max(MIN_GLIDE_MS, now - prev.at));
  const a = angle === null ? null : prev.a === null ? angle : unwrapAngle(prev.a, angle);
  return { x, y, a, ms, at: now };
}
