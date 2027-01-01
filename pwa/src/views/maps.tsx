import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import { milestoneMarkers, milestoneViews, milestoneTitle } from "../catalogue";
import { Icon } from "../icons";
import { t } from "../i18n";
import { pt } from "../packstrings";
import { linkHref } from "../pages";
import { formatNumber } from "../format";
import { UnitSign, unitTitle, withUnit } from "../unitsign";
import { track } from "../progress";
import { showQuery } from "../router";
import { KindGlyph, kindInfo, kindStyle, useMarkerKinds } from "../markerkinds";
import type { GameData, GameMap, MapModel, Marker, MapTimeline, Overview, SceneModel } from "../types";
import { effectiveVariant, matchesVariant } from "../variant";
import { extension } from "../ext";
import type { MapArea } from "../ext";
import { MapAreas } from "./mapareas";
import { MarkerFinder } from "./markerlist";
import { findMap } from "../mapalias";
import { ActorAnimator, PinAnimator, pinAngle } from "../pin";
import { flagReader } from "../flags";
import { useBlobs } from "../blobs";
import { readMilestone, readValue } from "../derive";
import type { Read } from "../derive";
import { MAX_TILT, camera, moveScene, sceneFit } from "../globe";
import { onControl, usePanZoom } from "../panzoom";
import { loadOverview, overviewSources, pickOverview } from "../overview";
import { AltSwitch } from "./altswitch";
import { ViewButtons, WorldOverview } from "./mapoverview";
import { Compass, DETAIL, TILT, TILT_RATE, paintAreas, putStands, sheetFor, useScene } from "./scene";
import { partThere } from "../worldmodel";
import type { Loaded, Stand } from "./scene";
import { World3d } from "./world3d";
import type { Spot } from "./world3d";
import type { OverviewEntry } from "./mapoverview";
import { altMembers, altView, collapseAlts, locOnSibling, rememberAlt, sameAltGroup } from "../alts";
import { MAX_SCALE, centerOn, clampView, fitScale, fitView, parseAt, zoomAt } from "../viewport";
import type { Size, View } from "../viewport";

/** A marker as the map shows it. */
export interface Pt {
  key: string;
  x: number;
  y: number;
  title: string;
  done?: boolean;
  focusId?: string;
  kind?: string;
  detail?: string;
  /** When it is there; no spoiler. */
  when?: string;
  dest?: string;
  /** Game flag of a chest or hidden item; opened is its state, undefined when unknown. */
  flag?: number;
  opened?: boolean;
  objectId?: number;
  /** In the 3D model. */
  height?: number;
  part?: number;
  beyond?: [number, number];
  /** Stays when live actors replace the static NPC markers: it stands for a page entry and carries a done tick. */
  linked?: boolean;
  /** Pack relative image of what it holds. */
  icon?: string;
  unit?: Marker["unit"];
  links?: Marker["links"];
  glyph?: string;
}

/** A live actor in map pixels. */
interface ActorPin {
  id: string;
  x: number;
  y: number;
  /** Degrees clockwise from up; null draws a plain dot. */
  angle: number | null;
  kind: string;
  label?: string;
}

interface Pin {
  x: number;
  y: number;
  /** Degrees clockwise from up; null draws a plain dot. */
  angle: number | null;
  label?: string;
}

const KIND_IDS = ["chest", "npc", "save", "shop", "interact", "passage", "enemy"];
const kindClass = (k: string) => (KIND_IDS.includes(k) ? k : "other");

// Kinds the pack starts hidden are stored as the viewer's choice once they touch any chip.
const HIDDEN_KEY = "rcomp.map.hidden-kinds";
const hiddenKey = (pack: GameData["pack"]) => (pack?.marker_kinds ? `${HIDDEN_KEY}:${pack.id}` : HIDDEN_KEY);
// The kinds there were at that choice: one the pack added since, or that nothing tells of, starts as the pack says.
const knownKey = (pack: GameData["pack"]) => `rcomp.map.known-kinds:${pack?.id ?? ""}`;
const loadHidden = (pack: GameData["pack"]): string[] => {
  const initial = (pack?.marker_kinds ?? []).filter((k) => k.hidden).map((k) => k.id);
  try {
    const v = JSON.parse(localStorage.getItem(hiddenKey(pack)) ?? "null");
    if (!Array.isArray(v)) return initial;
    const known = JSON.parse(localStorage.getItem(knownKey(pack)) ?? "[]");
    return [...new Set([...v.filter((x) => typeof x === "string"), ...initial.filter((k) => !Array.isArray(known) || !known.includes(k))])];
  } catch {
    return initial;
  }
};
// Whether the timeline slider is out, per pack.
const timelineKey = (pack: GameData["pack"]) => `rcomp.map.timeline:${pack?.id ?? ""}`;
const loadTimelineOn = (pack: GameData["pack"]): boolean => {
  try {
    return localStorage.getItem(timelineKey(pack)) === "1";
  } catch {
    return false;
  }
};
const saveTimelineOn = (on: boolean, pack: GameData["pack"]) => {
  try {
    localStorage.setItem(timelineKey(pack), on ? "1" : "0");
  } catch {
    // storage can be blocked; the choice then lasts for the session only
  }
};

// Whether the world shows as a globe, and it and the maps as their 3D models, per pack.
type WorldLook = "globe" | "3d";
const lookKey = (look: WorldLook, pack: GameData["pack"]) => `rcomp.map.${look}:${pack?.id ?? ""}`;
const loadLook = (look: WorldLook, pack: GameData["pack"]): boolean => {
  try {
    return localStorage.getItem(lookKey(look, pack)) === "1";
  } catch {
    return false;
  }
};
const saveLook = (look: WorldLook, on: boolean, pack: GameData["pack"]) => {
  try {
    localStorage.setItem(lookKey(look, pack), on ? "1" : "0");
  } catch {
    // storage can be blocked; the choice then lasts for the session only
  }
};

type Stop = MapTimeline["stops"][number];

// The last stop at or before the value; undefined before the first.
function stopAt(stops: Stop[], value: number): number | undefined {
  let at: number | undefined;
  stops.forEach((s, i) => {
    if (s.value <= value) at = i;
  });
  return at;
}

// The stops at which something on this map changes, the first one included; none when nothing ever does.
function mapStops(tl: MapTimeline, markers: Marker[], model?: MapModel): Stop[] {
  const parts = Object.keys(model?.during ?? {}).map(Number);
  const moving = markers.filter((m) => m.during?.length || (m.read && sameRead(m.read, tl.read)));
  if (!moving.length && !parts.length) return [];
  const state = (value: number) => {
    const at: StoryAt = { value, read: tl.read, away: true };
    return moving.map((m) => `${onTimeline(m, at) ? 1 : 0}${m.read && sameRead(m.read, tl.read) ? (value >= (m.total ?? 1) ? 1 : 0) : ""}`).join("") + parts.map((n) => (partThere(model!, n, value) ? 1 : 0)).join("");
  };
  const out: Stop[] = [];
  let last: string | undefined;
  for (const s of tl.stops) {
    const k = state(s.value);
    if (k !== last) out.push(s);
    last = k;
  }
  return out.length > 1 ? out : [];
}

