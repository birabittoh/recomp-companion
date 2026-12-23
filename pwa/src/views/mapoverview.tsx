import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CSSProperties } from "preact";
import { packUrl } from "../api";
import { Icon } from "../icons";
import { KindGlyph, kindStyle } from "../markerkinds";
import { t } from "../i18n";
import { pt } from "../packstrings";
import { pinAngle } from "../pin";
import { onControl, usePanZoom } from "../panzoom";
import { drawOneAlt } from "../alts";
import type { MapArea } from "../ext";
import { MapAreas } from "./mapareas";
import { OVERVIEW_PAD, declutter, handoverScale, mapView, overviewMax, overviewFit, enterView, groupLabels, labelAlpha, mapAt, toOverview } from "../overview";
import type { Rect } from "../overview";
import type { GameMap, Location, Overview, OverviewMarker } from "../types";
import { clampView, fitView } from "../viewport";
import type { Size, View } from "../viewport";

/** What the map view looked like when it handed over, so the map keeps its size and place. */
export interface OverviewEntry {
  view: View;
  map: Size;
}

export interface OverviewProps {
  gameId: string;
  ov: Overview;
  /** The variant filtered pack maps; titles and groups arrive translated. */
  maps: GameMap[];
  currentId: string;
  /** The map this overview stands for: a player on it gets a pin too. */
  world?: GameMap;
  /** Parts to colour in, in overview units. */
  areas?: MapArea[];
  /** Live location only; null hides the pin. */
  loc: Location | null;
  from: OverviewEntry | null;
  /** Opens a map; `view` frames it as the overview showed it (a zoom in), else it fits. */
  onOpen: (id: string, view?: View) => void;
  /** Marker kinds switched off with the filter chips. */
  hidden?: string[];
  /** Reads a game flag (chest opened); undefined when unknown. */
  flag?: (n: number) => boolean | undefined;
  onBack: () => void;
  /** The variant's other overviews (a dungeon apart from the world), offered as chips. */
  others?: Overview[];
  onSwitch?: (ov: Overview) => void;
  /** Around a globe, and as the world's 3D model; the switches are missing where the pack has none. */
  globeOn?: boolean;
  onGlobe?: (on: boolean) => void;
  modelOn?: boolean;
  onModel?: (on: boolean) => void;
}

/** Where the player is on the overview: on one of its maps, or on the world itself. */
export function playerOn(ov: Overview, byId: Map<string, GameMap>, world: GameMap | undefined, l: Location | null): { x: number; y: number; angle: number | null } | null {
  const here = l ? ov.maps.find((m) => m.id === l.map_id) : undefined;
  const onWorld = !!l && !here && world?.id === l.map_id;
  const m = onWorld ? world : here && byId.get(here.id);
  const place = onWorld ? world?.world : here;
  if (!l || !place || !m) return null;
  const tf = m.transform;
  const p = toOverview(place, tf ? tf.sx * l.x + tf.ox : l.x, tf ? tf.sz * l.y + tf.oz : l.y);
  return { ...p, angle: typeof l.heading === "number" && Number.isFinite(l.heading) ? pinAngle(l.heading, tf) : null };
}

interface Placed {
  el?: (el: HTMLElement | null) => void;
  style?: CSSProperties;
}

export function OverviewMark({ mark: k, gameId, flag, el, style }: Placed & { mark: OverviewMarker; gameId: string; flag?: (n: number) => boolean | undefined }) {
  const opened = typeof k.flag === "number" ? flag?.(k.flag) : undefined;
  return (
    <span ref={el} class={`marker k k-${k.kind === "chest" || k.kind === "passage" ? k.kind : "other"} ov-mk${opened ? " opened" : ""}`} style={{ ...style, ...kindStyle(k.kind) }} title={k.title ? pt(k.title) : undefined}>
      <KindGlyph kind={k.kind} gameId={gameId} />
      {opened && <i class="tick"><Icon name="check" /></i>}
    </span>
  );
}

