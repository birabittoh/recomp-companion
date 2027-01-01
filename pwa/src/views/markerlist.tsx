import { useEffect, useMemo, useState } from "preact/hooks";
import { packUrl } from "../api";
import { useBlobs } from "../blobs";
import { t } from "../i18n";
import { Icon } from "../icons";
import { KindGlyph, kindInfo, kindStyle } from "../markerkinds";
import type { GameData, GameMap, Marker } from "../types";
import { UnitSign } from "../unitsign";
import type { Pt } from "./maps";

/** Files asked for at once: a pack may have hundreds of maps. */
const AT_ONCE = 12;

interface Found {
  map: GameMap;
  p: Pt;
}

interface Props {
  data: GameData;
  gameId: string;
  maps: GameMap[];
  /** A map's own file of markers; fails when it cannot be had. */
  load: (map: GameMap) => Promise<Marker[]>;
  /** The markers as the map would show them now. */
  points: (map: GameMap, fetched: Marker[], blobs: ReturnType<typeof useBlobs>) => Pt[];
  onPick: (map: GameMap, p: Pt) => void;
}

/** Every marker of one kind, over all the maps: a button, and the sheet it opens. */
export function MarkerFinder(props: Props) {
  const [open, setOpen] = useState(false);
  // Kept while the sheet is closed, so the next one of a list is a tap away.
  const [kind, setKind] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [last, setLast] = useState<string | null>(null);
  const pickKind = (k: string | null) => {
    setKind(k);
    setQ("");
  };
  return (
    <>
      <button class="chip marker-find" aria-haspopup="dialog" aria-label={t("Find markers")} title={t("Find markers")} onClick={() => setOpen(true)}>
        <Icon name="list" /> <span>{t("Find markers")}</span>
      </button>
      {open && <MarkerSheet {...props} kind={kind} onKind={pickKind} q={q} onQuery={setQ} last={last} onLast={setLast} onClose={() => setOpen(false)} />}
    </>
  );
}

const scrollHere = (el: HTMLElement | null) => void el?.scrollIntoView?.({ block: "center" });

function MarkerSheet(props: Props & {
  kind: string | null;
  onKind: (k: string | null) => void;
  q: string;
  onQuery: (q: string) => void;
  last: string | null;
  onLast: (key: string) => void;
  onClose: () => void;
}) {
  const { data, gameId, maps, kind, q, onClose } = props;
  const [got, setGot] = useState<{ lists: Map<GameMap, Marker[]>; failed: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    const lists = new Map<GameMap, Marker[]>();
    const left = [...maps];
    let failed = false;
    const work = async () => {
      for (let m = left.shift(); m && live; m = left.shift()) {
        try {
          lists.set(m, await props.load(m));
        } catch {
          failed = true;
        }
      }
    };
    void Promise.all(Array.from({ length: AT_ONCE }, work)).then(() => live && setGot({ lists, failed }));
    return () => void (live = false);
  }, [maps, tries]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const blobNames = useMemo(() => {
    const names = new Set<string>();
    for (const map of got ? maps : [])
      for (const m of [...(map.markers ?? []), ...(got!.lists.get(map) ?? [])])
        for (const r of [...(m.read ? [m.read] : []), ...(m.shown ?? [])]) for (const one of [r, ...(r.plus ?? [])]) names.add(one.blob);
    return [...names];
  }, [got, maps]);
  const blobs = useBlobs(data, gameId, blobNames);
  const kinds = useMemo(() => {
    const out = new Map<string, Found[]>();
    for (const map of got ? maps : [])
      for (const p of props.points(map, got!.lists.get(map) ?? [], blobs)) {
        if (!p.kind) continue;
        if (!out.has(p.kind)) out.set(p.kind, []);
        out.get(p.kind)!.push({ map, p });
      }
    // In the pack's own order, then as met.
    const order = (data.pack?.marker_kinds ?? []).map((k) => k.id);
    const at = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
    return new Map([...out].sort(([a], [b]) => at(a) - at(b)));
  }, [got, blobs, maps, props.points]);

  const list = (kind && kinds.get(kind)) || null;
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = new Map<string, Found[]>();
    for (const f of list ?? []) {
      const text = [f.p.title, f.p.detail, f.map.title ?? f.map.id, f.map.group, ...(f.p.links ?? []).map((l) => l.title)].join("\n");
      if (needle && !text.toLowerCase().includes(needle)) continue;
      const g = f.map.group ?? f.map.title ?? f.map.id;
      if (!out.has(g)) out.set(g, []);
      out.get(g)!.push(f);
    }
    return [...out];
  }, [list, q]);
  const count = (l: Found[]) => (l.every((f) => f.p.opened !== undefined) ? `${l.filter((f) => f.p.opened).length}/${l.length}` : String(l.length));

  return (
    <div class="sheet-back" onClick={onClose}>
      <div class="sheet" role="dialog" aria-label={kind ? kindInfo(kind).label : t("Find markers")} onClick={(e) => e.stopPropagation()}>
        <div class="sheet-head">
          {kind && <button class="icon-btn" aria-label={t("Back")} onClick={() => props.onKind(null)}><Icon name="chev_left" /></button>}
          <b class="marker-head" style={kind ? kindStyle(kind) : undefined}>
            {kind && <KindGlyph kind={kind} gameId={gameId} />}
            <span>{kind ? kindInfo(kind).label : t("Find markers")}</span>
            {list && <span class="muted small">{count(list)}</span>}
          </b>
          <button class="icon-btn" aria-label={t("Close")} onClick={onClose}><Icon name="close" /></button>
        </div>
        {list && <input class="text plain marker-search" type="search" placeholder={t("Search")} aria-label={t("Search")} value={q} onInput={(e) => props.onQuery((e.target as HTMLInputElement).value)} />}
        <div class="sheet-list">
          {got?.failed && (
            <div class="marker-failed">
              <span>{t("Some maps could not be loaded.")}</span>
              <button class="btn small" onClick={() => setTries(tries + 1)}>{t("Retry")}</button>
            </div>
          )}
          {!got ? <div class="empty">{t("Loading")}…</div> : !kind ? (
            [...kinds].map(([k, l]) => (
              <button class="sheet-item" key={k} style={kindStyle(k)} onClick={() => props.onKind(k)}>
                <span class="marker-row"><KindGlyph kind={k} gameId={gameId} /> {kindInfo(k).label}</span>
                <span class="muted small">{count(l)}</span>
              </button>
            ))
          ) : groups.length === 0 ? <div class="empty">{t("Nothing here.")}</div> : (
            groups.map(([g, l]) => (
              <div key={g}>
                <div class="sheet-group">{g}</div>
                {l.map(({ map, p }) => {
                  const key = `${map.id}|${p.key}`;
                  return (
                    <button
                      class="sheet-item"
                      key={key}
                      aria-current={key === props.last}
                      // Opened again, the list is where it was left.
                      ref={key === props.last ? scrollHere : undefined}
                      onClick={() => {
                        props.onLast(key);
                        props.onPick(map, p);
                        onClose();
                      }}
                    >
                      <span class="marker-text">
                        <span>
                          {p.icon && <img class="item-icon" src={packUrl(gameId, p.icon)} alt="" width={24} height={24} loading="lazy" />}
                          {p.title}
                          {p.unit && <UnitSign gameId={gameId} unit={p.unit} />}
                        </span>
                        <span class="muted small">{map.title ?? map.id}{p.when ? ` · ${p.when}` : ""}</span>
                      </span>
                      {p.opened && <i class="marker-done" role="img" aria-label={t("Done")} data-progress><Icon name="check" /></i>}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
