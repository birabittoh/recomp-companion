import { useEffect, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import type { MapArea } from "../ext";
import { globeDrawing, place, project } from "../globe";
import type { Camera, GlobeBox, SceneDrawing, Shape } from "../globe";
import { Icon } from "../icons";
import { t } from "../i18n";
import { track } from "../progress";
import type { ModelFiles, SceneModel } from "../types";
import type { Size } from "../viewport";
import { heightAt, modelDrawing, readMesh, still } from "../worldmodel";
import type { WorldMesh } from "../worldmodel";

/** Texture pixels per unit of what is painted over the ground, where the graphics card allows it. */
export const DETAIL = 2;
/** How a model is first seen: this far off straight down. */
export const TILT = 0.85;
/** Milliseconds between two pictures of what moves by itself, besides the wait for the screen: about 30 a second. */
const PAUSE = 25;
/** Radians of tilt a pixel. */
export const TILT_RATE = 0.006;

export const image = (src: string) =>
  new Promise<HTMLImageElement | null>((done) => {
    const i = new Image();
    i.onload = () => done(i);
    i.onerror = () => done(null);
    i.src = src;
  });

export interface Loaded { mesh: WorldMesh; sheet: HTMLImageElement }
const models = new Map<string, Promise<Loaded | null>>();
export function loadModel(gameId: string, m: ModelFiles): Promise<Loaded | null> {
  const file = (rel: string) => packUrl(gameId, rel) + (m.v ? `?v=${encodeURIComponent(m.v)}` : "");
  const url = file(m.src);
  let p = models.get(url);
  if (!p) {
    const mesh = fetch(url).then(async (r) => (r.ok ? readMesh(await r.arrayBuffer(), m.count) : null)).catch(() => null);
    p = Promise.all([mesh, image(file(m.tiles))]).then(([mesh, sheet]) => {
      if (mesh && sheet) return { mesh, sheet };
      models.delete(url);
      return null;
    });
    models.set(url, p);
  }
  return p;
}

/** A canvas that draws a model, or without one the painted globe, for the component's life; no `shape`, nothing.
 * `load`: where the model comes from, if not from its files. */
export function useScene(gameId: string, shape: Shape | null, model: SceneModel | undefined, onFail: () => void, load?: () => Promise<Loaded | null>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const gl = useRef<SceneDrawing | null>(null);
  const mesh = useRef<WorldMesh | null>(null);
  const heights = useRef(new Map<string, number>());
  const [ready, setReady] = useState(false);
  const next = useRef({ timer: 0, frame: 0 });
  const rest = () => {
    clearTimeout(next.current.timer);
    cancelAnimationFrame(next.current.frame);
  };
  /** After each picture: `paint` it again from time to time, if something in the model moves by itself. */
  const animate = (paint: () => void) => {
    rest();
    if (!gl.current?.moves || still()) return;
    next.current.timer = window.setTimeout(() => (next.current.frame = requestAnimationFrame(() => {
      paint();
      animate(paint);
    })), PAUSE);
  };
  useEffect(() => {
    const c = canvas.current;
    if (!shape || !c) return;
    let live = true;
    const begin = (made: SceneDrawing | null) => {
      gl.current = made;
      if (made) setReady(true);
      else onFail();
    };
    const lost = (e: Event) => {
      e.preventDefault();
      onFail();
    };
    c.addEventListener("webglcontextlost", lost);
    if (!model) begin(globeDrawing(c));
    else void track(load ? load().catch(() => null) : loadModel(gameId, model)).then((m) => {
      if (!live) return;
      mesh.current = m && m.mesh;
      begin(m && modelDrawing(c, model, m.mesh, m.sheet, shape));
    });
    return () => {
      live = false;
      rest();
      c.removeEventListener("webglcontextlost", lost);
      gl.current?.free();
      gl.current = null;
    };
  }, []);
  /** How high the ground is where something stands, in the map's units; `moving` ones are not worth remembering. */
  const height = (p: Stand): number => {
    if (!model || !mesh.current) return 0;
    const [k, ox, oy] = model.at;
    const near = p.height ?? p.near;
    const key = `${p.x},${p.y},${p.height},${p.near}`;
    const h = heights.current.get(key) ?? heightAt(mesh.current, (p.x - ox) / k, (p.y - oy) / k, { near, below: p.height !== undefined, front: model.front });
    if (!p.moving) heights.current.set(key, h);
    // Who walks stays on the floor they are on.
    else if (near !== undefined) p.near = h;
    return k * h;
  };
  /** Where something is now, if a part of the model takes it along. */
  const ride = (p: Stand): { x: number; y: number } => {
    const m = p.part === undefined ? null : gl.current?.part?.(p.part);
    if (!m || !model) return p;
    const [k, ox, oy] = model.at;
    const [x, y, z] = [(p.x - ox) / k, p.height ?? 0, (p.y - oy) / k];
    return { x: k * (m[0] * x + m[1] * y + m[2] * z + m[3]) + ox, y: k * (m[8] * x + m[9] * y + m[10] * z + m[11]) + oy };
  };
  return { canvas, gl, ready, height, animate, ride };
}

/** Something that stands on the ground, at a place of the map; `angle`: the way it faces, degrees clockwise from north.
 * Which ground, where there are several floors: `height` is its own, `near` about where it should be (the model's units). */
export interface Stand { el: HTMLElement; x: number; y: number; angle?: number | null; moving?: boolean; height?: number; near?: number; part?: number }

/** Moves all of them to where the camera sees their places; those on the far side are hidden (labels are the caller's). */
export function putStands(stands: Map<string, Stand>, c: Camera, shape: Shape, g: GlobeBox, box: Size, height: (p: Stand) => number, ride: (p: Stand) => { x: number; y: number } = (p) => p) {
  const at = new Map<string, { x: number; y: number; seen: boolean }>();
  for (const [key, p] of stands) {
    const h = height(p);
    const to = ride(p);
    const q = project(c, shape, box, place(shape, g, to.x, to.y, h));
    at.set(key, q);
    p.el.style.translate = `${q.x}px ${q.y}px`;
    if (p.el.classList.contains("ov-label")) continue;
    p.el.style.visibility = q.seen ? "visible" : "hidden";
    if (p.angle == null) continue;
    // Where a step ahead shows: the map may be turned.
    const way = (p.angle * Math.PI) / 180;
    const next = project(c, shape, box, place(shape, g, p.x + 2 * Math.sin(way), p.y - 2 * Math.cos(way), h));
    p.el.style.setProperty("--rot", `${(Math.atan2(next.x - q.x, q.y - next.y) * 180) / Math.PI}deg`);
  }
  return at;
}

/** Coloured areas, as .map-areas in styles.css draws them. */
export function paintAreas(c: CanvasRenderingContext2D, areas: MapArea[]) {
  c.lineCap = "round";
  for (const a of areas) {
    const p = new Path2D(a.path);
    c.fillStyle = c.strokeStyle = a.color;
    c.lineWidth = a.line ?? 1;
    if (!a.line) {
      c.globalAlpha = a.faint ? 0.15 : 0.55;
      c.fill(p, "evenodd");
    }
    c.globalAlpha = a.faint ? 0.5 : 1;
    c.stroke(p);
  }
  c.globalAlpha = 1;
}

/** Sizes a canvas for `g` at `k` pixels a unit; what is drawn on it is then in the map's units. */
export function sheetFor(canvas: HTMLCanvasElement, g: GlobeBox, k: number): CanvasRenderingContext2D {
  canvas.width = Math.round(g[2] * k);
  canvas.height = Math.round(g[3] * k);
  const c = canvas.getContext("2d")!;
  c.setTransform(k, 0, 0, k, -g[0] * k, -g[1] * k);
  return c;
}

/** Puts a turned or tilted view straight again; there only while it is one. Its needle keeps to the north. */
export function Compass({ turn, onReset }: { turn: number; onReset: () => void }) {
  return (
    <button class="icon-btn" aria-label={t("North up")} title={t("North up")} onClick={onReset}>
      <Icon name="compass" style={{ transform: `rotate(${-turn - Math.PI / 4}rad)` }} />
    </button>
  );
}
