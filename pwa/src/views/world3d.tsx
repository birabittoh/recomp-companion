import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import { drawOneAlt } from "../alts";
import type { MapArea } from "../ext";
import { camera, clampScene, moveScene, sceneFit, unproject } from "../globe";
import type { GlobeBox, SceneView, Shape } from "../globe";
import { Icon } from "../icons";
import { t } from "../i18n";
import { declutter, groupLabels, labelAlpha, mapAt, overviewMax } from "../overview";
import type { Rect } from "../overview";
import { onControl, usePanZoom } from "../panzoom";
import { track } from "../progress";
import type { Overview } from "../types";
import type { Size } from "../viewport";
import { ViewButtons, OverviewControls, OverviewMark, OverviewPin, playerOn } from "./mapoverview";
import type { OverviewProps } from "./mapoverview";
import { Compass, DETAIL, TILT, TILT_RATE, image, paintAreas, putStands, sheetFor, useScene } from "./scene";
import type { Stand } from "./scene";

/** The globe goes this much closer than the flat overview before a map opens. */
const CLOSER = 2;
/** How long a flick keeps turning it: the speed falls to a third in this many ms. */
const GLIDE = 280;

const NONE: MapArea[] = [];

/** The overview as one flat picture, all around the globe; with no `pictures`, only what is drawn on them. */
function paint(canvas: HTMLCanvasElement, ov: Overview, g: GlobeBox, k: number, pictures: (HTMLImageElement | null)[] | null, areas: MapArea[], rings: { id: string; color: string }[]) {
  const c = sheetFor(canvas, g, k);
  if (pictures) {
    c.fillStyle = ov.color ?? "#2a4a6a";
    c.fillRect(...g);
  }
  c.imageSmoothingEnabled = false;
  ov.maps.forEach((m, i) => pictures?.[i] && c.drawImage(pictures[i]!, m.x, m.y, m.w, m.h));
  paintAreas(c, areas);
  c.lineWidth = 2;
  for (const r of rings) {
    const m = ov.maps.find((x) => x.id === r.id);
    if (!m) continue;
    c.strokeStyle = r.color;
    c.strokeRect(m.x, m.y, m.w, m.h);
  }
}

/** Where the last view looked, and how close it was (1: all of it in sight): another one starts there. */
export interface Spot { x: number; y: number; zoom: number }

/** The world overview around a globe, or its 3D model, flat or around one: drag moves it, a pinch or the wheel goes
 * closer, a tap opens a map. A model also turns and tilts: two fingers, or the right button. */
