import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import { milestoneViews, milestoneTitle } from "../catalogue";
import { Icon } from "../icons";
import type { GameData, GameMap, Marker } from "../types";
import { nextTrack, pinAngle } from "../pin";
import type { Track } from "../pin";
import { MAX_SCALE, centerOn, clampView, fitScale, zoomAt } from "../viewport";
import type { Size, View } from "../viewport";

interface Pt {
  key: string;
  x: number;
  y: number;
  title: string;
  done?: boolean;
  focusId?: string;
  kind?: string;
  detail?: string;
  dest?: string;
}

interface Pin {
  x: number;
  y: number;
  /** Degrees clockwise from up; null draws a plain dot. */
  angle: number | null;
  label?: string;
}

// Animation state for the pin: moves glide from the old spot to the new one. Only
// changes of the pin itself advance it, so pans and zooms leave it alone.
function usePinTrack(pin: Pin | null): Track | null {
  const ref = useRef<Track | null>(null);
  ref.current = pin ? nextTrack(ref.current, pin.x, pin.y, pin.angle, performance.now()) : null;
  return ref.current;
}

const KINDS: Record<string, { label: string; one: string; icon: string }> = {
  chest: { label: "Chests", one: "Chest", icon: "chest" },
  npc: { label: "NPCs", one: "NPC", icon: "npc" },
  save: { label: "Save points", one: "Save point", icon: "save" },
  shop: { label: "Shops", one: "Shop", icon: "shop" },
  interact: { label: "Interactables", one: "Interactable", icon: "interact" },
  passage: { label: "Passages", one: "Passage", icon: "passage" },
};
const kindInfo = (k: string) => {
  const cap = k.charAt(0).toUpperCase() + k.slice(1);
  return KINDS[k] ?? { label: cap, one: cap, icon: "marker" };
};
const kindClass = (k: string) => (k in KINDS ? k : "other");

const HIDDEN_KEY = "rcomp.map.hidden-kinds";
const loadHidden = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};
const saveHidden = (v: string[]) => {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(v));
  } catch {
    // storage can be blocked; the choice then lasts for the session only
  }
};

// One fetch per file for the life of the page; failures are not cached so a retry works.
const srcCache = new Map<string, Promise<Marker[]>>();
function loadMarkers(gameId: string, map: GameMap): Promise<Marker[]> {
  if (!map.markers_src) return Promise.resolve([]);
  const url = packUrl(gameId, map.markers_src);
  let p = srcCache.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => (Array.isArray(j) ? (j as Marker[]) : Array.isArray(j?.markers) ? (j.markers as Marker[]) : []))
      .catch(() => {
        srcCache.delete(url);
        return [] as Marker[];
      });
    srcCache.set(url, p);
  }
  return p;
}

// Inline and lazily loaded markers merged; the index keeps keys identical for every caller.
function packPoints(map: GameMap, fetched: Marker[]): Pt[] {
  return [...(map.markers ?? []), ...fetched]
    .filter((m) => !m.map_id || m.map_id === map.id)
    .map((m, i) => ({ key: `pack:${m.id ?? i}`, x: m.x, y: m.y, title: m.title ?? m.id ?? "Marker", kind: m.kind, detail: m.detail, dest: m.dest }));
}