/** The progress slider above the map: earlier and later, the stop's label, a way back to the save's point. */
function TimelineBar(props: { stops: Stop[]; idx: number; max: number; now?: number; details: boolean; onPick: (i: number) => void }) {
  const { stops, idx, max, now } = props;
  const stop = stops[idx];
  const label = pt(stop.label) ?? stop.label;
  const detail = props.details ? pt(stop.detail) : undefined;
  const pos = (i: number) => `${max ? (i / max) * 100 : 0}%`;
  return (
    <div class="timeline-bar">
      <button class="icon-btn" disabled={idx <= 0} aria-label={t("Earlier")} onClick={() => props.onPick(idx - 1)}><Icon name="chev_left" /></button>
      <div class="timeline-track">
        <input type="range" min={0} max={max} step={1} value={idx} aria-label={t("Timeline")} aria-valuetext={label} disabled={!max}
          onInput={(e) => props.onPick(Number((e.target as HTMLInputElement).value))} />
        <div class="timeline-ticks" aria-hidden="true">
          {stops.slice(0, max + 1).map((s, i) => <i key={i} class={props.details && s.detail ? "event" : undefined} style={{ left: pos(i) }} />)}
          {now !== undefined && now <= max && <i class="now" style={{ left: pos(now) }} />}
        </div>
      </div>
      <button class="icon-btn" disabled={idx >= max} aria-label={t("Later")} onClick={() => props.onPick(idx + 1)}><Icon name="chev_right" /></button>
      <div class="timeline-text">
        <b>{label}</b>
        {detail && <span>{detail}</span>}
      </div>
      {now !== undefined && <button class="chip" disabled={idx === now} onClick={() => props.onPick(now)}>{t("Now")}</button>}
    </div>
  );
}

const saveHidden = (v: string[], pack: GameData["pack"]) => {
  try {
    localStorage.setItem(hiddenKey(pack), JSON.stringify(v));
    if (pack?.marker_kinds) localStorage.setItem(knownKey(pack), JSON.stringify(pack.marker_kinds.map((k) => k.id)));
  } catch {
    // storage can be blocked; the choice then lasts for the session only
  }
};

// Marker kinds that are opened, not found.
const OPENS = new Set(["chest", "door"]);

// Marker kinds whose text stays as is with spoilers off: where things lead, not what they hold.
const PLAIN_KINDS = new Set(["passage", "save"]);

// Names, dialogue, loot and encounters give the story away; the kind says what the marker is.
function redact(p: Pt): Pt {
  const rule = p.kind ? kindInfo(p.kind).spoiler : undefined;
  // What the player has already opened or done is no spoiler.
  if (rule === "plain" || (rule && p.opened)) return p;
  if (rule === "name") return { ...p, detail: undefined, links: undefined, icon: undefined };
  if (!p.kind) return p.focusId ? { ...p, title: t("Milestone"), detail: undefined } : p;
  if (PLAIN_KINDS.has(p.kind)) return p;
  // NPC names always show; their detail is what they give.
  if (p.kind === "npc") return { ...p, detail: undefined };
  return { ...p, title: kindInfo(p.kind).one, detail: undefined, icon: undefined, unit: undefined, links: undefined };
}

// One fetch per file for the life of the page; failures are not cached so a retry works.
const srcCache = new Map<string, Promise<Marker[]>>();
export const loadMarkers = (gameId: string, map: GameMap, variant: string | null): Promise<Marker[]> => fetchMarkers(gameId, map, variant).catch(() => []);
/** The same, but fails when the file cannot be had. */
function fetchMarkers(gameId: string, map: GameMap, variant: string | null): Promise<Marker[]> {
  if (!map.markers_src) return Promise.resolve([]);
  const url = packUrl(gameId, map.markers_src);
  let p = srcCache.get(url);
  if (!p) {
    p = track(fetch(url))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => (Array.isArray(j) ? (j as Marker[]) : Array.isArray(j?.markers) ? (j.markers as Marker[]) : []))
      .catch((e) => {
        srcCache.delete(url);
        throw e;
      });
    srcCache.set(url, p);
  }
  return p.then((l) => l.filter((m) => matchesVariant(m.variants, variant)));
}

// Every flag set; undefined while one is outside the reported range.
function allSet(flags: number[], flag: (n: number) => boolean | undefined): boolean | undefined {
  const got = flags.map(flag);
  return got.includes(undefined) ? undefined : got.every(Boolean);
}

type Blobs = Parameters<typeof readMilestone>[0];

/** Where the timeline slider stands: its value, the read it replaces, and whether it is away from the save's own. */
interface StoryAt { value: number; read: Read; away: boolean }

const sameRead = (a: Read, b: Read) => a === b || JSON.stringify(a) === JSON.stringify(b);

// Whether a marker is on the map at that point of the game (the slider's, else the save's);
// timeline-only ones need one of them.
function onTimeline(m: Marker, at?: StoryAt): boolean {
  if (!at) return !m.timeline_only;
  return !m.during?.length || m.during.some(([a, b]) => at.value >= a && at.value <= b);
}

// Whether the save has it here now; without a save, or at another point of the timeline, nobody knows.
const isShown = (m: { shown?: Read[] }, blobs: Blobs, at?: StoryAt): boolean =>
  !m.shown || (!at?.away && m.shown.every((r) => (readValue(blobs, r) ?? 0) >= 1));

// Any of flag, flags and read may say a marker is done; undefined when none is known.
// The save's flags hold at any point of the timeline (what was opened stays opened); away from the
// save's own point its other reads say nothing, only the timeline's value does.
function markerDone(m: Marker, flag: (n: number) => boolean | undefined, blobs: Blobs, at?: StoryAt): boolean | undefined {
  if (at && m.read && sameRead(m.read, at.read)) return at.value >= (m.total ?? 1);
  const got = [
    typeof m.flag === "number" ? flag(m.flag) : undefined,
    Array.isArray(m.flags) && m.flags.length ? allSet(m.flags, flag) : undefined,
    m.read && !at?.away ? readMilestone(blobs, { id: "", read: m.read, total: m.total })?.done : undefined,
  ].filter((v) => v !== undefined);
  return got.length ? got.includes(true) : undefined;
}

// Inline and lazily loaded markers merged; the index keeps keys identical for every caller.
function packPoints(map: GameMap, fetched: Marker[], flag: (n: number) => boolean | undefined = () => undefined, blobs: Blobs = {}, at?: StoryAt): Pt[] {
  return [...(map.markers ?? []), ...fetched]
    .map((m, i) => [m, i] as const)
    .filter(([m]) => (!m.map_id || m.map_id === map.id) && onTimeline(m, at) && isShown(m, blobs, at))
    .map(([m, i]) => ({
      key: `pack:${m.id ?? i}`, x: m.x, y: m.y, title: unitTitle(m.title, m.unit) ?? m.id ?? t("Marker"), kind: m.kind, detail: pt(m.detail), dest: m.dest,
      ...(m.when ? { when: pt(m.when) } : {}),
      ...(typeof m.flag === "number" ? { flag: m.flag } : {}),
      opened: markerDone(m, flag, blobs, at),
      ...(typeof m.height === "number" ? { height: m.height } : {}),
      ...(typeof m.part === "number" ? { part: m.part } : {}),
      ...(m.beyond ? { beyond: m.beyond } : {}),
      ...(m.focus ? { focusId: m.focus, linked: true } : {}),
      ...(m.icon ? { icon: m.icon } : {}),
      ...(m.glyph ? { glyph: m.glyph } : {}),
      ...(m.unit ? { unit: m.unit } : {}),
      ...(m.links?.length ? { links: m.links } : {}),
      ...(typeof m.object_id === "number" ? { objectId: m.object_id } : {}),
    }));
}

/** With spoilers off, only what may be shown, and no more of it than that. */
const unspoilt = (points: Pt[], spoilers: boolean): Pt[] =>
  spoilers ? points : points.filter((p) => !p.kind || kindInfo(p.kind).spoiler !== "hide" || p.opened).map(redact);