export function World3d(props: OverviewProps & { onFail: () => void; spot: { current: Spot | null } }) {
  const shape: Shape = props.globeOn ? "globe" : "plane";
  const model = props.modelOn ? props.ov.model : undefined;
  const g: GlobeBox = props.ov.globe ?? [0, 0, props.ov.width, props.ov.height];
  const { ov, drawn } = useMemo(() => drawOneAlt(props.ov, props.maps, props.loc?.map_id ?? null), [props.ov, props.maps, props.loc?.map_id]);
  const currentId = drawn(props.currentId);
  const box = useRef<HTMLDivElement>(null);
  const { canvas, gl, ready, height, animate } = useScene(props.gameId, shape, model, props.onFail);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const byId = useMemo(() => new Map(props.maps.map((m) => [m.id, m])), [props.maps]);
  const pin = useMemo(() => playerOn(ov, byId, props.world, props.loc), [ov, byId, props.world, props.loc]);
  const hereId = props.loc && ov.maps.some((m) => m.id === props.loc!.map_id) ? props.loc.map_id : null;

  const start = useMemo((): SceneView => {
    const s = props.spot.current;
    const m = ov.maps.find((x) => x.id === currentId);
    const at = pin ?? (m ? { x: m.x + m.w / 2, y: m.y + m.h / 2 } : { x: ov.width / 2, y: ov.height / 2 });
    // The whole plane is seen from its middle.
    const { x, y } = s ?? (shape === "plane" ? { x: g[0] + g[2] / 2, y: g[1] + g[3] / 2 } : at);
    return { x, y, scale: 0, turn: 0, tilt: model ? TILT : 0 };
  }, []);
  const view = useRef(start);
  const fit = () => sceneFit(shape, g, sizeRef.current);
  // From afar a globe is seen straight on: tilted, it would leave the box.
  const seen = (v = view.current): SceneView =>
    shape === "plane" ? v : { ...v, tilt: v.tilt * Math.min(1, Math.max(0, (v.scale / fit() - 1) / 1.5)) };
  const max = () => CLOSER * overviewMax(ov.maps, { w: ov.width, h: ov.height }, sizeRef.current, (id) => {
    const m = byId.get(id);
    return m && { w: m.width, h: m.height };
  });

  // What stands on the ground: moved with it every frame, outside Preact's render.
  const spots = useRef(new Map<string, Stand>());
  const put = (key: string, x: number, y: number, angle?: number | null) => (el: HTMLElement | null) => {
    if (el) spots.current.set(key, { el, x, y, angle });
    else spots.current.delete(key);
  };
  // Region labels from afar, the maps' names from near, the larger ones first.
  const names = useMemo(() => {
    const groups = groupLabels(ov.maps, (id) => byId.get(id)?.group);
    return [
      ...(groups.length > 1 ? groups : []).map((l) => ({ key: `g:${l.group}`, text: l.group, x: l.x, y: l.y, far: true })),
      ...[...ov.maps].sort((a, b) => b.w * b.h - a.w * a.h).map((m) => ({ key: `m:${m.id}`, text: byId.get(m.id)?.title ?? m.id, x: m.x + m.w / 2, y: m.y + m.h / 2, far: false })),
    ];
  }, [ov, byId]);
  const widths = useRef(new Map<string, number>());
  const [turned, setTurned] = useState<number | null>(null);

  const draw = () => {
    const s = sizeRef.current;
    if (!s.w || !gl.current) return;
    const v = seen();
    const c = camera(v, shape, g, s);
    const paint = () => gl.current?.draw(c, shape, s, g);
    paint();
    animate(paint);
    props.spot.current = { x: v.x, y: v.y, zoom: v.scale / fit() };
    const at = putStands(spots.current, c, shape, g, s, height);
    // Seen as at first: nothing for the compass to do.
    const off = !!model && (Math.abs(v.turn) > 0.01 || Math.abs(v.tilt - seen({ ...view.current, tilt: TILT }).tilt) > 0.01);
    setTurned(off ? v.turn : null);
    const near = labelAlpha(view.current.scale, fit()) < 0.4 || !names.some((n) => n.far);
    const shown = declutter(names.map((n): Rect | null => {
      const q = at.get(n.key);
      const el = spots.current.get(n.key)?.el;
      if (!q?.seen || !el || n.far === near) return null;
      let w = widths.current.get(n.key);
      if (!w && (w = el.scrollWidth)) widths.current.set(n.key, w);
      return [q.x - (w ?? 0) / 2, q.y - 10, q.x + (w ?? 0) / 2, q.y + 10];
    }));
    names.forEach((n, i) => spots.current.get(n.key)?.el.classList.toggle("off", !shown[i]));
  };
  const drawNow = useRef(draw);
  drawNow.current = draw;
  const frame = useRef(0);
  const redraw = () => {
    frame.current ||= requestAnimationFrame(() => {
      frame.current = 0;
      drawNow.current();
    });
  };

  const glide = useRef(0);
  const speed = useRef({ x: 0, y: 0, t: 0 });
  const go = (v: SceneView) => {
    view.current = clampScene(v, shape, g, fit(), max());
    redraw();
  };
  const stop = () => cancelAnimationFrame(glide.current);

  const openAt = (px: number, py: number) => {
    const p = unproject(camera(seen(), shape, g, sizeRef.current), shape, g, sizeRef.current, px, py);
    const m = p && mapAt(ov.maps, p.x, p.y);
    if (m) props.onOpen(m.id);
  };
  const pz = usePanZoom({
    box,
    // The gestures are the flat map's: each starts from a view at 0, 0.
    view: () => ({ x: 0, y: 0, scale: view.current.scale }),
    set: (to) => {
      stop();
      const was = view.current;
      const v = { ...moveScene(seen(was), shape, g, sizeRef.current, to), tilt: was.tilt };
      const now = performance.now();
      const dt = Math.max(1, now - speed.current.t);
      const moved = to.scale === was.scale && dt < 100;
      // The short way over the date line.
      const dx = shape === "globe" ? v.x - was.x - g[2] * Math.round((v.x - was.x) / g[2]) : v.x - was.x;
      speed.current = { x: moved ? dx / dt : 0, y: moved ? (v.y - was.y) / dt : 0, t: now };
      go(v);
    },
    fit,
    max,
    onZoomInPast: openAt,
    onTwist: model && ((turn, up) => {
      stop();
      speed.current.t = 0;
      go({ ...view.current, turn: view.current.turn - turn, tilt: view.current.tilt + up * TILT_RATE });
    }),
  });
  const wasDragging = useRef(false);
  useEffect(() => {
    const let_go = wasDragging.current && !pz.dragging;
    wasDragging.current = pz.dragging;
    const s = speed.current;
    let last = performance.now();
    if (!let_go || last - s.t > 60 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const step = (now: number) => {
      const dt = Math.max(0, now - last);
      last = now;
      const slow = Math.exp(-dt / GLIDE);
      s.x *= slow;
      s.y *= slow;
      go({ ...view.current, x: view.current.x + s.x * dt, y: view.current.y + s.y * dt });
      if (Math.hypot(s.x, s.y) * view.current.scale > 0.01) glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
  }, [pz.dragging]);

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!size.w) return;
    const first = !view.current.scale;
    go(first ? { ...view.current, scale: fit() * (props.spot.current?.zoom ?? 1) } : view.current);
  }, [size.w, size.h]);

  useEffect(() => () => {
    stop();
    cancelAnimationFrame(frame.current);
  }, []);

  const areas = props.areas?.length ? props.areas : NONE;
  const [pictures, setPictures] = useState<(HTMLImageElement | null)[] | null>(null);
  const files = ov.maps.map((m) => m.thumb).join("|");
  useEffect(() => {
    if (model) return;
    let live = true;
    void track(Promise.all(ov.maps.map((m) => image(packUrl(props.gameId, m.thumb))))).then((p) => live && setPictures(p));
    return () => void (live = false);
  }, [files, props.gameId]);
  const sheet = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!ready || !gl.current || (!model && pictures?.length !== ov.maps.length)) return;
    const style = getComputedStyle(box.current!);
    const color = (name: string) => style.getPropertyValue(name).trim() || "#fff";
    const rings = [{ id: currentId, color: color("--primary") }, ...(hereId ? [{ id: hereId, color: color("--player") }] : [])];
    sheet.current ??= document.createElement("canvas");
    paint(sheet.current, ov, g, Math.min(DETAIL, gl.current.limit / Math.max(g[2], g[3])), pictures, areas, rings);
    gl.current.picture(sheet.current);
    canvas.current!.style.visibility = "visible";
    redraw();
  }, [ready, pictures, areas, currentId, hereId]);
  // New markers, names or a new place of the pin.
  useLayoutEffect(redraw);

  return (
    <div
      class={`map-wrap overview scene ${shape}${pz.dragging ? " dragging" : ""}`}
      ref={box}
      role="region"
      aria-label={model ? t("3D map") : t("Globe")}
      {...pz.handlers}
      onPointerDown={(e) => {
        stop();
        speed.current.t = 0;
        pz.handlers.onPointerDown(e);
      }}
      onContextMenu={(e) => model && e.preventDefault()}
      onClick={(e) => {
        if (pz.gesture.current.moved || onControl(e)) return;
        const p = pz.local(e);
        openAt(p.x, p.y);
      }}
    >
      <canvas ref={canvas} style={{ visibility: "hidden" }} />
      <div class="ov-layer scene-layer">
        {names.map((n) => <div key={n.key} class={`ov-label off${n.far ? "" : " near"}`} ref={put(n.key, n.x, n.y)}>{n.text}</div>)}
        {ov.markers?.filter((k) => !props.hidden?.includes(k.kind)).map((k) => {
          const key = `${k.kind}:${k.x},${k.y}`;
          return <OverviewMark key={key} mark={k} gameId={props.gameId} flag={props.flag} el={put(key, k.x, k.y)} />;
        })}
        {pin && <OverviewPin angle={pin.angle} el={put("pin", pin.x, pin.y, pin.angle)} />}
      </div>
      <div class="map-ctl" onPointerDown={(e) => e.stopPropagation()}>
        <button class="icon-btn" aria-label={t("Zoom in")} onClick={() => pz.zoomBy(1.6, size.w / 2, size.h / 2)}><Icon name="plus" /></button>
        <button class="icon-btn" aria-label={t("Zoom out")} onClick={() => pz.zoomBy(1 / 1.6, size.w / 2, size.h / 2)}><Icon name="minus" /></button>
        <ViewButtons {...props} />
        {turned !== null && <Compass turn={turned} onReset={() => go({ ...view.current, turn: 0, tilt: TILT })} />}
      </div>
      <OverviewControls {...props} />
    </div>
  );
}