function MapCanvas(props: {
  map: GameMap;
  src: string;
  points: Pt[];
  pin: Pin | null;
  focusId: string | null;
  focusKey: string | null;
  locate: boolean;
  follow: boolean;
  onFollow: (on: boolean) => void;
  destTitle: (id: string) => string | null;
  onGo: (id: string) => void;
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
  const track = usePinTrack(pin);
  // Layer glide while following, so the view moves in step with the pin.
  const [glide, setGlide] = useState(0);
  const followAtMount = useRef(props.follow);
  const set = (v: View) => setView(clampView(v, content, sizeRef.current));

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
  useEffect(() => {
    if (!size.w) return;
    const wanted = props.focusKey ? points.find((p) => p.key === props.focusKey) : undefined;
    const id = `${map.id}|${props.focusId}|${props.locate}|${wanted ? props.focusKey : ""}`;
    if (framed.current === id) {
      set(viewRef.current);
      return;
    }
    framed.current = id;
    const fit = fitScale(content, size);
    const target = wanted ?? (props.focusId ? points.find((p) => p.focusId === props.focusId) : (props.locate || followAtMount.current) && pin ? pin : null);
    if (target) {
      setView(clampView(centerOn(target.x, target.y, Math.max(fit * 3, 0.5), size), content, size));
      if ("title" in target) setSel(target as Pt);
    } else setView(clampView({ x: 0, y: 0, scale: fit }, content, size));
  }, [size.w, size.h, map.id, props.focusId, props.locate, props.focusKey, points]);

  // Follow mode: keep the player centred on every update. The functional update
  // composes with a framing set in the same pass.
  useEffect(() => {
    if (!props.follow || !track || !size.w) return;
    setGlide(track.ms);
    setView((v) => clampView(centerOn(track.x, track.y, v.scale, size), content, size));
  }, [props.follow, track?.x, track?.y, size.w, size.h]);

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
        props.onFollow(false);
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
      props.onFollow(false);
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
      props.onFollow(false);
      set(zoomAt(viewRef.current, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), p.x, p.y));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [map.id, props.onFollow]);

  // Zooming about the centre keeps a followed player centred, so follow stays on.
  const zoomBy = (f: number) => {
    setGlide(0);
    set(zoomAt(view, f, size.w / 2, size.h / 2));
  };
  const inv = 1 / view.scale;
  const atMax = view.scale >= MAX_SCALE - 0.01;
  const selDest = sel?.dest ? props.destTitle(sel.dest) : null;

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
        props.onFollow(false);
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
          transition: props.follow && glide > 0 && !dragging ? `transform ${glide}ms linear` : "none",
          ["--inv" as string]: inv,
        }}
      >
        <img src={props.src} width={map.width} height={map.height} alt={map.title ?? map.id} draggable={false} />
        {points.map((p) => (
          <button
            key={p.key}
            class={`marker${p.kind ? ` k k-${kindClass(p.kind)}` : ""}${p.done ? " done" : ""}${sel?.key === p.key ? " sel" : ""}`}
            style={{ left: `${p.x}px`, top: `${p.y}px` }}
            aria-label={p.title}
            onClick={(e) => {
              e.stopPropagation();
              if (!gesture.current.moved) setSel(p);
            }}
          >
            {p.kind && <Icon name={kindInfo(p.kind).icon} />}
          </button>
        ))}
        {track && (
          <div
            class="pin"
            style={{ left: `${track.x}px`, top: `${track.y}px`, transition: track.ms ? `left ${track.ms}ms linear, top ${track.ms}ms linear` : "none" }}
            role="img"
            aria-label="You are here"
          >
            <i class="pin-aura" />
            {track.a === null ? (
              <i class="pin-dot" />
            ) : (
              <svg class="pin-arrow" viewBox="0 0 24 24" style={{ transform: `rotate(${track.a}deg)`, transition: track.ms ? `transform ${track.ms}ms linear` : "none" }}>
                <path d="M12 2.5 L20.5 21.5 H3.5 Z" />
              </svg>
            )}
          </div>
        )}
      </div>
      <div class="map-ctl" onPointerDown={(e) => e.stopPropagation()}>
        <button class="icon-btn" aria-label="Zoom in" disabled={atMax} onClick={() => zoomBy(1.6)}><Icon name="plus" /></button>
        <button class="icon-btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.6)}><Icon name="minus" /></button>
        {pin && (
          <button
            class={`icon-btn${props.follow ? " on" : ""}`}
            aria-label="Find me"
            aria-pressed={props.follow}
            onClick={() => {
              setGlide(0);
              props.onFollow(true);
              set(centerOn(pin.x, pin.y, Math.max(view.scale, fitScale(content, size) * 3), size));
            }}
          >
            <Icon name="locate" />
          </button>
        )}
      </div>
      {sel && (
        <div class="map-card" onPointerDown={(e) => e.stopPropagation()}>
          <b>{sel.title}</b>
          {sel.kind && <div class="muted small">{kindInfo(sel.kind).one}</div>}
          {sel.detail && <div class="detail">{sel.detail}</div>}
          {selDest && <button class="btn small" onClick={() => props.onGo(sel.dest!)}>Go to {selDest}</button>}
          {sel.done !== undefined && <div class="muted small">{sel.done ? "Done" : "Not done yet"}</div>}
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
          <div class="sheet" role="dialog" aria-label="Choose a map" onClick={(e) => e.stopPropagation()}>
            <div class="sheet-head">
              <input class="text plain" type="search" placeholder="Search maps" value={q} autoFocus onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
              <button class="icon-btn" aria-label="Close" onClick={close}><Icon name="close" /></button>
            </div>
            <div class="sheet-list">
              {groups.length === 0 && <div class="empty">No map matches.</div>}
              {groups.map(([g, list]) => (
                <div key={g}>
                  {grouped && <div class="sheet-group">{g || "Other"}</div>}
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
                      {m.id === props.hereId && <span class="muted small">You are here</span>}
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

export function MapsTab({ data, gameId, params }: { data: GameData; gameId: string; params: URLSearchParams }) {
  const maps = data.pack?.maps ?? [];
  const loc = data.state.location ?? null;
  const requested = params.get("map");
  const [mapId, setMapId] = useState(() => requested ?? (loc && maps.some((m) => m.id === loc.map_id) ? loc.map_id : maps[0]?.id));
  const [arrive, setArrive] = useState<string | null>(null);
  const [follow, setFollow] = useState(() => params.get("locate") === "1");
  const [hidden, setHidden] = useState<string[]>(loadHidden);
  const [fetched, setFetched] = useState<{ id: string; list: Marker[] }>({ id: "", list: [] });
  useEffect(() => {
    if (requested) setMapId(requested);
  }, [requested]);

  const map = maps.find((m) => m.id === mapId) ?? maps[0];
  const curId = map?.id;

  // The player walked onto another map: come along if we were looking at their old
  // map or following them, but never pull someone away from a map they chose.
  const hereRef = useRef(loc?.map_id);
  useEffect(() => {
    const prev = hereRef.current;
    const now = loc?.map_id;
    hereRef.current = now;
    if (!prev || !now || prev === now || !maps.some((m) => m.id === now)) return;
    if (curId === prev || follow) {
      setArrive(null);
      setMapId(now);
    }
  }, [loc?.map_id]);
  useEffect(() => {
    if (!map) return;
    let live = true;
    loadMarkers(gameId, map).then((list) => live && setFetched({ id: map.id, list }));
    return () => {
      live = false;
    };
  }, [gameId, curId]);

  const all = useMemo<Pt[]>(() => {
    if (!map) return [];
    const out = packPoints(map, fetched.id === map.id ? fetched.list : []);
    for (const m of milestoneViews(data.catalogue, data.state)) {
      if (m.marker && (m.marker.map_id ?? map.id) === map.id) {
        out.push({ key: `ms:${m.id}`, x: m.marker.x, y: m.marker.y, title: milestoneTitle(m), done: m.done, focusId: m.id });
      }
    }
    return out;
  }, [map, data, fetched]);

  const kinds = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of all) if (p.kind) n.set(p.kind, (n.get(p.kind) ?? 0) + 1);
    return [...n.entries()];
  }, [all]);
  const points = useMemo(() => all.filter((p) => !p.kind || !hidden.includes(p.kind)), [all, hidden]);
  const toggle = (k: string) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    saveHidden(next);
  };

  if (!map) return <div class="empty">This game has no maps.</div>;

  // Location is in world units when the map has a transform, in map pixels otherwise.
  const t = map.transform;
  const pin: Pin | null =
    loc && loc.map_id === map.id
      ? {
          x: t ? t.sx * loc.x + t.ox : loc.x,
          y: t ? t.sz * loc.y + t.oz : loc.y,
          angle: typeof loc.heading === "number" && Number.isFinite(loc.heading) ? pinAngle(loc.heading, t) : null,
          label: loc.label,
        }
      : null;
  const unmapped = loc && !maps.some((m) => m.id === loc.map_id) ? loc : null;

  const go = async (id: string) => {
    const dest = maps.find((m) => m.id === id);
    if (!dest) return;
    // Load first so the way back can be framed on arrival.
    const list = await loadMarkers(gameId, dest);
    const back = packPoints(dest, list).find((p) => p.dest === map.id);
    setArrive(back?.key ?? null);
    setFollow(false);
    setMapId(id);
  };
  const pick = (id: string) => {
    setArrive(null);
    setFollow(false);
    setMapId(id);
  };

  return (
    <div>
      {maps.length >= PICKER_MIN && <MapPicker maps={maps} current={map} hereId={loc?.map_id ?? null} onPick={pick} />}
      {maps.length > 1 && maps.length < PICKER_MIN && (
        <div class="chips" role="tablist">
          {maps.map((m) => (
            <button class="chip" role="tab" key={m.id} aria-selected={m.id === map.id} onClick={() => pick(m.id)}>
              {m.title ?? m.id}
            </button>
          ))}
        </div>
      )}
      {kinds.length > 0 && (
        <div class="chips kinds">
          {kinds.map(([k, n]) => (
            <button class={`chip kind k-${kindClass(k)}`} key={k} aria-pressed={!hidden.includes(k)} onClick={() => toggle(k)}>
              <Icon name={kindInfo(k).icon} />
              {kindInfo(k).label} {n}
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
        focusKey={arrive}
        locate={params.get("locate") === "1"}
        follow={follow}
        onFollow={setFollow}
        destTitle={(id) => {
          const m = maps.find((x) => x.id === id);
          return m ? (m.title ?? m.id) : null;
        }}
        onGo={go}
      />
      <div class="legend">
        {pin && <span><i class="you" />You{pin.label ? `: ${pin.label}` : ""}</span>}
        {unmapped?.label && <span><i class="you" />You: {unmapped.label}</span>}
        <span><i class="ok" />Done</span>
        <span><i />To do</span>
      </div>
    </div>
  );
}