function MapCanvas(props: {
  data: GameData;
  map: GameMap;
  src: string;
  gameId: string;
  points: Pt[];
  areas: MapArea[];
  /** All the map's markers, shown or not: those with a height tell how high the rest is. */
  marks: Marker[];
  pin: Pin | null;
  actors: ActorPin[];
  focusId: string | null;
  focusKey: string | null;
  /** Counts the requests for `focusKey`, so the same one can be asked for again. */
  focusTurn: number;
  /** Pack pixels to frame (a link from the equipment list); the marker there opens its card. */
  focusAt: { x: number; y: number } | null;
  locate: boolean;
  follow: boolean;
  onFollow: (on: boolean) => void;
  /** Player is on a mapped map other than this one; the button then jumps there. */
  onFindElsewhere: (() => void) | null;
  destTitle: (id: string) => string | null;
  onGo: (id: string) => void;
  /** The view to open with (a zoom in from the overview); wins over the fit framing. */
  startView?: View | null;
  /** A zoom out at fit, given the current view: opens the map around this one, else the overview. */
  onOverview?: (view: View) => void;
  /** The alternates of this place in switch order; the switch shows from two. */
  alts?: GameMap[];
  /** Opens an alternate, given the view (box size included) to carry over. */
  onAlt?: (m: GameMap, view: View, box: Size) => void;
  /** Shows the map as its 3D model; chosen once, when it opens. */
  model?: MapModel;
  /** Switches the 3D model on or off, given the view to carry over; missing where the map has none. */
  onModel?: (on: boolean, view: View) => void;
  /** The model cannot be drawn here. */
  onFail: () => void;
  loadScene?: () => Promise<Loaded | null>;
  /** The timeline's value, for what the model shows only for a part of the story. */
  stage?: number;
}) {
  const { map, points, pin } = props;
  const content: Size = { w: map.width, h: map.height };
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const [sel, setSel] = useState<Pt | null>(null);
  const viewRef = useRef(view);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  // The layer transform and the pin are driven per animation frame, outside Preact's
  // render, so follow mode moves the view in the same frame as the pin.
  const layerEl = useRef<HTMLDivElement>(null);
  const pinEl = useRef<HTMLDivElement>(null);
  const arrowEl = useRef<SVGSVGElement>(null);
  const anim = useRef<PinAnimator | null>(null);
  const actAnim = useRef<ActorAnimator | null>(null);
  const actEls = useRef(new Map<string, HTMLElement>());
  const raf = useRef(0);
  const followRef = useRef(props.follow);
  followRef.current = props.follow;
  // In 3D the view is the same, about the box's middle: what is there, and how large. `look` is what it has besides.
  const g = props.model?.box;
  const placed = useMemo((): SceneModel | undefined => props.model && map.transform && { ...props.model, at: [map.transform.sx, map.transform.ox, map.transform.oz], sea: [] }, []);
  const scene = useScene(props.gameId, g ? "plane" : null, placed, props.onFail, props.loadScene);
  const first = props.model?.tilt ?? TILT;
  const look = useRef({ turn: 0, tilt: first });
  const [turned, setTurned] = useState<number | null>(null);
  const stands = useRef(new Map<string, Stand>());
  const put = (key: string, x: number, y: number, height?: number, part?: number) => (el: HTMLElement | null) => {
    if (el) stands.current.set(key, { el, x, y, height, part, near: height === undefined ? floorBy(x, y) : undefined });
    else stands.current.delete(key);
  };
  // Where a marker stands: in 3D the picture's edge does not hold it back.
  const placeOf = (p: { x: number; y: number; beyond?: [number, number] }) => (g && p.beyond ? { x: p.beyond[0], y: p.beyond[1] } : p);
  // The height of the nearest marker that has one.
  const floorBy = (x: number, y: number): number | undefined => {
    let [best, near]: [number, number | undefined] = [Infinity, undefined];
    for (const m of props.marks) {
      const at = placeOf(m);
      const d = Math.hypot(at.x - x, at.y - y);
      if (typeof m.height === "number" && d < best) [best, near] = [d, m.height];
    }
    return near;
  };
  const walk = (key: string, el: HTMLElement, p: { x: number; y: number; a: number | null }) =>
    stands.current.set(key, { el, x: p.x, y: p.y, angle: p.a, moving: true, near: stands.current.get(key)?.near ?? floorBy(p.x, p.y) });
  const seenAt = (v: View, s: Size) => ({ ...look.current, x: (s.w / 2 - v.x) / v.scale, y: (s.h / 2 - v.y) / v.scale, scale: v.scale });
  const fitOf = (s: Size) => (g ? sceneFit("plane", g, s) : fitScale(content, s));
  const keep = (v: View, s: Size): View => {
    if (!g) return clampView(v, content, s);
    const at = seenAt(v, s);
    const within = (p: number, a: number, n: number) => Math.min(a + n, Math.max(a, p));
    return centerOn(within(at.x, g[0], g[2]), within(at.y, g[1], g[3]), Math.min(MAX_SCALE, Math.max(fitOf(s), v.scale)), s);
  };
  const whole = (s: Size): View => (g ? centerOn(g[0] + g[2] / 2, g[1] + g[3] / 2, fitOf(s), s) : fitView(content, s));
  const drawing = useRef(0);
  const draw = useRef(() => {});
  draw.current = () => {
    drawing.current = 0;
    const s = sizeRef.current;
    if (!g || !s.w || !scene.gl.current) return;
    const c = camera(seenAt(viewRef.current, s), "plane", g, s);
    const paint = () => scene.gl.current?.draw(c, "plane", s, g);
    const stand = (which: Map<string, Stand>) => putStands(which, c, "plane", g, s, scene.height, scene.ride);
    paint();
    scene.animate(() => {
      paint();
      const riding = [...stands.current].filter(([, p]) => p.part !== undefined);
      if (riding.length) stand(new Map(riding));
    });
    stand(stands.current);
    const { turn, tilt } = look.current;
    setTurned(turn || tilt !== first ? turn : null);
  };
  const redraw = () => {
    if (g) drawing.current ||= requestAnimationFrame(() => draw.current());
  };
  useEffect(() => () => cancelAnimationFrame(drawing.current), []);
  useEffect(() => {
    scene.gl.current?.stage?.(props.stage);
    redraw();
  }, [props.stage, scene.ready]);
  const apply = (v: View) => {
    viewRef.current = v;
    if (g) return redraw();
    const el = layerEl.current;
    if (!el) return;
    el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
    el.style.setProperty("--inv", String(1 / v.scale));
  };
  const commit = (v: View) => {
    apply(v);
    setView(v);
  };
  const set = (v: View) => commit(keep(v, sizeRef.current));
  // A gesture starts from the view as it is; in 3D from one at 0, 0, as the ground may be turned and tilted.
  const before = (): View => (g ? { x: 0, y: 0, scale: viewRef.current.scale } : viewRef.current);
  const move = (to: View) => {
    if (!g) return set(to);
    const s = sizeRef.current;
    const at = moveScene(seenAt(viewRef.current, s), "plane", g, s, to);
    set(centerOn(at.x, at.y, at.scale, s));
  };
  const twist = (turn: number, up: number) => {
    const was = look.current;
    const next = was.turn - turn;
    look.current = { turn: next - 2 * Math.PI * Math.round(next / (2 * Math.PI)), tilt: Math.min(MAX_TILT, Math.max(props.model?.tilt === undefined ? 0 : -MAX_TILT, was.tilt + up * TILT_RATE)) };
    redraw();
  };
  // Draws the pin at its smoothed pose and, when following, centres the view on it. True when at rest.
  const paint = (now: number): boolean => {
    const a = anim.current;
    const el = pinEl.current;
    const aa = actAnim.current;
    if (aa) {
      for (const [id, p] of aa.at(now)) {
        const e = actEls.current.get(id);
        if (!e) continue;
        if (g) {
          walk(`act:${id}`, e, p);
          continue;
        }
        e.style.left = `${p.x}px`;
        e.style.top = `${p.y}px`;
        if (p.a !== null) e.style.setProperty("--rot", `${p.a}deg`);
      }
    }
    const actorsRest = !aa || aa.settled(now);
    redraw();
    if (!a || !el) return actorsRest;
    const p = a.at(now);
    if (g) walk("pin", el, p);
    else {
      el.style.left = `${p.x}px`;
      el.style.top = `${p.y}px`;
    }
    if (!g && p.a !== null && arrowEl.current) arrowEl.current.style.transform = `rotate(${p.a}deg)`;
    const sz = sizeRef.current;
    if (followRef.current && sz.w) apply(keep(centerOn(p.x, p.y, viewRef.current.scale, sz), sz));
    return a.settled(now) && actorsRest;
  };
  const loop = () => {
    raf.current = 0;
    if (!paint(performance.now())) raf.current = requestAnimationFrame(loop);
  };
  const kick = () => {
    if (!raf.current) raf.current = requestAnimationFrame(loop);
  };
  useLayoutEffect(() => {
    apply(viewRef.current);
    return () => cancelAnimationFrame(raf.current);
  }, []);
  useLayoutEffect(() => {
    if (!pin) {
      anim.current = null;
      stands.current.delete("pin");
      return;
    }
    anim.current ??= new PinAnimator(0.25 * Math.max(map.width, map.height));
    const now = performance.now();
    anim.current.push(pin.x, pin.y, pin.angle, now);
    paint(now);
    kick();
  }, [pin?.x, pin?.y, pin?.angle]);

  // Actors get their own animator keyed by id; the elements exist once this layout effect runs.
  useLayoutEffect(() => {
    if (!props.actors.length && !actAnim.current) return;
    actAnim.current ??= new ActorAnimator(0.25 * Math.max(map.width, map.height));
    const now = performance.now();
    actAnim.current.push(props.actors.map((a) => ({ id: a.id, x: a.x, y: a.y, a: a.angle })), now);
    paint(now);
    kick();
  }, [props.actors]);

  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Initial framing: fit, or centre on the focused marker or the player. A marker that
  // arrives later (lazy file) triggers one more framing.
  const framed = useRef("");
  const startAtMount = useRef(props.startView);
  useLayoutEffect(() => {
    if (!size.w) return;
    const wanted = props.focusKey ? points.find((p) => p.key === props.focusKey) : undefined;
    const at = props.focusAt;
    const atPt = at ? points.find((p) => Math.abs(p.x - at.x) <= 2 && Math.abs(p.y - at.y) <= 2) : undefined;
    const focusPt = props.focusId ? points.find((p) => p.focusId === props.focusId) : undefined;
    const id = `${map.id}|${props.focusId}|${focusPt?.key ?? ""}|${props.locate}|${wanted ? `${props.focusKey}:${props.focusTurn}` : ""}|${at ? `${at.x},${at.y},${atPt?.key ?? ""}` : ""}`;
    if (framed.current === id) {
      set(viewRef.current);
      return;
    }
    const first = !framed.current;
    framed.current = id;
    const fit = fitOf(size);
    const layer = layerEl.current;
    if (layer) layer.style.visibility = "visible";
    if (first && startAtMount.current) return commit(keep(startAtMount.current, size));
    // Through a passage: the whole map, with the way back picked.
    if (wanted) {
      commit(keep(whole(size), size));
      return setSel(wanted);
    }
    const target =
      focusPt ?? (at ? (atPt ?? at) : !props.focusId && props.locate && pin ? pin : null);
    if (target) {
      const to = placeOf(target);
      commit(keep(centerOn(to.x, to.y, Math.max(fit * 3, 0.5), size), size));
      if ("title" in target) setSel(target as Pt);
    } else commit(keep(whole(size), size));
  }, [size.w, size.h, map.id, props.focusId, props.locate, props.focusKey, props.focusTurn, props.focusAt?.x, props.focusAt?.y, points]);

  // Follow mode: the frame loop keeps the player centred. Entering, resizing and
  // leaving resync the loop and the committed view state.
  useEffect(() => {
    if (props.follow) {
      paint(performance.now());
      kick();
    } else setView(viewRef.current);
  }, [props.follow, size.w, size.h]);

  // What is coloured in lies on the model's ground.
  const sheet = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!g || !scene.ready || !scene.gl.current) return;
    sheet.current ??= document.createElement("canvas");
    paintAreas(sheetFor(sheet.current, g, Math.min(DETAIL, scene.gl.current.limit / Math.max(g[2], g[3]))), props.areas);
    scene.gl.current.picture(sheet.current);
    scene.canvas.current!.style.visibility = "visible";
    redraw();
  }, [scene.ready, props.areas]);
  // New markers, or some gone.
  useLayoutEffect(redraw);

  // Gestures live in the shared hook; zooming out past the fit scale hands over to the overview.
  const pz = usePanZoom({
    box,
    view: before,
    set: move,
    fit: () => fitOf(sizeRef.current),
    max: () => MAX_SCALE,
    onTwist: g && twist,
    onUser: () => props.onFollow(false),
    onZoomOutPast: props.onOverview ? () => props.onOverview!(viewRef.current) : undefined,
  });
  const { dragging, gesture, local } = pz;

  // Zooming about the centre keeps a followed player centred, so follow stays on.
  const zoomBy = (f: number) => pz.zoomBy(f, size.w / 2, size.h / 2);
  const atMax = view.scale >= MAX_SCALE - 0.01;
  const cur = sel ? (points.find((p) => p.key === sel.key) ?? sel) : null;
  const selDest = sel?.dest ? props.destTitle(sel.dest) : null;

  return (
    <div
      class={`map-wrap${g ? " scene plane" : ""}${dragging ? " dragging" : ""}`}
      ref={box}
      {...pz.handlers}
      onContextMenu={(e) => g && e.preventDefault()}
      onDblClick={(e) => {
        if (onControl(e)) return;
        const p = local(e);
        props.onFollow(false);
        move(zoomAt(before(), 2, p.x, p.y));
      }}
      onClick={(e) => {
        if (gesture.current.moved) return;
        if (!(e.target as HTMLElement).closest(".marker")) setSel(null);
      }}
    >
      {g && <canvas ref={scene.canvas} role="img" aria-label={map.title ?? map.id} style={{ visibility: "hidden" }} />}
      <div
        class={g ? "scene-layer" : "map-layer"}
        ref={layerEl}
        style={g ? undefined : {
          width: `${map.width}px`,
          height: `${map.height}px`,
          visibility: "hidden",
        }}
      >
        {!g && <img class={map.pixelated ? "pixelated" : undefined} src={props.src} width={map.width} height={map.height} alt={map.title ?? map.id} draggable={false} />}
        {!g && <MapAreas areas={props.areas} width={map.width} height={map.height} />}
        {points.map((p) => (
          <button
            key={p.key}
            class={`marker${p.kind ? ` k k-${kindClass(p.kind)}` : ""}${p.done ? " done" : ""}${p.opened ? " opened" : ""}${sel?.key === p.key ? " sel" : ""}`}
            ref={g && put(p.key, placeOf(p).x, placeOf(p).y, p.height, p.part)}
            style={{ ...(g ? {} : { left: `${p.x}px`, top: `${p.y}px` }), ...(p.kind ? kindStyle(p.kind) : {}) }}
            aria-label={withUnit(p.title, p.unit)}
            title={withUnit(p.title, p.unit)}
            onClick={(e) => {
              e.stopPropagation();
              if (!gesture.current.moved) setSel(p);
            }}
          >
            {p.glyph ? <b class="letter">{p.glyph}</b> : p.kind && <KindGlyph kind={p.kind} gameId={props.gameId} />}
            {p.opened && <i class="tick"><Icon name="check" /></i>}
          </button>
        ))}
        {props.actors.map((a) => (
          <button
            key={a.id}
            class={`actor k-${kindClass(a.kind)}`}
            onClick={(e) => {
              e.stopPropagation();
              if (!gesture.current.moved) setSel({ key: `act:${a.id}`, x: a.x, y: a.y, title: a.label ?? kindInfo(a.kind).one, kind: a.kind });
            }}
            ref={(el) => {
              if (el) actEls.current.set(a.id, el);
              else {
                actEls.current.delete(a.id);
                stands.current.delete(`act:${a.id}`);
              }
            }}
            aria-label={a.label ?? kindInfo(a.kind).one}
          >
            {a.angle === null ? (
              <i class="actor-dot" />
            ) : (
              <svg class="actor-arrow" viewBox="0 0 24 24">
                <path d="M12 2.5 L20.5 21.5 H3.5 Z" />
              </svg>
            )}
          </button>
        ))}
        {pin && (
          <div class="pin" ref={pinEl} role="img" aria-label={t("You are here")}>
            <i class="pin-aura" />
            {pin.angle === null ? (
              <i class="pin-dot" />
            ) : (
              <svg class="pin-arrow" ref={arrowEl} viewBox="0 0 24 24">
                <path d="M12 2.5 L20.5 21.5 H3.5 Z" />
              </svg>
            )}
          </div>
        )}
      </div>
      {props.alts && props.alts.length > 1 && (
        <AltSwitch gameId={props.gameId} members={props.alts} currentId={map.id} onPick={(m) => props.onAlt?.(m, viewRef.current, sizeRef.current)} />
      )}
      <div class="map-ctl" onPointerDown={(e) => e.stopPropagation()}>
        <button class="icon-btn" aria-label={t("Zoom in")} disabled={atMax} onClick={() => zoomBy(1.6)}><Icon name="plus" /></button>
        <button class="icon-btn" aria-label={t("Zoom out")} onClick={() => zoomBy(1 / 1.6)}><Icon name="minus" /></button>
        <ViewButtons modelOn={!!g} onModel={props.onModel && ((on) => props.onModel!(on, viewRef.current))} />
        {(pin || props.onFindElsewhere) && (
          <button
            class={`icon-btn${props.follow ? " on" : ""}`}
            aria-label={t("Find me")}
            aria-pressed={props.follow}
            onClick={() => {
              if (!pin) {
                props.onFindElsewhere?.();
                return;
              }
              props.onFollow(true);
              set(centerOn(pin.x, pin.y, viewRef.current.scale, size));
            }}
          >
            <Icon name="locate" />
          </button>
        )}
        {turned !== null && <Compass turn={turned} onReset={() => {
          look.current = { turn: 0, tilt: first };
          redraw();
        }} />}
      </div>
      {sel && cur && (
        <div class="map-card" onPointerDown={(e) => e.stopPropagation()}>
          <b>
            {cur.icon && <img class="item-icon" src={packUrl(props.gameId, cur.icon)} alt="" width={24} height={24} />}
            {cur.title}
            {cur.unit && <UnitSign gameId={props.gameId} unit={cur.unit} />}
          </b>
          {sel.kind && <div class="muted small">{kindInfo(sel.kind).one}</div>}
          {cur.when && <div class="small">{cur.when}</div>}
          {cur.detail && <div class="detail">{cur.detail}</div>}
          {!!cur.links?.length && (
            <div class="map-links">
              {cur.links.map((l, i) => {
                const body = (
                  <>
                    {l.icon && <img class="item-icon" src={packUrl(props.gameId, l.icon)} alt="" width={24} height={24} loading="lazy" />}
                    {unitTitle(l.title, l.unit)}
                    {l.amount !== undefined && ` ${formatNumber(l.amount)}`}
                    {l.unit && <UnitSign gameId={props.gameId} unit={l.unit} />}
                    {l.note && <small class="muted note">{l.note}</small>}
                  </>
                );
                return l.page
                  ? <a key={`${l.page}:${l.id}`} class={`chip${l.current ? " current" : ""}`} aria-current={l.current || undefined} href={linkHref(props.data, props.gameId, l)}>{body}</a>
                  : <span key={`plain:${i}`} class={`chip plain${l.current ? " current" : ""}`} aria-current={l.current || undefined}>{body}</span>;
              })}
            </div>
          )}
          {cur.opened !== undefined && (
            <div class="muted small" data-progress>
              {cur.linked
                ? cur.opened ? t("Done") : t("Not done yet")
                : cur.opened ? (OPENS.has(cur.kind ?? "") ? t("Opened") : t("Found")) : OPENS.has(cur.kind ?? "") ? t("Not opened yet") : t("Not found yet")}
            </div>
          )}
          {selDest && <button class="btn small" onClick={() => props.onGo(sel.dest!)}>{t("Go to {name}", { name: selDest })}</button>}
          {sel.done !== undefined && <div class="muted small" data-progress>{sel.done ? t("Done") : t("Not done yet")}</div>}
        </div>
      )}
    </div>
  );
}

