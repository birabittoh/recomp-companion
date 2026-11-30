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

/** The pin is drawn this far behind the newest sample so there is always a next one to move towards. */
export const RENDER_DELAY_MS = 150;
/** A move never takes longer than this, however far apart the samples arrived. */
export const MAX_SPAN_MS = 6000;

interface Sample {
  x: number;
  y: number;
  /** Cumulative degrees, or null when there is no heading. */
  a: number | null;
  /** Arrival time in ms. */
  t: number;
}

export interface Pose {
  x: number;
  y: number;
  a: number | null;
}

/**
 * Smooths a stream of location samples. The pin shows the position RENDER_DELAY_MS
 * ago, linearly interpolated between the two samples around that time, so a steady
 * 10 Hz stream is continuous and a 3 s poll glides like before. A jump farther
 * than `jump` (a teleport) snaps. Headings take the short way round.
 */
export class PinAnimator {
  private s: Sample[] = [];
  constructor(
    private jump: number,
    private delay = RENDER_DELAY_MS,
  ) {}

  push(x: number, y: number, angle: number | null, t: number): void {
    const last = this.s[this.s.length - 1];
    if (!last) {
      this.s.push({ x, y, a: angle, t });
      return;
    }
    if (Math.hypot(x - last.x, y - last.y) > this.jump) {
      this.s = [{ x, y, a: angle, t }];
      return;
    }
    const a = angle === null ? null : last.a === null ? angle : unwrapAngle(last.a, angle);
    if (last.x === x && last.y === y && a === last.a) return;
    this.s.push({ x, y, a, t: Math.max(t, last.t + 1) });
    if (this.s.length > 64) this.s.shift();
  }

  at(now: number): Pose {
    const s = this.s;
    const r = now - this.delay;
    while (s.length > 2 && s[1].t <= r) s.shift();
    const a = s[0];
    if (s.length === 1 || r >= s[1].t) {
      const e = s[s.length - 1];
      return { x: e.x, y: e.y, a: e.a };
    }
    const b = s[1];
    const start = Math.max(a.t, b.t - MAX_SPAN_MS);
    if (r <= start) return { x: a.x, y: a.y, a: a.a };
    const f = (r - start) / (b.t - start);
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, a: b.a === null ? null : a.a === null ? b.a : a.a + (b.a - a.a) * f };
  }

  /** True once the pin has reached the newest sample, so the frame loop can rest. */
  settled(now: number): boolean {
    const last = this.s[this.s.length - 1];
    return !last || now - this.delay >= last.t;
  }
}
