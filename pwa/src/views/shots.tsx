import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, api } from "../api";
import { ask, askMessage } from "../ask";
import { formatBytes, formatDate } from "../format";
import { Icon } from "../icons";
import type { Quota, Shot } from "../types";
import { ErrorBanner, Spinner } from "../ui";

export const DEFAULT_MAX = 12;

export type Kind = "auto" | "manual";

/** Capacity per kind: from the server's quota when present, else the default cap. */
export function capacityOf(shots: Shot[], quota?: Quota): Record<Kind, number> {
  const n = (k: Kind) => shots.filter((s) => s.kind === k).length;
  const cap = (k: Kind, max?: number, alt?: number, left?: number) =>
    max ?? alt ?? (left !== undefined ? left + n(k) : DEFAULT_MAX);
  return {
    auto: cap("auto", quota?.max_auto, quota?.auto_max, quota?.auto_left),
    manual: cap("manual", quota?.max_manual, quota?.manual_max, quota?.manual_left),
  };
}

export interface Variant {
  id: string;
  label: string;
}

const tag = (s: Shot) => (s.variant === "no_ui" ? <em class="badge">No UI</em> : null);

interface TabProps {
  gameId: string;
  online?: boolean;
  variants?: Variant[];
  /** Request poll interval; tests shorten it. */
  pollMs?: number;
}

export function ShotsTab({ gameId, online = true, variants = [], pollMs = 1000 }: TabProps) {
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [cap, setCap] = useState<Record<Kind, number>>({ auto: DEFAULT_MAX, manual: DEFAULT_MAX });
  const [kind, setKind] = useState<Kind>("auto");
  const [open, setOpen] = useState<Shot | null>(null);
  const [error, setError] = useState("");

  const known = useRef<Set<string> | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const refresh = useCallback(async () => {
    try {
      const { shots, quota } = await api.screenshots(gameId);
      if (!alive.current) return;
      const fresh = known.current ? shots.find((s) => !known.current!.has(s.id)) : undefined;
      known.current = new Set(shots.map((s) => s.id));
      setShots(shots);
      setCap(capacityOf(shots, quota));
      if (fresh) setKind(fresh.kind);
    } catch (e) {
      if (!alive.current) return;
      setShots((s) => s ?? []);
      setError(e instanceof ApiError ? "Could not load screenshots." : "Screenshots need a connection.");
    }
  }, [gameId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const [picked, setPicked] = useState<string | null>(null);
  const variant = picked ?? (variants.some((v) => v.id === "full") ? "full" : variants[0]?.id ?? "full");
  const [taking, setTaking] = useState(false);
  const [note, setNote] = useState("");

  const take = async () => {
    setTaking(true);
    setError("");
    setNote("");
    try {
      await ask(gameId, "screenshot", { variant }, { intervalMs: pollMs });
      await refresh();
      setNote("Screenshot saved.");
      // The upload can land just after the game's answer.
      setTimeout(() => alive.current && void refresh(), 2000);
    } catch (e) {
      if (alive.current) setError(askMessage(e));
    } finally {
      if (alive.current) setTaking(false);
    }
  };

  const byKind = useMemo(() => {
    const all = (shots ?? []).slice().sort((a, b) => b.taken_at - a.taken_at);
    return { auto: all.filter((s) => s.kind === "auto"), manual: all.filter((s) => s.kind === "manual") };
  }, [shots]);

  const remove = async (s: Shot) => {
    try {
      await api.deleteScreenshot(s.id);
      setShots((l) => l && l.filter((x) => x.id !== s.id));
      setOpen(null);
    } catch {
      setError("Could not delete that screenshot.");
    }
  };

  if (shots === null) return <Spinner />;
  const list = byKind[kind];
  const left = Math.max(0, cap[kind] - list.length);

  return (
    <div>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <div class="chips" role="tablist">
        {(["auto", "manual"] as const).map((k) => (
          <button class="chip" role="tab" key={k} aria-selected={kind === k} onClick={() => setKind(k)}>
            {k === "auto" ? "Automatic" : "Manual"} {byKind[k].length}
          </button>
        ))}
      </div>
      <div class="row" style={{ margin: "0 0 12px" }}>
        <button class="btn primary sm" disabled={taking || !online} onClick={take}>
          {taking ? "Waiting for the game…" : "Take screenshot"}
        </button>
        {variants.length > 1 && (
          <select aria-label="Screenshot variant" value={variant} onChange={(e) => setPicked((e.target as HTMLSelectElement).value)} class="btn sm">
            {variants.map((v) => <option value={v.id} key={v.id}>{v.label}</option>)}
          </select>
        )}
        {!online && <span class="muted small">The game is not online.</span>}
        {note && <span class="muted small" role="status">{note}</span>}
      </div>
      <p class="muted small" style={{ margin: "0 4px 12px" }} data-testid="quota">
        {kind === "auto" ? "Auto" : "Manual"}: {left} left of {cap[kind]}. New screenshots replace the oldest.
      </p>
      {list.length === 0 ? (
        <div class="empty">
          {kind === "auto"
            ? "Automatic screenshots appear when you unlock achievements."
            : "Use the screenshot button in the game to save one."}
        </div>
      ) : (
        <div class="shots">
          {list.map((s) => (
            <button class="shot" key={s.id} onClick={() => setOpen(s)} aria-label={s.caption || `Screenshot ${formatDate(s.taken_at)}`}>
              <img src={s.url} alt="" loading="lazy" width={s.width} height={s.height} referrerpolicy="no-referrer" />
              <span>{s.caption || formatDate(s.taken_at)} {tag(s)}</span>
            </button>
          ))}
        </div>
      )}
      {open && <Lightbox shot={open} onClose={() => setOpen(null)} onDelete={remove} />}
    </div>
  );
}

function Lightbox({ shot, onClose, onDelete }: { shot: Shot; onClose: () => void; onDelete: (s: Shot) => void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div class="lightbox" role="dialog" aria-modal="true" aria-label="Screenshot">
      <div class="stage" onClick={onClose}>
        <img src={shot.url} alt={shot.caption ?? ""} onClick={(e) => e.stopPropagation()} />
      </div>
      <div class="bar2">
        <div class="grow">
          <div>{shot.caption} {tag(shot)}</div>
          <div class="small" style={{ opacity: 0.7 }}>
            {new Date(shot.taken_at * 1000).toLocaleString()} · {shot.width}×{shot.height} · {formatBytes(shot.bytes)}
          </div>
        </div>
        {sure ? (
          <>
            <button class="btn sm danger solid" onClick={() => onDelete(shot)}>Delete</button>
            <button class="btn sm" style={{ color: "#fff" }} onClick={() => setSure(false)}>Keep</button>
          </>
        ) : (
          <button class="icon-btn" aria-label="Delete screenshot" onClick={() => setSure(true)}><Icon name="trash" /></button>
        )}
        <button class="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </div>
    </div>
  );
}
