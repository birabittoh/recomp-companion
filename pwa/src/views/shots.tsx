import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ApiError, api } from "../api";
import { extension } from "../ext";
import { ask, askMessage } from "../ask";
import { formatBytes, formatDate } from "../format";
import { locale, t } from "../i18n";
import { IDLE_MS, LIVE_MS, startPolling } from "../live";
import type { Quota, Shot } from "../types";
import { shotFilename } from "../save";
import { ErrorBanner, Spinner } from "../ui";
import { Lightbox } from "./lightbox";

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


interface TabProps {
  gameId: string;
  online?: boolean;
  /** Capture variants the pack declares; the first one is the default, the others are tagged with their label. */
  variants?: Variant[];
  /** Request poll interval; tests shorten it. */
  pollMs?: number;
  /** Given (the pack's showcase tags): the player may share a screenshot, with the game's dialog (ext.ts photoShare). */
  shareTags?: string[];
}

const kindKey = (gameId: string) => `rcomp.shots.kind:${gameId}`;
const loadKind = (gameId: string): Kind => {
  try {
    return localStorage.getItem(kindKey(gameId)) === "manual" ? "manual" : "auto";
  } catch {
    return "auto";
  }
};

export function ShotsTab({ gameId, online = true, variants = [], pollMs = 1000, shareTags }: TabProps) {
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [cap, setCap] = useState<Record<Kind, number>>({ auto: DEFAULT_MAX, manual: DEFAULT_MAX });
  // The tab last picked, kept across reloads.
  const [kind, pickKind] = useState<Kind>(() => loadKind(gameId));
  const setKind = (k: Kind) => {
    pickKind(k);
    try {
      localStorage.setItem(kindKey(gameId), k);
    } catch {
      /* private mode: the tab is not kept */
    }
  };
  // A shot taken in a variant other than the default carries that variant's label.
  const tag = (s: Shot) => {
    const v = s.variant && s.variant !== (variants[0]?.id ?? "full") ? variants.find((x) => x.id === s.variant) : undefined;
    return v ? <em class="badge">{v.label}</em> : null;
  };
  const [open, setOpen] = useState<Shot | null>(null);
  // The screenshot being shared: the game's dialog for it, over this page.
  const [sharing, setSharing] = useState<Shot | null>(null);
  const [error, setError] = useState("");

  const known = useRef<Set<string> | null>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  // `follow` opens the tab of a new shot; a background poll leaves the view alone.
  const refresh = useCallback(async (follow = true) => {
    try {
      const { shots, quota } = await api.screenshots(gameId);
      if (!alive.current) return;
      const fresh = known.current ? shots.find((s) => !known.current!.has(s.id)) : undefined;
      known.current = new Set(shots.map((s) => s.id));
      setShots(shots);
      setError("");
      setCap(capacityOf(shots, quota));
      if (fresh && follow) setKind(fresh.kind);
    } catch (e) {
      if (!alive.current) return;
      setShots((s) => s ?? []);
      setError(e instanceof ApiError ? t("Could not load screenshots.") : t("Screenshots need a connection."));
    }
  }, [gameId]);

  // New shots show up on their own: often while the game is online, rarely otherwise.
  const onlineRef = useRef(online);
  onlineRef.current = online;
  useEffect(() => startPolling(() => refresh(false), () => (onlineRef.current ? LIVE_MS : IDLE_MS)), [refresh]);

  const [picked, setPicked] = useState<string | null>(null);
  const variant = picked ?? variants[0]?.id ?? "full";
  const [taking, setTaking] = useState(false);
  const [note, setNote] = useState("");

  const take = async () => {
    setTaking(true);
    setError("");
    setNote("");
    try {
      await ask(gameId, "screenshot", { variant }, { intervalMs: pollMs });
      await refresh();
      setNote(t("Screenshot saved."));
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
      setError(t("Could not delete that screenshot."));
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
            {k === "auto" ? t("Automatic") : t("Manual")} {byKind[k].length}
          </button>
        ))}
      </div>
      <div class="row" style={{ margin: "0 0 12px" }}>
        <button class="btn primary sm" disabled={taking || !online} onClick={take}>
          {taking ? t("Waiting for the game…") : t("Take screenshot")}
        </button>
        {variants.length > 1 && (
          <select aria-label={t("Screenshot variant")} value={variant} onChange={(e) => setPicked((e.target as HTMLSelectElement).value)} class="btn sm">
            {variants.map((v) => <option value={v.id} key={v.id}>{v.label}</option>)}
          </select>
        )}
        {!online && <span class="muted small">{t("The game is not online.")}</span>}
        {note && <span class="muted small" role="status">{note}</span>}
      </div>
      <p class="muted small" style={{ margin: "0 4px 12px" }} data-testid="quota">
        {t("{kind}: {left} left of {cap}. New screenshots replace the oldest.", { kind: kind === "auto" ? t("Auto") : t("Manual"), left, cap: cap[kind] })}
      </p>
      {list.length === 0 ? (
        <div class="empty">
          {kind === "auto"
            ? t("Automatic screenshots appear when you unlock achievements.")
            : t("Use the screenshot button in the game to save one.")}
        </div>
      ) : (
        <div class="shots">
          {list.map((s) => (
            <button class="shot" key={s.id} onClick={() => setOpen(s)} aria-label={s.caption || t("Screenshot {when}", { when: formatDate(s.taken_at) })}>
              <img src={s.url} alt="" loading="lazy" width={s.width} height={s.height} referrerpolicy="no-referrer" />
              {s.ui_url && <img class="ui-layer" src={s.ui_url} alt="" loading="lazy" referrerpolicy="no-referrer" />}
              <span>{s.caption || formatDate(s.taken_at)} {tag(s)}</span>
            </button>
          ))}
        </div>
      )}
      {open && (
        <Lightbox
          url={open.url}
          uiUrl={open.ui_url}
          caption={open.caption}
          meta={`${new Date(open.taken_at * 1000).toLocaleString(locale())} · ${open.width}×${open.height} · ${formatBytes(open.bytes)}`}
          filename={shotFilename(gameId, open.taken_at, open.kind, open.variant)}
          tag={tag(open)}
          onClose={() => setOpen(null)}
          onDelete={() => remove(open)}
          onShare={shareTags && extension.photoShare ? () => { setSharing(open); setOpen(null); } : undefined}
        />
      )}
      {sharing && extension.photoShare && (
        <extension.photoShare gameId={gameId} shot={sharing} tags={shareTags ?? []} onClose={() => setSharing(null)} />
      )}
    </div>
  );
}