export function OverviewPin({ angle, el, style }: Placed & { angle: number | null }) {
  return (
    <div class="pin" ref={el} style={style} role="img" aria-label={t("You are here")}>
      <i class="pin-aura" />
      {angle === null ? (
        <i class="pin-dot" />
      ) : (
        <svg class="pin-arrow" viewBox="0 0 24 24" style={style && { transform: `rotate(${angle}deg)` }}>
          <path d="M12 2.5 L20.5 21.5 H3.5 Z" />
        </svg>
      )}
    </div>
  );
}

/** The 3D model and the globe, each on its own: together, the model goes around the globe. */
export function ViewButtons(p: Pick<OverviewProps, "globeOn" | "onGlobe" | "modelOn" | "onModel">) {
  return (
    <>
      {p.onModel && <button class={`icon-btn text${p.modelOn ? " on" : ""}`} aria-label={t("3D map")} title={t("3D map")} aria-pressed={!!p.modelOn} onClick={() => p.onModel!(!p.modelOn)}>3D</button>}
      {p.onGlobe && <button class={`icon-btn${p.globeOn ? " on" : ""}`} aria-label={t("Globe")} title={t("Globe")} aria-pressed={!!p.globeOn} onClick={() => p.onGlobe!(!p.globeOn)}><Icon name="globe" /></button>}
    </>
  );
}

/** The other overviews and the way back to the map. */
export function OverviewControls(props: OverviewProps) {
  const cur = props.maps.find((m) => m.id === props.currentId);
  return (
    <>
      {!!props.others?.length && (
        <div class="ov-switch" onPointerDown={(e) => e.stopPropagation()}>
          {props.others.map((o, i) => (
            <button key={i} class="chip" onClick={() => props.onSwitch?.(o)}>
              <Icon name={o.icon === "globe" ? "globe" : "map"} />
              {o.title ? pt(o.title) : t("World overview")}
            </button>
          ))}
        </div>
      )}
      {cur && (
        <button class="btn sm ov-back" onPointerDown={(e) => e.stopPropagation()} onClick={props.onBack}>
          <Icon name="back" />
          {t("Back to {name}", { name: cur.title ?? cur.id })}
        </button>
      )}
    </>
  );
}