// Chips are fine for a handful of maps; past this a searchable list scales better.
const PICKER_MIN = 7;

function MapPicker(props: { maps: GameMap[]; current: GameMap; hereId: string | null; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const close = () => {
    setOpen(false);
    setQ("");
  };
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = new Map<string, GameMap[]>();
    for (const m of props.maps) {
      if (needle && !`${m.title ?? ""} ${m.id} ${m.group ?? ""}`.toLowerCase().includes(needle)) continue;
      const g = m.group ?? "";
      if (!out.has(g)) out.set(g, []);
      out.get(g)!.push(m);
    }
    return [...out.entries()];
  }, [props.maps, q]);
  const grouped = props.maps.some((m) => m.group);

  return (
    <div class="picker">
      <button class="chip picker-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="map" />
        <span>{props.current.title ?? props.current.id}</span>
        <Icon name="chev_right" />
      </button>
      {open && (
        <div class="sheet-back" onClick={close}>
          <div class="sheet" role="dialog" aria-label={t("Choose a map")} onClick={(e) => e.stopPropagation()}>
            <div class="sheet-head">
              <input class="text plain" type="search" placeholder={t("Search maps")} value={q} autoFocus onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
              <button class="icon-btn" aria-label={t("Close")} onClick={close}><Icon name="close" /></button>
            </div>
            <div class="sheet-list">
              {groups.length === 0 && <div class="empty">{t("No map matches.")}</div>}
              {groups.map(([g, list]) => (
                <div key={g}>
                  {grouped && <div class="sheet-group">{g || t("Other")}</div>}
                  {list.map((m) => (
                    <button
                      key={m.id}
                      class="sheet-item"
                      aria-current={m.id === props.current.id}
                      onClick={() => {
                        props.onPick(m.id);
                        close();
                      }}
                    >
                      <span>{m.title ?? m.id}</span>
                      {m.id === props.hereId && <span class="muted small">{t("You are here")}</span>}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Maps that an extension makes itself (the floors of a generated dungeon), shown as the pack's are: `data` is then the
 * game's with these as its pack's maps, and with the location on them. */
export interface OwnMaps {
  /** The query parameter that says which map is open: `map` may mean something else on the extension's page. */
  param: string;
  /** Address of a map's picture; its `image` is not looked at. */
  src: (map: GameMap) => string;
  /** Makes a map's 3D model; undefined where `model` names its files. */
  scene?: (map: GameMap) => (() => Promise<Loaded | null>) | undefined;
  /** Told which map is open. */
  onMap?: (id: string) => void;
  /** The player is on none of these: Find me goes there. */
  onFindElsewhere?: (() => void) | null;
  /** Where a marker's `dest` that is none of these maps leads: its name, and how to go there. */
  leads?: (dest: string) => { title: string; go: () => void } | null;
}

export function MapsTab({ data, gameId, params, spoilers, online, own }: { data: GameData; gameId: string; params: URLSearchParams; spoilers: boolean; online: boolean; own?: OwnMaps }) {
  const param = own?.param ?? "map";
  const ovSrcs = overviewSources(data.pack?.overview);
  // The map the overview stands for: never shown itself.
  const world = ovSrcs.length ? data.pack?.maps?.find((m) => m.world) : undefined;
  const maps = useMemo(() => (data.pack?.maps ?? []).filter((m) => m !== world), [data.pack?.maps, world]);
  const variant = effectiveVariant(data);
  const lastLoc = data.state.location ?? null;
  // The cached location outlives the game: only a live one draws a pin.
  const loc = online ? lastLoc : null;
  const asked = params.get(param);
  const askedWorld = !!world && findMap(data.pack?.maps, asked) === world;
  const requested = askedWorld ? null : (findMap(maps, asked)?.id ?? asked);
  const [mapId, setMapId] = useState(() => requested ?? (lastLoc && maps.some((m) => m.id === lastLoc.map_id) ? lastLoc.map_id : maps[0]?.id));
  const [arrive, setArrive] = useState<string | null>(null);
  const [arriveTurn, setArriveTurn] = useState(0);
  // Set once Find me jumps maps, so a ?focus= marker does not out-rank the player framing.
  const [dropFocus, setDropFocus] = useState(false);
  const [shaded, setShaded] = useState<{ id: string; areas: MapArea[] } | null>(null);
  const [follow, setFollow] = useState(() => params.get("locate") === "1");
  useMarkerKinds(data.pack);
  const [hidden, setHidden] = useState<string[]>(() => loadHidden(data.pack));
  const [fetched, setFetched] = useState<{ id: string; list: Marker[] }>({ id: "", list: [] });
  // The world overview replaces the map while open; `from` is how the map looked when it left.
  const [ovOpen, setOvOpen] = useState<{ ov: Overview; all: Overview[]; from: OverviewEntry | null } | null>(null);
  const ovBusy = useRef(false);
  const [looks, setLooks] = useState(() => ({ globe: loadLook("globe", data.pack), "3d": loadLook("3d", data.pack) }));
  const spot = useRef<Spot | null>(null);
  useEffect(() => {
    if (requested) {
      setMapId(requested);
      setOvOpen(null);
    }
  }, [params]);

  const map = maps.find((m) => m.id === mapId) ?? maps[0];
  const curId = map?.id;

  // The address follows the map on screen. What else the link asked for goes once the viewer moves on.
  const opened = useRef<{ params: URLSearchParams; id?: string } | null>(null);
  useEffect(() => {
    if (!curId) return;
    if (opened.current?.params !== params) opened.current = { params, id: requested ?? curId };
    if (ovOpen) return showQuery(new URLSearchParams({ world: "1" }));
    const stays = opened.current.id === curId;
    const q = new URLSearchParams(stays || own ? params : undefined);
    // The rest of an extension's address is its own.
    for (const k of stays ? ["world"] : ["world", "focus", "at", "locate"]) q.delete(k);
    q.set(param, curId);
    showQuery(q);
  }, [params, curId, !!ovOpen]);

  useEffect(() => {
    if (curId) own?.onMap?.(curId);
  }, [curId]);

  // The player walked onto another map: come along if we were looking at their old
  // map or following them, but never pull someone away from a map they chose.
  const hereRef = useRef(loc?.map_id);
  // An extension's map was picked while following: it goes on once the player is there too.
  const paused = useRef(false);
  const followTo = (id: string) => {
    const was = !!own && (follow || paused.current);
    const there = id === loc?.map_id;
    paused.current = was && !there;
    setFollow(was && there);
  };
  const onFollow = (on: boolean) => {
    paused.current = false;
    setFollow(on);
  };
  useEffect(() => {
    const prev = hereRef.current;
    const now = loc?.map_id;
    // Between two of an extension's maps the player may be nowhere for a moment: they still come from the last one.
    if (own && !now) return;
    hereRef.current = now;
    if (paused.current && now === curId) {
      paused.current = false;
      setFollow(true);
    }
    const toWorld = !!now && now === world?.id;
    if (!prev || !now || prev === now || (!toWorld && !maps.some((m) => m.id === now))) return;
    // Watching them cross the world: land with them.
    if (ovOpen && prev === world?.id) return pick(now);
    // Alternates of one place count as the same map.
    const here = maps.find((m) => m.id === curId);
    if (curId === prev || sameAltGroup(here, maps.find((m) => m.id === prev)) || follow) {
      if (toWorld) return openOverview?.(null);
      setArrive(null);
      setMapId(now);
    }
  }, [loc?.map_id]);
  useEffect(() => {
    if (!map) return;
    let live = true;
    loadMarkers(gameId, map, variant).then((list) => live && setFetched({ id: map.id, list }));
    return () => {
      live = false;
    };
  }, [gameId, curId]);

  // The last member viewed is what a collapsed picker row and the overview fall back to.
  useEffect(() => rememberAlt(map), [curId]);

  const flag = useMemo(() => flagReader(data.state.flags), [data.state.flags]);

  const tl = data.pack?.timeline?.stops?.length ? data.pack.timeline : undefined;
  const readBlobs = (r: Read) => [r.blob, ...(r.plus ?? []).map((p) => p.blob)];
  const blobNames = useMemo(
    () => [...new Set([...(map?.markers ?? []), ...(fetched.id === map?.id ? fetched.list : [])].flatMap((m) => [...(m.read ? [m.read] : []), ...(m.shown ?? [])])
      .concat((ovOpen?.ov.markers ?? []).flatMap((m) => m.shown ?? []), tl ? [tl.read] : [])
      .flatMap(readBlobs))],
    [map, fetched, tl, ovOpen],
  );
  const blobs = useBlobs(data, gameId, blobNames);

  // The timeline: where the save is, how far the slider may go (no further than the save without spoilers).
  const [storyOn, setStoryOn] = useState(() => loadTimelineOn(data.pack));
  // The value picked, kept from map to map; each map steps only through the points where it changes.
  const [storyPick, setStoryPick] = useState<number | null>(null);
  const mapMarkers = useMemo(
    () => [...(map?.markers ?? []), ...(fetched.id === map?.id ? fetched.list : [])].filter((m) => !m.map_id || m.map_id === map?.id),
    [map, fetched],
  );
  const stops = useMemo(() => (tl ? mapStops(tl, mapMarkers, looks["3d"] ? map?.model : undefined) : []), [tl, mapMarkers, map, looks["3d"]]);
  const nowValue = tl ? readValue(blobs, tl.read) : undefined;
  const nowIdx = stops.length && nowValue !== undefined ? (stopAt(stops, nowValue) ?? 0) : undefined;
  const storyMax = !spoilers && nowIdx !== undefined ? nowIdx : stops.length - 1;
  const storyIdx = Math.min(Math.max(storyPick !== null ? (stopAt(stops, storyPick) ?? 0) : (nowIdx ?? 0), 0), Math.max(storyMax, 0));
  // With the slider in, a save still puts the map at its own point of the game.
  const storyValue = tl && stops.length && storyOn ? (storyIdx === nowIdx && nowValue !== undefined ? nowValue : stops[storyIdx].value) : nowValue;
  // A map with no stops never moves: the save's own state is all there is to show.
  const storyAway = storyOn && stops.length > 0 && storyIdx !== nowIdx;
  const storyAt = useMemo<StoryAt | undefined>(
    () => (tl && storyValue !== undefined ? { value: storyValue, read: tl.read, away: storyAway } : undefined),
    [tl, storyValue, storyAway],
  );
  const toggleStory = () => {
    setStoryOn(!storyOn);
    saveTimelineOn(!storyOn, data.pack);
  };

  // The game reports the enemies and NPCs on the player's map: the pack's static markers then step aside,
  // unless the timeline looks at another point of the game.
  const liveHere = !!map && !!loc && loc.map_id === map.id && Array.isArray(loc.actors) && !storyAt?.away;

  const all = useMemo<Pt[]>(() => {
    if (!map) return [];
    const out = packPoints(map, fetched.id === map.id ? fetched.list : [], flag, blobs, storyAt).filter((p) => p.linked || !(liveHere && (p.kind === "enemy" || p.kind === "npc")));
    for (const m of milestoneViews(data.catalogue, data.state)) {
      milestoneMarkers(m).forEach((k, n) => {
        if ((k.map_id ?? map.id) === map.id)
          out.push({ key: `ms:${m.id}:${n}`, x: k.x, y: k.y, title: milestoneTitle(m), detail: pt(k.detail), done: m.done, focusId: m.id });
      });
    }
    return unspoilt(out, spoilers);
  }, [map, data.catalogue, data.state.milestones, fetched, flag, blobs, liveHere, spoilers, storyAt]);

  // The list of a kind's markers goes by the save's own point of the game, wherever the slider is.
  const loadAll = useCallback((m: GameMap) => fetchMarkers(gameId, m, variant), [gameId, variant]);
  const pointsOf = useCallback(
    (m: GameMap, list: Marker[], read: Blobs) =>
      unspoilt(packPoints(m, list, flag, read, tl && nowValue !== undefined ? { value: nowValue, read: tl.read, away: false } : undefined), spoilers),
    [flag, tl, nowValue, spoilers],
  );

  const tf = map?.transform;
  const actors = useMemo<ActorPin[]>(() => {
    if (!liveHere || !loc?.actors || !map) return [];
    // Live actor ids are script object ids; the static markers carry their names.
    const names = new Map<string, string>();
    for (const p of packPoints(map, fetched.id === map.id ? fetched.list : []))
      if (p.objectId !== undefined && (p.kind === "npc" || p.kind === "enemy")) names.set(`${p.kind}:${p.objectId}`, p.title);
    // An NPC that stands for a page entry keeps its marker instead of a live pin.
    const kept = new Set<string>();
    for (const p of packPoints(map, fetched.id === map.id ? fetched.list : []))
      if (p.linked && p.objectId !== undefined) kept.add(String(p.objectId));
    return loc.actors
      .filter((a) => Number.isFinite(a.x) && Number.isFinite(a.y))
      .filter((a) => (a.kind ?? "enemy") !== "npc" || !kept.has(a.id))
      .map((a) => ({
        id: a.id,
        x: tf ? tf.sx * a.x + tf.ox : a.x,
        y: tf ? tf.sz * a.y + tf.oz : a.y,
        angle: typeof a.heading === "number" && Number.isFinite(a.heading) ? pinAngle(a.heading, tf) : null,
        kind: a.kind ?? "enemy",
        label: (a.kind ?? "enemy") === "npc" || spoilers ? (pt(a.label) ?? names.get(`${a.kind ?? "enemy"}:${a.id}`)) : undefined,
      }));
  }, [liveHere, loc?.actors, tf, spoilers, map, fetched]);

  // Chip counts; "opened/total" over the markers that carry a flag once the game reports flags.
  const kinds = useMemo(() => {
    const n = new Map<string, { n: number; flagged: number; opened: number }>();
    const at = (k: string) => n.get(k) ?? (n.set(k, { n: 0, flagged: 0, opened: 0 }), n.get(k)!);
    for (const p of all) {
      if (!p.kind) continue;
      const e = at(p.kind);
      e.n++;
      if (p.opened !== undefined) e.flagged++;
      if (p.opened) e.opened++;
    }
    for (const a of actors) at(a.kind).n++;
    return [...n.entries()];
  }, [all, actors]);
  const ov = useMemo(() => {
    const o = ovOpen?.ov;
    return o?.markers?.some((k) => k.shown) ? { ...o, markers: o.markers.filter((k) => isShown(k, blobs)) } : o;
  }, [ovOpen, blobs]);
  // The overview counts its own markers; the hidden kinds are shared with the map.
  const ovKinds = useMemo(() => {
    const n = new Map<string, { n: number; flagged: number; opened: number }>();
    for (const k of ov?.markers ?? []) {
      const e = n.get(k.kind) ?? (n.set(k.kind, { n: 0, flagged: 0, opened: 0 }), n.get(k.kind)!);
      e.n++;
      if (typeof k.flag === "number") {
        e.flagged++;
        if (flag(k.flag)) e.opened++;
      }
    }
    return [...n.entries()];
  }, [ov, flag]);
  const chipKinds = ovOpen ? ovKinds : kinds;
  const points = useMemo(() => all.filter((p) => !p.kind || !hidden.includes(p.kind)), [all, hidden]);
  // Only markers without a kind are coloured by progress; the others have their kind's colour and a tick.
  const plain = !ovOpen && points.some((p) => !p.kind);
  const shownActors = useMemo(() => actors.filter((a) => !hidden.includes(a.kind)), [actors, hidden]);
  const toggle = (k: string) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    saveHidden(next, data.pack);
  };

  if (!map) return <div class="empty">{t("This game has no maps.")}</div>;

  // Location is in world units when the map has a transform, in map pixels otherwise.
  // The player on an alternate of this place is drawn here too, through world coordinates.
  const playerMap = loc ? (loc.map_id === map.id ? map : maps.find((m) => m.id === loc.map_id)) : undefined;
  const sibling = !!loc && !!playerMap && playerMap !== map && sameAltGroup(playerMap, map);
  const pin: Pin | null =
    loc && playerMap && (playerMap === map || sibling)
      ? {
          ...(sibling ? locOnSibling(playerMap, map, loc.x, loc.y) : { x: tf ? tf.sx * loc.x + tf.ox : loc.x, y: tf ? tf.sz * loc.y + tf.oz : loc.y }),
          angle: typeof loc.heading === "number" && Number.isFinite(loc.heading) ? pinAngle(loc.heading, sibling ? (tf && playerMap.transform ? tf : playerMap.transform) : tf) : null,
          label: pt(loc.label),
        }
      : null;
  const onWorld = !!loc && loc.map_id === world?.id;
  const unmapped = loc && !onWorld && !maps.some((m) => m.id === loc.map_id) ? loc : null;

  // Opens the player's map already following; MapCanvas remounts per map and shows it whole.
  const findElsewhere =
    onWorld ? () => openOverview?.(null) : loc && !pin && maps.some((m) => m.id === loc.map_id)
      ? () => {
          setArrive(null);
          setDropFocus(true);
          setFollow(true);
          setMapId(loc.map_id);
        }
      : !pin ? (own?.onFindElsewhere ?? null) : null;

  const go = async (id: string) => {
    if (id === world?.id) return openOverview?.(null);
    const dest = maps.find((m) => m.id === id);
    if (!dest) return own?.leads?.(id)?.go();
    // Load first so the way back can be framed on arrival.
    const list = await loadMarkers(gameId, dest, variant);
    const back = packPoints(dest, list).filter((p) => p.dest === map.id);
    setArrive((back.find((p) => p.kind === "passage") ?? back[0])?.key ?? null);
    followTo(id);
    setMapId(id);
  };
  const openOverview = ovSrcs.length
    ? (view: View | null) => {
        if (ovBusy.current) return;
        ovBusy.current = true;
        Promise.all(ovSrcs.map((s) => loadOverview(gameId, s)))
          .then((files) => {
            const got = pickOverview(files, maps, map.id);
            if (got) {
              spot.current = null;
              setFollow(false);
              setOvOpen({ ov: got.all[got.at], all: got.all, from: view && { view, map: { w: map.width, h: map.height } } });
            }
          })
          .finally(() => (ovBusy.current = false));
      }
    : undefined;
  // With no map asked for and no player to look for, the world is the place to start.
  const entered = useRef(false);
  useEffect(() => {
    const first = !entered.current;
    entered.current = true;
    const nowhere = !lastLoc || lastLoc.map_id === world?.id;
    if (!requested && (askedWorld || params.get("world") || (first && nowhere && !params.get("focus")))) openOverview?.(null);
  }, [params]);
  const [startView, setStartView] = useState<{ id: string; view: View } | null>(null);
  useEffect(() => {
    if (startView && startView.id !== curId) setStartView(null);
  }, [curId]);
  const switchAlt = (m: GameMap, view: View, box: Size) => {
    setStartView({ id: m.id, view: altView(view, box, map, m) });
    setArrive(null);
    setMapId(m.id);
  };
  const parent = findMap(maps, map.parent);
  const pick = (id: string, view?: View) => {
    setStartView(view ? { id, view } : null);
    setOvOpen(null);
    setArrive(null);
    followTo(id);
    setMapId(id);
  };

  // One picked from the list: its map with its card open, whatever hides it here.
  const showMarker = (m: GameMap, p: Pt) => {
    if (p.kind && hidden.includes(p.kind)) setHidden(hidden.filter((k) => k !== p.kind));
    setStoryPick(null);
    if (nowValue === undefined) setStoryOn(false);
    pick(m.id);
    setArrive(p.key);
    setArriveTurn(arriveTurn + 1);
  };

  const info = ovOpen ? world : map;
  const infoId = info?.id;
  const shade = useCallback((areas: MapArea[]) => infoId && setShaded({ id: infoId, areas }), [infoId]);

  const showLook = (look: WorldLook) => (on: boolean) => {
    setLooks({ ...looks, [look]: on });
    saveLook(look, on, data.pack);
    // The flat view starts afresh, not where a map was left.
    if (ovOpen) setOvOpen({ ...ovOpen, from: null });
  };
  const canDraw = typeof WebGL2RenderingContext !== "undefined";
  const has = (look: WorldLook) => canDraw && !!(look === "globe" ? ovOpen?.ov.globe : ovOpen?.ov.model);
  const [globeOn, modelOn] = [has("globe") && looks.globe, has("3d") && looks["3d"]];
  const flatFail = () => setLooks({ globe: false, "3d": false });
  const mapModel = canDraw && map.transform && map.transform.sx === map.transform.sz ? map.model : undefined;
  const WorldView = globeOn || modelOn ? World3d : WorldOverview;

  // One row per alt group: the open member, else the player's, else the last chosen, else the first.
  const rows = collapseAlts(maps, [map.id, loc?.map_id]);
  const hereRow = loc ? rows.find((r) => r.id === loc.map_id || sameAltGroup(r, playerMap))?.id ?? null : null;

  return (
    <div>
      <div class="map-top">
        {(own || rows.length >= PICKER_MIN) && <MapPicker maps={rows} current={map} hereId={hereRow} onPick={pick} />}
        {openOverview && !ovOpen && <button class="chip" onClick={() => openOverview(null)}><Icon name="globe" /> {t("World")}</button>}
        {stops.length > 0 && !ovOpen && <button class="chip" aria-pressed={storyOn} onClick={toggleStory}><Icon name="timeline" /> {t("Timeline")}</button>}
        {!own && <MarkerFinder data={data} gameId={gameId} maps={maps} load={loadAll} points={pointsOf} onPick={showMarker} />}
      </div>
      {stops.length > 0 && storyOn && !ovOpen && (
        <TimelineBar stops={stops} idx={storyIdx} max={storyMax} now={nowIdx} details={spoilers || nowIdx !== undefined} onPick={(i) => setStoryPick(stops[i].value)} />
      )}
      {!own && rows.length > 1 && rows.length < PICKER_MIN && (
        <div class="chips" role="tablist">
          {rows.map((m) => (
            <button class="chip" role="tab" key={m.id} aria-selected={m.id === map.id} onClick={() => pick(m.id)}>
              {m.title ?? m.id}
            </button>
          ))}
        </div>
      )}
      {chipKinds.length > 0 && (
        <div class="chips kinds">
          {chipKinds.map(([k, n]) => (
            <button class={`chip kind k-${kindClass(k)}`} style={kindStyle(k)} key={k} aria-pressed={!hidden.includes(k)} onClick={() => toggle(k)}>
              <KindGlyph kind={k} gameId={gameId} />
              {kindInfo(k).label} {n.flagged && n.flagged === n.n ? `${n.opened}/${n.flagged}` : n.n}
            </button>
          ))}
        </div>
      )}
      {ovOpen ? (
        <WorldView
          globeOn={globeOn}
          onGlobe={has("globe") ? showLook("globe") : undefined}
          modelOn={modelOn}
          onModel={has("3d") ? showLook("3d") : undefined}
          onFail={flatFail}
          spot={spot}
          gameId={gameId}
          flag={flag}
          hidden={hidden}
          ov={ov ?? ovOpen.ov}
          maps={maps}
          currentId={map.id}
          world={ovOpen.ov === ovOpen.all[0] ? world : undefined}
          areas={world && ovOpen.ov === ovOpen.all[0] && shaded?.id === world.id ? shaded.areas : []}
          loc={loc}
          key={`${ovOpen.all.indexOf(ovOpen.ov)}:${globeOn}:${modelOn}`}
          from={ovOpen.from}
          others={ovOpen.all.filter((o) => o !== ovOpen.ov)}
          onSwitch={(ov) => setOvOpen({ ...ovOpen, ov, from: null })}
          onOpen={pick}
          onBack={() => setOvOpen(null)}
        />
      ) : (
      <MapCanvas
        data={data}
        key={`${map.id}:${!!mapModel && looks["3d"]}`}
        map={map}
        model={looks["3d"] ? mapModel : undefined}
        onModel={mapModel && ((on, view) => {
          setStartView({ id: map.id, view });
          showLook("3d")(on);
        })}
        onFail={flatFail}
        src={own ? own.src(map) : packUrl(gameId, map.image)}
        loadScene={own?.scene?.(map)}
        stage={storyValue ?? tl?.stops[tl.stops.length - 1].value}
        gameId={gameId}
        points={points}
        marks={mapMarkers}
        areas={shaded?.id === map.id ? shaded.areas : []}
        pin={pin}
        actors={shownActors}
        focusId={dropFocus ? null : params.get("focus")}
        focusKey={arrive}
        focusTurn={arriveTurn}
        focusAt={dropFocus ? null : parseAt(params.get("at"))}
        // An extension's maps may be small, where going near would fill the view with a few tiles: they are followed whole.
        locate={!own && params.get("locate") === "1"}
        follow={follow}
        onFollow={onFollow}
        onFindElsewhere={findElsewhere}
        destTitle={(id) => {
          const m = id === world?.id ? world : maps.find((x) => x.id === id);
          return m ? (m.title ?? m.id) : (own?.leads?.(id)?.title ?? null);
        }}
        onGo={go}
        onOverview={parent && parent !== map ? () => void go(parent.id) : openOverview}
        startView={startView?.id === map.id ? startView.view : null}
        alts={altMembers(maps, map)}
        onAlt={switchAlt}
      />
      )}
      {(pin || unmapped?.label || plain) && (
        <div class="legend">
          {pin && <span><i class="you" />{t("You")}{pin.label ? `: ${pin.label}` : ""}</span>}
          {unmapped?.label && <span><i class="you" />{t("You")}: {pt(unmapped.label)}</span>}
          {plain && <span data-progress><i class="ok" />{t("Done")}</span>}
          {plain && <span data-progress><i />{t("To do")}</span>}
        </div>
      )}
      {extension.mapInfo && info && !own && <extension.mapInfo key={info.id} data={data} gameId={gameId} map={info} spoilers={spoilers} focus={(info === world ? askedWorld : info.id === requested) ? params.get("focus") : null} shade={shade} />}
    </div>
  );
}
