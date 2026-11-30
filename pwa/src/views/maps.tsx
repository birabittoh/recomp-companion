import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import { milestoneMarkers, milestoneViews, milestoneTitle } from "../catalogue";
import { Icon } from "../icons";
import { t } from "../i18n";
import { pt } from "../packstrings";
import type { GameData, GameMap, Marker } from "../types";
import { effectiveVariant, matchesVariant } from "../variant";
import { ActorAnimator, PinAnimator, pinAngle } from "../pin";
import { flagReader } from "../flags";
import { MAX_SCALE, centerOn, clampView, fitScale, parseAt, zoomAt } from "../viewport";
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
  /** Game flag of a chest or hidden item; opened is its state, undefined when unknown. */
  flag?: number;
  opened?: boolean;
  objectId?: number;
  /** Stays when live actors replace the static NPC markers: it carries a done tick. */
  challenge?: boolean;
  /** Pack relative image of what it holds. */
  icon?: string;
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
const kindNames = (k: string): { label: string; one: string } | undefined =>
  ({
    chest: { label: t("Chests"), one: t("Chest") },
    npc: { label: t("NPCs"), one: t("NPC") },
    save: { label: t("Save points"), one: t("Save point") },
    shop: { label: t("Shops"), one: t("Shop") },
    interact: { label: t("Interactables"), one: t("Interactable") },
    passage: { label: t("Passages"), one: t("Passage") },
    enemy: { label: t("Enemies"), one: t("Enemy") },
  })[k];
const kindInfo = (k: string) => {
  const cap = k.charAt(0).toUpperCase() + k.slice(1);
  const names = kindNames(k);
  return { label: names?.label ?? pt(cap), one: names?.one ?? pt(cap), icon: names ? k : "marker" };
};
const kindClass = (k: string) => (KIND_IDS.includes(k) ? k : "other");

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

const SPOILERS_KEY = "rcomp.map.spoilers";
const loadSpoilers = (): boolean => {
  try {
    return localStorage.getItem(SPOILERS_KEY) === "1";
  } catch {
    return false;
  }
};
const saveSpoilers = (v: boolean) => {
  try {
    localStorage.setItem(SPOILERS_KEY, v ? "1" : "0");
  } catch {
    // storage can be blocked; the choice then lasts for the session only
  }
};

// Marker kinds whose text stays as is with spoilers off: where things lead, not what they hold.
const PLAIN_KINDS = new Set(["passage", "save"]);

// Names, dialogue, loot and encounters give the story away; the kind says what the marker is.
function redact(p: Pt): Pt {
  if (!p.kind) return p.focusId ? { ...p, title: t("Milestone"), detail: undefined } : p;
  if (PLAIN_KINDS.has(p.kind)) return p;
  // NPC names always show; their detail is what they give.
  if (p.kind === "npc") return { ...p, detail: undefined };
  return { ...p, title: kindInfo(p.kind).one, detail: undefined, icon: undefined };
}

// One fetch per file for the life of the page; failures are not cached so a retry works.
const srcCache = new Map<string, Promise<Marker[]>>();
function loadMarkers(gameId: string, map: GameMap, variant: string | null): Promise<Marker[]> {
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
  return p.then((l) => l.filter((m) => matchesVariant(m.variants, variant)));
}

// Every flag set; undefined while one is outside the reported range.
function allSet(flags: number[], flag: (n: number) => boolean | undefined): boolean | undefined {
  const got = flags.map(flag);
  return got.includes(undefined) ? undefined : got.every(Boolean);
}

// Inline and lazily loaded markers merged; the index keeps keys identical for every caller.
function packPoints(map: GameMap, fetched: Marker[], flag: (n: number) => boolean | undefined = () => undefined): Pt[] {
  return [...(map.markers ?? []), ...fetched]
    .filter((m) => !m.map_id || m.map_id === map.id)
    .map((m, i) => ({
      key: `pack:${m.id ?? i}`, x: m.x, y: m.y, title: pt(m.title) ?? m.id ?? t("Marker"), kind: m.kind, detail: pt(m.detail), dest: m.dest,
      ...(typeof m.flag === "number" ? { flag: m.flag, opened: flag(m.flag) } : {}),
      ...(Array.isArray(m.flags) && m.flags.length ? { opened: allSet(m.flags, flag) } : {}),
      ...(m.challenge ? { focusId: m.challenge, challenge: true } : {}),
      ...(m.icon ? { icon: m.icon } : {}),
      ...(typeof m.object_id === "number" ? { objectId: m.object_id } : {}),
    }));
}

