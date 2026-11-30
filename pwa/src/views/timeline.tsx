import { useCallback, useEffect, useState } from "preact/hooks";
import { ApiError, api, isNetworkError } from "../api";
import { Breakdown, TierProgress } from "../breakdown-ui";
import { cacheGet, cacheSet } from "../cache";
import { deltaParts, formatClock, formatDateTime, formatDay, formatDayShort } from "../format";
import { Icon } from "../icons";
import { pullLabel } from "../pull-label";
import { usePullToRefresh } from "../pull";
import { navigate } from "../router";
import { shotFilename } from "../save";
import type { Day, GameData, Timeline, TimelineEvent } from "../types";
import { ErrorBanner, Spinner, StaleBanner } from "../ui";
import { Lightbox, SaveButton } from "./lightbox";

type Tab = "timeline" | "data";

// Still in the catalogue for the Stats view, just noise as a daily delta.
const HIDDEN_DATA = new Set(["scenario", "chapter", "encore_count", "highest_level", "photos_in_album"]);
export const dataStat = (id: string) => !HIDDEN_DATA.has(id) && !id.startsWith("level_");
// Cumulative counters that also show their running total under the day's delta.
const RUNNING_TOTAL = new Set(["photos_taken"]);

export function dayNeighbours(days: Day[], date: string): { older?: Day; newer?: Day } {
  const i = days.findIndex((d) => d.date === date);
  if (i < 0) return {};
  return { older: days[i + 1], newer: days[i - 1] };
}

function EventRow({ e, gameId, onOpen }: { e: TimelineEvent; gameId: string; onOpen: (e: TimelineEvent) => void }) {
  return (
    <li class="tl-item">
      <div class="tl-time">{formatClock(e.at)}</div>
      <div class="tl-title">{e.title}</div>
      <div class="muted small">{e.kind === "achievement" ? "Achievement" : "Milestone"}{e.description ? ` · ${e.description}` : ""}</div>
      {e.shot && (
        <div class="tl-shot">
          <button onClick={() => onOpen(e)} aria-label={`Open screenshot: ${e.title}`}>
            <img src={e.shot.url} width={e.shot.width} height={e.shot.height} alt="" loading="lazy" />
          </button>
          <SaveButton
            class="icon-btn tl-save"
            url={e.shot.url}
            filename={shotFilename(gameId, e.at, "auto", e.shot.variant)}
          />
        </div>
      )}
    </li>
  );
}

