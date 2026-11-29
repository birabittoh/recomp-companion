import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import { milestoneViews, milestoneTitle } from "../catalogue";
import { Icon } from "../icons";
import type { GameData, GameMap, Location } from "../types";
import { MAX_SCALE, centerOn, clampView, fitScale, zoomAt } from "../viewport";
import type { Size, View } from "../viewport";

interface Pt {
  key: string;
  x: number;
  y: number;
  title: string;
  done?: boolean;
  focusId?: string;
}

function MapCanvas(props: {
  map: GameMap;
  src: string;
  points: Pt[];
  pin: Location | null;
  focusId: string | null;
  locate: boolean;
}) {
  const { map, points, pin } = props;
  const content: Size = { w: map.width, h: map.height };
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const [dragging, setDragging] = useState(false);
  const [sel, setSel] = useState<Pt | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const set = (v: View) => setView(clampView(v, content, sizeRef.current));

  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Initial framing: fit, or centre on the focused marker or the player.
  const framed = useRef("");
  useEffect(() => {
    if (!size.w) return;
    const id = `${map.id}|${props.focusId}|${props.locate}`;
    if (framed.current === id) {
      set(viewRef.current);
      return;
    }
    framed.current = id;
    const fit = fitScale(content, size);
    const target = props.focusId ? points.find((p) => p.focusId === props.focusId) : props.locate && pin ? pin : null;
    if (target) {
      setView(clampView(centerOn(target.x, target.y, Math.max(fit * 3, 0.5), size), content, size));
      if ("title" in target) setSel(target as Pt);
    } else setView(clampView({ x: 0, y: 0, scale: fit }, content, size));
  }, [size.w, size.h, map.id, props.focusId, props.locate]);

  // Gestures: one pointer pans, two pinch; wheel and double click zoom.
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: false, startDist: 0 });
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: PointerEvent) => {
    ptrs.current.set(e.pointerId, local(e));
    gesture.current = { moved: false, startDist: pinchDist() };
  };
  const pinchDist = () => {
    const [a, b] = [...ptrs.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const onMove = (e: PointerEvent) => {
    const prev = ptrs.current.get(e.pointerId);
    if (!prev) return;
    const cur = local(e);
    const v = viewRef.current;
    if (ptrs.current.size === 1) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      if (!gesture.current.moved && Math.hypot(dx, dy) < 4) return;
      if (!gesture.current.moved) {
        gesture.current.moved = true;
        setDragging(true);
        box.current!.setPointerCapture(e.pointerId);
      }
      ptrs.current.set(e.pointerId, cur);
      set({ ...v, x: v.x + dx, y: v.y + dy });
    } else if (ptrs.current.size === 2) {
      const others = [...ptrs.current.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - others.x, prev.y - others.y) || 1;
      const after = Math.hypot(cur.x - others.x, cur.y - others.y) || 1;
      const cx = (cur.x + others.x) / 2;
      const cy = (cur.y + others.y) / 2;
      const pcx = (prev.x + others.x) / 2;
      const pcy = (prev.y + others.y) / 2;
      gesture.current.moved = true;
      ptrs.current.set(e.pointerId, cur);
      const z = zoomAt(v, after / before, pcx, pcy);
      set({ ...z, x: z.x + (cx - pcx), y: z.y + (cy - pcy) });
    }
  };
  const onUp = (e: PointerEvent) => {
    ptrs.current.delete(e.pointerId);
    if (ptrs.current.size === 0) setDragging(false);
  };

  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      set(zoomAt(viewRef.current, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [map.id]);

  const zoomBy = (f: number) => set(zoomAt(view, f, size.w / 2, size.h / 2));
  const inv = 1 / view.scale;
  const atMax = view.scale >= MAX_SCALE - 0.01;

  return (
    <div
      class={`map-wrap${dragging ? " dragging" : ""}`}
      ref={box}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDblClick={(e) => {
        const p = local(e);
        set(zoomAt(view, 2, p.x, p.y));
      }}
      onClick={(e) => {
        if (gesture.current.moved) return;
        if (!(e.target as HTMLElement).closest(".marker")) setSel(null);
      }}
    >
      <div
        class="map-layer"
        style={{
          width: `${map.width}px`,
          height: `${map.height}px`,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          ["--inv" as string]: inv,
        }}
      >
        <img src={props.src} width={map.width} height={map.height} alt={map.title ?? map.id} draggable={false} />
        {points.map((p) => (
          <button
            key={p.key}
            class={`marker${p.done ? " done" : ""}${sel?.key === p.key ? " sel" : ""}`}
            style={{ left: `${p.x}px`, top: `${p.y}px` }}
            aria-label={p.title}
            onClick={(e) => {
              e.stopPropagation();
              if (!gesture.current.moved) setSel(p);
            }}
          />
        ))}
        {pin && <div class="pin" style={{ left: `${pin.x}px`, top: `${pin.y}px` }} role="img" aria-label="You are here" />}
      </div>
      <div class="map-ctl" onPointerDown={(e) => e.stopPropagation()}>
        <button class="icon-btn" aria-label="Zoom in" disabled={atMax} onClick={() => zoomBy(1.6)}><Icon name="plus" /></button>
        <button class="icon-btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.6)}><Icon name="minus" /></button>
        {pin && (
          <button class="icon-btn" aria-label="Find me" onClick={() => set(centerOn(pin.x, pin.y, Math.max(view.scale, fitScale(content, size) * 3), size))}>
            <Icon name="locate" />
          </button>
        )}
      </div>
      {sel && (
        <div class="map-card" onPointerDown={(e) => e.stopPropagation()}>
          <b>{sel.title}</b>
          {sel.done !== undefined && <div class="muted small">{sel.done ? "Done" : "Not done yet"}</div>}
        </div>
      )}
    </div>
  );
}

export function MapsTab({ data, gameId, params }: { data: GameData; gameId: string; params: URLSearchParams }) {
  const maps = data.pack?.maps ?? [];
  const loc = data.state.location ?? null;
  const requested = params.get("map");
  const [mapId, setMapId] = useState(() => requested ?? (loc && maps.some((m) => m.id === loc.map_id) ? loc.map_id : maps[0]?.id));
  useEffect(() => {
    if (requested) setMapId(requested);
  }, [requested]);

  const map = maps.find((m) => m.id === mapId) ?? maps[0];
  const points = useMemo<Pt[]>(() => {
    if (!map) return [];
    const out: Pt[] = (map.markers ?? [])
      .filter((m) => !m.map_id || m.map_id === map.id)
      .map((m, i) => ({ key: `pack:${m.id ?? i}`, x: m.x, y: m.y, title: m.title ?? m.id ?? "Marker" }));
    for (const m of milestoneViews(data.catalogue, data.state)) {
      if (m.marker && (m.marker.map_id ?? map.id) === map.id) {
        out.push({ key: `ms:${m.id}`, x: m.marker.x, y: m.marker.y, title: milestoneTitle(m), done: m.done, focusId: m.id });
      }
    }
    return out;
  }, [map, data]);

  if (!map) return <div class="empty">This game has no maps.</div>;
  const pin = loc && loc.map_id === map.id ? loc : null;

  return (
    <div>
      {maps.length > 1 && (
        <div class="chips" role="tablist">
          {maps.map((m) => (
            <button class="chip" role="tab" key={m.id} aria-selected={m.id === map.id} onClick={() => setMapId(m.id)}>
              {m.title ?? m.id}
            </button>
          ))}
        </div>
      )}
      <MapCanvas
        key={map.id}
        map={map}
        src={packUrl(gameId, map.image)}
        points={points}
        pin={pin}
        focusId={params.get("focus")}
        locate={params.get("locate") === "1"}
      />
      <div class="legend">
        {pin && <span><i class="you" />You{pin.label ? `: ${pin.label}` : ""}</span>}
        <span><i class="ok" />Done</span>
        <span><i />To do</span>
      </div>
    </div>
  );
}