function MapCanvas(props: {
  map: GameMap;
  src: string;
  gameId: string;
  points: Pt[];
  pin: Pin | null;
  actors: ActorPin[];
  focusId: string | null;
  focusKey: string | null;
  /** Pack pixels to frame (a link from the equipment list); the marker there opens its card. */
  focusAt: { x: number; y: number } | null;
  locate: boolean;
  follow: boolean;
  onFollow: (on: boolean) => void;
  /** Player is on a mapped map other than this one; the button then jumps there. */
  onFindElsewhere: (() => void) | null;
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
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const followAtMount = useRef(props.follow);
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
  const apply = (v: View) => {
    viewRef.current = v;
    const el = layerEl.current;
    if (!el) return;
    el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
    el.style.setProperty("--inv", String(1 / v.scale));
  };
  const commit = (v: View) => {
    apply(v);
    setView(v);
  };
  const set = (v: View) => commit(clampView(v, content, sizeRef.current));
  // Draws the pin at its smoothed pose and, when following, centres the view on it. True when at rest.
  const paint = (now: number): boolean => {
    const a = anim.current;
    const el = pinEl.current;
    const aa = actAnim.current;
    if (aa) {
      for (const [id, p] of aa.at(now)) {
        const e = actEls.current.get(id);
        if (!e) continue;
        e.style.left = `${p.x}px`;
        e.style.top = `${p.y}px`;
        if (p.a !== null) e.style.setProperty("--rot", `${p.a}deg`);
      }
    }
    const actorsRest = !aa || aa.settled(now);
    if (!a || !el) return actorsRest;
    const p = a.at(now);
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;
    if (p.a !== null && arrowEl.current) arrowEl.current.style.transform = `rotate(${p.a}deg)`;
    const sz = sizeRef.current;
    if (followRef.current && sz.w) apply(clampView(centerOn(p.x, p.y, viewRef.current.scale, sz), content, sz));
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
  useEffect(() => {
    if (!size.w) return;
    const wanted = props.focusKey ? points.find((p) => p.key === props.focusKey) : undefined;
    const at = props.focusAt;
    const atPt = at ? points.find((p) => Math.abs(p.x - at.x) <= 2 && Math.abs(p.y - at.y) <= 2) : undefined;
    const id = `${map.id}|${props.focusId}|${props.locate}|${wanted ? props.focusKey : ""}|${at ? `${at.x},${at.y},${atPt?.key ?? ""}` : ""}`;
    if (framed.current === id) {
      set(viewRef.current);
      return;
    }
    framed.current = id;
    const fit = fitScale(content, size);
    const target =
      wanted ??
      (props.focusId ? points.find((p) => p.focusId === props.focusId) : at ? (atPt ?? at) : (props.locate || followAtMount.current) && pin ? pin : null);
    if (target) {
      commit(clampView(centerOn(target.x, target.y, Math.max(fit * 3, 0.5), size), content, size));
      if ("title" in target) setSel(target as Pt);
    } else commit(clampView({ x: 0, y: 0, scale: fit }, content, size));
  }, [size.w, size.h, map.id, props.focusId, props.locate, props.focusKey, props.focusAt?.x, props.focusAt?.y, points]);

  // Follow mode: the frame loop keeps the player centred. Entering, resizing and
  // leaving resync the loop and the committed view state.
  useEffect(() => {
    if (props.follow) {
      paint(performance.now());
      kick();
    } else setView(viewRef.current);
  }, [props.follow, size.w, size.h]);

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
    set(zoomAt(viewRef.current, f, size.w / 2, size.h / 2));
  };
  const atMax = view.scale >= MAX_SCALE - 0.01;
  const cur = sel ? (points.find((p) => p.key === sel.key) ?? sel) : null;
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
        set(zoomAt(viewRef.current, 2, p.x, p.y));
      }}
      onClick={(e) => {
        if (gesture.current.moved) return;
        if (!(e.target as HTMLElement).closest(".marker")) setSel(null);
      }}
    >
      <div
        class="map-layer"
        ref={layerEl}
        style={{
          width: `${map.width}px`,
          height: `${map.height}px`,
        }}
      >
        <img src={props.src} width={map.width} height={map.height} alt={map.title ?? map.id} draggable={false} />
        {points.map((p) => (
          <button
            key={p.key}
            class={`marker${p.kind ? ` k k-${kindClass(p.kind)}` : ""}${p.done ? " done" : ""}${p.opened ? " opened" : ""}${sel?.key === p.key ? " sel" : ""}`}
            style={{ left: `${p.x}px`, top: `${p.y}px` }}
            aria-label={p.title}
            onClick={(e) => {
              e.stopPropagation();
              if (!gesture.current.moved) setSel(p);
            }}
          >
            {p.kind && <Icon name={kindInfo(p.kind).icon} />}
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
              else actEls.current.delete(a.id);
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
      <div class="map-ctl" onPointerDown={(e) => e.stopPropagation()}>
        <button class="icon-btn" aria-label={t("Zoom in")} disabled={atMax} onClick={() => zoomBy(1.6)}><Icon name="plus" /></button>
        <button class="icon-btn" aria-label={t("Zoom out")} onClick={() => zoomBy(1 / 1.6)}><Icon name="minus" /></button>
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
              set(centerOn(pin.x, pin.y, Math.max(viewRef.current.scale, fitScale(content, size) * 3), size));
            }}
          >
            <Icon name="locate" />
          </button>
        )}
      </div>
      {sel && cur && (
        <div class="map-card" onPointerDown={(e) => e.stopPropagation()}>
          <b>
            {cur.icon && <img class="item-icon" src={packUrl(props.gameId, cur.icon)} alt="" width={24} height={24} />}
            {cur.title}
          </b>
          {sel.kind && <div class="muted small">{kindInfo(sel.kind).one}</div>}
          {cur.detail && <div class="detail">{cur.detail}</div>}
          {cur.opened !== undefined && (
            <div class="muted small">
              {cur.challenge
                ? cur.opened ? t("Done") : t("Not done yet")
                : cur.opened ? (cur.kind === "chest" ? t("Opened") : t("Found")) : cur.kind === "chest" ? t("Not opened yet") : t("Not found yet")}
            </div>
          )}
          {selDest && <button class="btn small" onClick={() => props.onGo(sel.dest!)}>{t("Go to {name}", { name: selDest })}</button>}
          {sel.done !== undefined && <div class="muted small">{sel.done ? t("Done") : t("Not done yet")}</div>}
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

export function MapsTab({ data, gameId, params }: { data: GameData; gameId: string; params: URLSearchParams }) {
  const maps = data.pack?.maps ?? [];
  const variant = effectiveVariant(data);
  const loc = data.state.location ?? null;
  const requested = params.get("map");
  const [mapId, setMapId] = useState(() => requested ?? (loc && maps.some((m) => m.id === loc.map_id) ? loc.map_id : maps[0]?.id));
  const [arrive, setArrive] = useState<string | null>(null);
  // Set once Find me jumps maps, so a ?focus= marker does not out-rank the player framing.
  const [dropFocus, setDropFocus] = useState(false);
  const [follow, setFollow] = useState(() => params.get("locate") === "1");
  const [hidden, setHidden] = useState<string[]>(loadHidden);
  const [spoilers, setSpoilers] = useState(loadSpoilers);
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
    loadMarkers(gameId, map, variant).then((list) => live && setFetched({ id: map.id, list }));
    return () => {
      live = false;
    };
  }, [gameId, curId]);

  const flag = useMemo(() => flagReader(data.state.flags), [data.state.flags]);
  // The game reports the enemies and NPCs on the player's map: the pack's static markers then step aside.
  const liveHere = !!map && !!loc && loc.map_id === map.id && Array.isArray(loc.actors);

  const all = useMemo<Pt[]>(() => {
    if (!map) return [];
    const out = packPoints(map, fetched.id === map.id ? fetched.list : [], flag).filter((p) => p.challenge || !(liveHere && (p.kind === "enemy" || p.kind === "npc")));
    for (const m of milestoneViews(data.catalogue, data.state)) {
      milestoneMarkers(m).forEach((k, n) => {
        if ((k.map_id ?? map.id) === map.id)
          out.push({ key: `ms:${m.id}:${n}`, x: k.x, y: k.y, title: milestoneTitle(m), detail: pt(k.detail), done: m.done, focusId: m.id });
      });
    }
    return spoilers ? out : out.map(redact);
  }, [map, data.catalogue, data.state.milestones, fetched, flag, liveHere, spoilers]);

  const tf = map?.transform;
  const actors = useMemo<ActorPin[]>(() => {
    if (!liveHere || !loc?.actors || !map) return [];
    // Live actor ids are script object ids; the static markers carry their names.
    const names = new Map<string, string>();
    for (const p of packPoints(map, fetched.id === map.id ? fetched.list : []))
      if (p.objectId !== undefined && (p.kind === "npc" || p.kind === "enemy")) names.set(`${p.kind}:${p.objectId}`, p.title);
    // An NPC with a challenge marker keeps that marker instead of a live pin.
    const kept = new Set<string>();
    for (const p of packPoints(map, fetched.id === map.id ? fetched.list : []))
      if (p.challenge && p.objectId !== undefined) kept.add(String(p.objectId));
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
  const points = useMemo(() => all.filter((p) => !p.kind || !hidden.includes(p.kind)), [all, hidden]);
  const shownActors = useMemo(() => actors.filter((a) => !hidden.includes(a.kind)), [actors, hidden]);
  const toggleSpoilers = (on: boolean) => {
    setSpoilers(on);
    saveSpoilers(on);
  };
  const toggle = (k: string) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    saveHidden(next);
  };

  if (!map) return <div class="empty">{t("This game has no maps.")}</div>;

  // Location is in world units when the map has a transform, in map pixels otherwise.
  const pin: Pin | null =
    loc && loc.map_id === map.id
      ? {
          x: tf ? tf.sx * loc.x + tf.ox : loc.x,
          y: tf ? tf.sz * loc.y + tf.oz : loc.y,
          angle: typeof loc.heading === "number" && Number.isFinite(loc.heading) ? pinAngle(loc.heading, tf) : null,
          label: pt(loc.label),
        }
      : null;
  const unmapped = loc && !maps.some((m) => m.id === loc.map_id) ? loc : null;

  // Opens the player's map already following; MapCanvas remounts per map and centres on the pin at mount.
  const findElsewhere =
    loc && !pin && maps.some((m) => m.id === loc.map_id)
      ? () => {
          setArrive(null);
          setDropFocus(true);
          setFollow(true);
          setMapId(loc.map_id);
        }
      : null;

  const go = async (id: string) => {
    const dest = maps.find((m) => m.id === id);
    if (!dest) return;
    // Load first so the way back can be framed on arrival.
    const list = await loadMarkers(gameId, dest, variant);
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
              {kindInfo(k).label} {n.flagged && n.flagged === n.n ? `${n.opened}/${n.flagged}` : n.n}
            </button>
          ))}
        </div>
      )}
      <label class="spoiler-check">
        <input type="checkbox" checked={spoilers} onChange={(e) => toggleSpoilers((e.target as HTMLInputElement).checked)} />
        {t("Spoilers")}
      </label>
      <MapCanvas
        key={map.id}
        map={map}
        src={packUrl(gameId, map.image)}
        gameId={gameId}
        points={points}
        pin={pin}
        actors={shownActors}
        focusId={dropFocus ? null : params.get("focus")}
        focusKey={arrive}
        focusAt={dropFocus ? null : parseAt(params.get("at"))}
        locate={params.get("locate") === "1"}
        follow={follow}
        onFollow={setFollow}
        onFindElsewhere={findElsewhere}
        destTitle={(id) => {
          const m = maps.find((x) => x.id === id);
          return m ? (m.title ?? m.id) : null;
        }}
        onGo={go}
      />
      <div class="legend">
        {pin && <span><i class="you" />{t("You")}{pin.label ? `: ${pin.label}` : ""}</span>}
        {unmapped?.label && <span><i class="you" />{t("You")}: {pt(unmapped.label)}</span>}
        <span><i class="ok" />{t("Done")}</span>
        <span><i />{t("To do")}</span>
      </div>
    </div>
  );
}
