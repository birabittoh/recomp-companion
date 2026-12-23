import { useEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { zoomAt } from "./viewport";
import type { View } from "./viewport";

export interface PanZoomOpts {
  box: RefObject<HTMLElement | null>;
  view: () => View;
  /** Applies a view; the caller clamps it. */
  set: (v: View) => void;
  /** Smallest scale; zooming out below it counts as zooming out past. */
  fit: () => number;
  /** Any deliberate pan or zoom. */
  onUser?: () => void;
  /** Two fingers that turn (radians, clockwise) or move up together (pixels), or a drag with the right button, Ctrl or
   * Shift. Two fingers then no longer pan. */
  onTwist?: (turn: number, up: number) => void;
  /** A zoom out gesture while already at the smallest scale. */
  onZoomOutPast?: () => void;
  /** Largest scale, for onZoomInPast. */
  max?: () => number;
  /** A zoom in gesture while already at the largest scale, about screen point (px, py). */
  onZoomInPast?: (px: number, py: number) => void;
  /** After any zoom in about screen point (px, py): the cursor, the pinch centre or the box centre. */
  onZoomIn?: (px: number, py: number) => void;
}

// Shrinking by this much in total, while at the smallest scale, counts as intent.
const PAST_FACTOR = 0.8;
const PAST_IDLE_MS = 500;
// Radians a pixel of a sideways drag that turns the view.
const TWIST = 0.006;

/** A double click that started on a control: quick presses of the zoom buttons are not a zoom in. */
export const onControl = (e: Event) => !!(e.target as HTMLElement | null)?.closest?.("button, .map-ctl, .map-card, .ov-switch");

/** One pointer pans, two pinch, the wheel zooms; shared by the map and the overview. */
export function usePanZoom(o: PanZoomOpts) {
  const opts = useRef(o);
  opts.current = o;
  const [dragging, setDragging] = useState(false);
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: false, startDist: 0 });
  const over = useRef({ f: 1, t: 0 });

  const local = (e: { clientX: number; clientY: number }) => {
    const r = opts.current.box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const atMin = () => opts.current.view().scale <= opts.current.fit() * 1.005;
  const atMax = () => !!opts.current.max && opts.current.view().scale >= opts.current.max() * 0.995;

  // True when the zoom was swallowed because it pushed past the smallest or largest scale.
  const pastMin = (f: number, px: number, py: number): boolean => {
    const op = opts.current;
    const s = over.current;
    const out = f < 1 && !!op.onZoomOutPast && atMin();
    const inn = f > 1 && !!op.onZoomInPast && atMax();
    if (!out && !inn) {
      s.f = 1;
      return false;
    }
    const now = performance.now();
    if (now - s.t > PAST_IDLE_MS || (s.f < 1) !== out) s.f = 1;
    s.t = now;
    s.f *= f;
    if (out ? s.f < PAST_FACTOR : s.f > 1 / PAST_FACTOR) {
      s.f = 1;
      if (out) op.onZoomOutPast!();
      else op.onZoomInPast!(px, py);
    }
    return true;
  };
  // The factor that stays within [fit, max]: zooming past a limit must not move the view.
  const limit = (f: number) => {
    const op = opts.current;
    const s = op.view().scale;
    const hi = op.max ? op.max() / s : Infinity;
    return Math.min(hi, Math.max(op.fit() / s, f));
  };
  const zoomed = (f: number, px: number, py: number) => {
    if (f > 1) opts.current.onZoomIn?.(px, py);
  };

  const pinchDist = () => {
    const [a, b] = [...ptrs.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const onPointerDown = (e: PointerEvent) => {
    ptrs.current.set(e.pointerId, local(e));
    over.current.f = 1;
    gesture.current = { moved: false, startDist: pinchDist() };
  };
  const onPointerMove = (e: PointerEvent) => {
    const prev = ptrs.current.get(e.pointerId);
    if (!prev) return;
    const op = opts.current;
    const cur = local(e);
    const v = op.view();
    if (ptrs.current.size === 1) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      if (!gesture.current.moved && Math.hypot(dx, dy) < 4) return;
      if (!gesture.current.moved) {
        gesture.current.moved = true;
        op.onUser?.();
        setDragging(true);
        op.box.current!.setPointerCapture(e.pointerId);
      }
      ptrs.current.set(e.pointerId, cur);
      if (op.onTwist && (e.buttons & 2 || e.ctrlKey || e.shiftKey)) op.onTwist(dx * TWIST, -dy);
      else op.set({ ...v, x: v.x + dx, y: v.y + dy });
    } else if (ptrs.current.size === 2) {
      const others = [...ptrs.current.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - others.x, prev.y - others.y) || 1;
      const after = Math.hypot(cur.x - others.x, cur.y - others.y) || 1;
      const cx = (cur.x + others.x) / 2;
      const cy = (cur.y + others.y) / 2;
      const pcx = (prev.x + others.x) / 2;
      const pcy = (prev.y + others.y) / 2;
      gesture.current.moved = true;
      op.onUser?.();
      ptrs.current.set(e.pointerId, cur);
      if (op.onTwist) {
        const turn = Math.atan2(cur.y - others.y, cur.x - others.x) - Math.atan2(prev.y - others.y, prev.x - others.x);
        op.onTwist(turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI)), pcy - cy);
      }
      if (pastMin(after / before, cx, cy)) return;
      const z = zoomAt(v, limit(after / before), pcx, pcy);
      op.set(op.onTwist ? z : { ...z, x: z.x + (cx - pcx), y: z.y + (cy - pcy) });
      zoomed(after / before, cx, cy);
    }
  };
  const onPointerUp = (e: PointerEvent) => {
    ptrs.current.delete(e.pointerId);
    over.current.f = 1;
    if (ptrs.current.size === 0) setDragging(false);
  };

  useEffect(() => {
    const el = opts.current.box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const op = opts.current;
      const p = local(e);
      op.onUser?.();
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
      if (pastMin(f, p.x, p.y)) return;
      op.set(zoomAt(op.view(), limit(f), p.x, p.y));
      zoomed(f, p.x, p.y);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  /** Zooms about a screen point; a zoom past the smallest or largest scale goes past it at once. */
  const zoomBy = (f: number, px: number, py: number) => {
    const op = opts.current;
    if (f < 1 && op.onZoomOutPast && atMin()) return op.onZoomOutPast();
    if (f > 1 && op.onZoomInPast && atMax()) return op.onZoomInPast(px, py);
    op.set(zoomAt(op.view(), limit(f), px, py));
    zoomed(f, px, py);
  };

  return { dragging, gesture, local, zoomBy, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}