export function WorldOverview(props: OverviewProps) {
  // One member per alt group is drawn; the rest of the group's links and markers go with it.
  const { ov, drawn } = useMemo(() => drawOneAlt(props.ov, props.maps, props.loc?.map_id ?? null), [props.ov, props.maps, props.loc?.map_id]);
  const currentId = drawn(props.currentId);
  const content: Size = { w: ov.width, h: ov.height };
  const box = useRef<HTMLDivElement>(null);
  const layerEl = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const viewRef = useRef<View>({ x: 0, y: 0, scale: 1 });

  const byId = useMemo(() => new Map(props.maps.map((m) => [m.id, m])), [props.maps]);
  const ovById = useMemo(() => new Map(ov.maps.map((m) => [m.id, m])), [ov]);
  const labels = useMemo(() => {
    // One label over the whole world would say nothing.
    const all = groupLabels(ov.maps, (id) => byId.get(id)?.group);
    return all.length > 1 ? all : [];
  }, [ov, byId]);
  const fullOf = (id: string): Size | undefined => {
    const g = byId.get(id);
    return g ? { w: g.width, h: g.height } : undefined;
  };
  const maxFor = (b: Size) => overviewMax(ov.maps, content, b, fullOf);

  // Region labels and map names are culled where they would collide, bigger ones first.
  const labelEls = useRef(new Map<string, HTMLElement>());
  const nameEls = useRef(new Map<string, HTMLElement>());
  const shown = useRef(new Map<HTMLElement, boolean>());
  const widths = useRef(new Map<string, number>());
  const bySize = useMemo(() => [...ov.maps].sort((a, b) => b.w * b.h - a.w * a.h), [ov]);
  const textWidth = (key: string, el: HTMLElement) => {
    let w = widths.current.get(key);
    if (w === undefined) {
      // Unscaled layout width; it does not change with the zoom.
      w = el.scrollWidth || 0;
      if (w) widths.current.set(key, w);
    }
    return w;
  };
  const show = (el: HTMLElement | undefined, on: boolean) => {
    if (!el || shown.current.get(el) === on) return;
    shown.current.set(el, on);
    el.classList.toggle("off", !on);
  };
  const declutterAt = (v: View) => {
    const box = sizeRef.current;
    const a = labelAlpha(v.scale, overviewFit(content, box));
    const rects: (Rect | null)[] = [];
    const els: (HTMLElement | undefined)[] = [];
    for (const l of labels) {
      const el = labelEls.current.get(l.group);
      els.push(el);
      if (!el || a <= 0.02) {
        rects.push(null);
        continue;
      }
      const w = textWidth(`g:${l.group}`, el);
      const cx = l.x * v.scale + v.x;
      const cy = l.y * v.scale + v.y;
      rects.push([cx - w / 2, cy - 10, cx + w / 2, cy + 10]);
    }
    for (const m of bySize) {
      const el = nameEls.current.get(m.id);
      els.push(el);
      const sw = m.w * v.scale;
      const x = m.x * v.scale + v.x;
      const y = m.y * v.scale + v.y;
      // Only once region labels have faded and the thumbnail can hold a few letters.
      if (!el || a > 0.4 || sw < 64 || m.h * v.scale < 22 || x > box.w || y > box.h || x + sw < 0 || y + 20 < 0) {
        rects.push(null);
        continue;
      }
      rects.push([x, y, x + Math.min(sw, textWidth(`m:${m.id}`, el)), y + 20]);
    }
    declutter(rects).forEach((on, i) => show(els[i], on));
  };

  const apply = (v: View) => {
    viewRef.current = v;
    const el = layerEl.current;
    if (!el) return;
    const a = labelAlpha(v.scale, overviewFit(content, sizeRef.current));
    el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
    el.style.setProperty("--inv", String(1 / v.scale));
    el.style.setProperty("--lab", String(a));
    declutterAt(v);
  };
  const set = (v: View) => {
    const c = clampView(v, content, sizeRef.current, maxFor(sizeRef.current), OVERVIEW_PAD, true);
    apply(c);
  };

  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Frame once the box is measured; a resize only re-clamps.
  const framed = useRef(false);
  useLayoutEffect(() => {
    if (!size.w) return;
    if (framed.current) return set(viewRef.current);
    framed.current = true;
    const cur = ovById.get(currentId);
    if (cur && props.from) set(enterView(cur, props.from.view, content, size, maxFor(size)));
    else set(fitView(content, size, OVERVIEW_PAD));
    if (layerEl.current) layerEl.current.style.visibility = "visible";
  }, [size.w, size.h]);

  // Zooming in hands back to the map under the zoom point (cursor, pinch centre or box centre)
  // once it fills the box, or when zooming on past the cap.
  const mapUnder = (px: number, py: number) => {
    const v = viewRef.current;
    const x = (px - v.x) / v.scale;
    const y = (py - v.y) / v.scale;
    // The drawn part first; else the smallest full image around the point (transparent margins).
    return mapAt(ov.maps, x, y) ?? ov.maps
      .filter((m) => {
        const f = fullOf(m.id);
        return f && x >= m.ox && y >= m.oy && x <= m.ox + f.w * m.k && y <= m.oy + f.h * m.k;
      })
      .sort((a, b) => a.w * a.h - b.w * b.h)[0];
  };
  // Hands over with the very same picture: the map opens at the equivalent view.
  const handover = (px: number, py: number, force: boolean) => {
    const m = mapUnder(px, py);
    const f = m && fullOf(m.id);
    if (!m || !f) return;
    const v = viewRef.current;
    if (force || v.scale >= handoverScale(m, f, sizeRef.current) * 0.999) props.onOpen(m.id, mapView(m, v));
  };
  const pz = usePanZoom({
    box,
    view: () => viewRef.current,
    set,
    fit: () => overviewFit(content, sizeRef.current),
    max: () => maxFor(sizeRef.current),
    onZoomIn: (px, py) => handover(px, py, false),
    onZoomInPast: (px, py) => handover(px, py, true),
  });
  const zoomBy = (f: number) => pz.zoomBy(f, size.w / 2, size.h / 2);

  // Only the map the player is on can carry the pin, or the world itself.
  const here = props.loc ? ovById.get(props.loc.map_id) : undefined;
  const pin = useMemo(() => playerOn(ov, byId, props.world, props.loc), [ov, byId, props.world, props.loc]);

  return (
    <div
      class={`map-wrap overview${pz.dragging ? " dragging" : ""}`}
      ref={box}
      role="region"
      aria-label={t("World overview")}
      style={ov.color ? { background: ov.color } : undefined}
      {...pz.handlers}
      onScroll={(e) => {
        // Focusing a thumbnail would scroll the clipped box to it: the view must not move.
        const el = e.currentTarget as HTMLElement;
        el.scrollTop = 0;
        el.scrollLeft = 0;
      }}
      onDblClick={(e) => {
        if (onControl(e) && !(e.target as HTMLElement).closest(".ov-map")) return;
        const p = pz.local(e);
        pz.zoomBy(2, p.x, p.y);
      }}
    >
      <div class="map-layer ov-layer" ref={layerEl} style={{ width: `${ov.width}px`, height: `${ov.height}px`, visibility: "hidden" }}>
        {ov.maps.map((m) => {
          const title = byId.get(m.id)?.title ?? m.id;
          return (
            <button
              key={m.id}
              class={`ov-map${m.id === currentId ? " cur" : ""}${m.id === here?.id ? " here" : ""}`}
              style={{ left: `${m.x}px`, top: `${m.y}px`, width: `${m.w}px`, height: `${m.h}px`, "--w": `${m.w}px` }}
              aria-label={title}
              aria-current={m.id === currentId}
              onClick={() => {
                if (!pz.gesture.current.moved) props.onOpen(m.id);
              }}
            >
              <img src={packUrl(props.gameId, m.thumb)} alt="" decoding="async" loading="lazy" draggable={false} />
              <span
                class="ov-name off"
                ref={(el) => {
                  if (el) nameEls.current.set(m.id, el);
                  else nameEls.current.delete(m.id);
                }}
              >
                {title}
              </span>
            </button>
          );
        })}
        <MapAreas areas={props.areas ?? []} width={ov.width} height={ov.height} />
        <svg class="ov-links" width={ov.width} height={ov.height} viewBox={`0 0 ${ov.width} ${ov.height}`}>
          {ov.links.map((l, i) =>
            l.kind === "edge" ? (
              <line key={i} class="edge" x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
            ) : (
              <g key={i} class="door">
                <line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
                <path d={`M${l.x1} ${l.y1}h0M${l.x2} ${l.y2}h0`} />
              </g>
            ),
          )}
        </svg>
        {labels.map((l) => (
          <div
            key={l.group}
            class="ov-label off"
            style={{ left: `${l.x}px`, top: `${l.y}px` }}
            ref={(el) => {
              if (el) labelEls.current.set(l.group, el);
              else labelEls.current.delete(l.group);
            }}
          >
            {l.group}
          </div>
        ))}
        {ov.markers?.filter((k) => !props.hidden?.includes(k.kind)).map((k) => (
          <OverviewMark key={`${k.kind}:${k.x},${k.y}`} mark={k} gameId={props.gameId} flag={props.flag} style={{ left: `${k.x}px`, top: `${k.y}px` }} />
        ))}
        {pin && <OverviewPin angle={pin.angle} style={{ left: `${pin.x}px`, top: `${pin.y}px` }} />}
      </div>
      <div class="map-ctl" onPointerDown={(e) => e.stopPropagation()}>
        <button class="icon-btn" aria-label={t("Zoom in")} onClick={() => zoomBy(1.6)}><Icon name="plus" /></button>
        <button class="icon-btn" aria-label={t("Zoom out")} onClick={() => zoomBy(1 / 1.6)}><Icon name="minus" /></button>
        <ViewButtons {...props} />
      </div>
      <OverviewControls {...props} />
    </div>
  );
}