export function TimelineView({ gameId, data, params }: { gameId: string; data: GameData; params: URLSearchParams }) {
  const date = params.get("date") ?? undefined;
  const tab: Tab = params.get("tab") === "data" ? "data" : "timeline";
  const [days, setDays] = useState<Day[] | null>(() => cacheGet<Day[]>(`days:${gameId}`)?.data ?? null);
  const [tl, setTl] = useState<Timeline | null>(null);
  const [at, setAt] = useState(0);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<TimelineEvent | null>(null);
  const base = `/games/${encodeURIComponent(gameId)}/timeline`;

  const go = (next: { date?: string; tab?: Tab }) => {
    const q = new URLSearchParams();
    const d = next.date ?? date;
    const t = next.tab ?? tab;
    if (d) q.set("date", d);
    if (t === "data") q.set("tab", "data");
    navigate(`${base}${q.size ? `?${q}` : ""}`, true);
  };

  const load = useCallback(async () => {
    setBusy(true);
    const key = `tl:${gameId}:${date ?? "latest"}`;
    try {
      const [d, t] = await Promise.all([api.days(gameId), api.timeline(gameId, date)]);
      setDays(d);
      cacheSet(`days:${gameId}`, d);
      setTl(t);
      setAt(cacheSet(key, t));
      setStale(false);
      setError("");
    } catch (e) {
      const c = cacheGet<Timeline>(key);
      if (isNetworkError(e) && c) {
        setTl(c.data);
        setAt(c.at);
        setStale(true);
      } else if (e instanceof ApiError && e.status === 404) {
        setTl(null);
        setError("");
      } else setError("Could not load the daily progress.");
    } finally {
      setBusy(false);
    }
  }, [gameId, date]);

  useEffect(() => {
    void load();
  }, [load]);
  const pull = usePullToRefresh(load);

  if (busy && !tl) return <Spinner />;
  if (!tl) {
    return (
      <div class="card empty" style={{ marginTop: "12px" }}>
        {error || "No activity recorded yet. Play with the game paired and your days show up here."}
      </div>
    );
  }
  const { older, newer } = dayNeighbours(days ?? [], tl.date);
  const title = `Daily progress (${formatDay(tl.date)})`;

  return (
    <div class="daily">
      {pull > 0 && <div class="ptr" style={{ height: `${pull / 2}px` }}>{pullLabel(pull)}</div>}
      {stale && at > 0 && <StaleBanner at={at} onRetry={load} />}
      {error && <ErrorBanner>{error}</ErrorBanner>}

      <div class="daily-tabs" role="tablist">
        {(["timeline", "data"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => go({ tab: t })}>
            {t === "timeline" ? "Timeline" : "Data"}
          </button>
        ))}
      </div>

      <h2 class="daily-title">{title}</h2>
      <div class="daily-meta">
        {tl.updated_at && <span class="muted small">Last updated: {formatDateTime(tl.updated_at)}</span>}
        <button class="icon-btn" aria-label="Refresh" disabled={busy} onClick={load}><Icon name="refresh" /></button>
      </div>

      <div class="daypick">
        <button class="icon-btn" aria-label="Previous day" disabled={!older} onClick={() => older && go({ date: older.date })}><Icon name="chev_left" /></button>
        <select
          aria-label="Choose a day"
          value={tl.date}
          onChange={(e) => go({ date: (e.target as HTMLSelectElement).value })}
        >
          {(days ?? [{ date: tl.date, events: tl.events.length }]).map((d) => (
            <option key={d.date} value={d.date}>
              {formatDayShort(d.date)}
              {d.play_seconds ? ` · ${deltaParts(d.play_seconds, "seconds").num.replace("+", "")} min` : ""}
            </option>
          ))}
        </select>
        <button class="icon-btn" aria-label="Next day" disabled={!newer} onClick={() => newer && go({ date: newer.date })}><Icon name="chev_right" /></button>
      </div>

      {tab === "timeline" ? (
        tl.events.length === 0 ? (
          <div class="empty">Nothing happened on this day.</div>
        ) : (
          <ol class="tl">
            {tl.events.map((e) => <EventRow key={`${e.kind}:${e.id}`} e={e} gameId={gameId} onOpen={setOpen} />)}
          </ol>
        )
      ) : tl.stats.filter((s) => dataStat(s.id)).length === 0 ? (
        <div class="empty">No stats changed on this day.</div>
      ) : (
        <div class="stack">
          {tl.stats.filter((s) => dataStat(s.id)).map((s) => {
            const def = data.catalogue.stats.find((x) => x.id === s.id);
            const p = deltaParts(s.delta, s.unit);
            return (
              <section class="card ornate delta" key={s.id} aria-label={s.title}>
                <div class="row" style={{ flexWrap: "nowrap", alignItems: "baseline" }}>
                  <h3 class="grow">{s.title}</h3>
                  <span class="delta-num">{p.num}{p.unit && <small> {p.unit}</small>}</span>
                </div>
                {RUNNING_TOTAL.has(s.id) && <div class="muted">Total {s.value.toLocaleString()}</div>}
                {s.breakdown && s.breakdown.length > 0 && (
                  <Breakdown rows={s.breakdown} unit={s.unit} delta groupTitles={def?.breakdown?.groups} />
                )}
                {s.tier && <TierProgress tier={s.tier} delta={s.delta} unit={s.unit} />}
              </section>
            );
          })}
        </div>
      )}

      {open?.shot && (
        <Lightbox
          url={open.shot.url}
          caption={open.title}
          meta={`${formatDateTime(open.at)}`}
          filename={shotFilename(gameId, open.at, "auto", open.shot.variant)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
