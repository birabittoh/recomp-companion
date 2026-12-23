import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ApiError, api, isNetworkError } from "../api";
import { Breakdown, TierProgress } from "../breakdown-ui";
import { splitStep } from "../catalogue";
import { cacheGet, cacheSet } from "../cache";
import { deltaParts, formatClock, formatDateTime, formatDay, formatDayShort } from "../format";
import { Icon } from "../icons";
import { locale, t } from "../i18n";
import { pt, ptEntry } from "../packstrings";
import { IDLE_MS, LIVE_MS, startPolling } from "../live";
import { pullLabel } from "../pull-label";
import { usePullToRefresh } from "../pull";
import { navigate } from "../router";
import { shotFilename } from "../save";
import type { Day, GameData, Timeline, TimelineEvent } from "../types";
import { ErrorBanner, Spinner, StaleBanner } from "../ui";
import { SaveButton } from "./lightbox";
import { ShotViewer, shareTagsOf } from "./shotviewer";

type Tab = "timeline" | "data";

export function dayNeighbours(days: Day[], date: string): { older?: Day; newer?: Day } {
  const i = days.findIndex((d) => d.date === date);
  if (i < 0) return {};
  return { older: days[i + 1], newer: days[i - 1] };
}

/** Built-in kinds say what they are; a page's events carry the label the pack gave them. */
const kindLabel = (e: TimelineEvent): string =>
  e.kind === "achievement" ? t("Achievement") : e.kind === "milestone" ? t("Milestone") : (pt(e.label) ?? e.kind);

/** Catalogue titles translate by id; a page's event titles come from its entries, translated by their text. */
function eventText(e: TimelineEvent, field: "title" | "description"): string | undefined {
  if (e.kind !== "milestone" && e.kind !== "achievement") return pt(e[field]);
  // A step of a goal: the goal's own text, the title with the step after it.
  const { id, step } = e.kind === "milestone" ? splitStep(e.id) : { id: e.id, step: undefined };
  if (step === undefined) return ptEntry(e.kind === "achievement" ? "achievements" : "milestones", id, field, e[field]);
  if (field === "description") return ptEntry("milestones", id, field, e.description);
  // A day of a per_day goal: the goal alone, the timeline already says which day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(step)) return ptEntry("milestones", id, "title", e.title);
  const title = ptEntry("milestones", id, "title", e.title.slice(0, Math.max(0, e.title.length - step.length - 2)));
  return title ? `${title}: ${step}` : e.title;
}

function EventRow({ e, gameId, onOpen }: { e: TimelineEvent; gameId: string; onOpen: (e: TimelineEvent) => void }) {
  // The server redacts undone secrets to "Secret"; those keep their stub instead of the pack's title.
  const title = e.title === "Secret" ? t("Secret") : eventText(e, "title") ?? e.title;
  const description = e.title === "Secret" ? e.description : eventText(e, "description");
  return (
    <li class="tl-item">
      <div class="tl-time">{formatClock(e.at)}</div>
      <div class="tl-title">{title}</div>
      <div class="muted small">{kindLabel(e)}{description ? ` · ${description}` : ""}</div>
      {e.shot && (
        <div class="tl-shot">
          <button onClick={() => onOpen(e)} aria-label={t("Open screenshot: {title}", { title })}>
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

/**
 * `base` and `keep` place the view under another route (the Goals page's Recent tab keeps its own
 * query); `eventsOnly` leaves the Data tab out.
 */
export function TimelineView({ gameId, data, params, online = true, base: at0, keep, eventsOnly }: {
  gameId: string; data: GameData; params: URLSearchParams; online?: boolean; base?: string; keep?: Record<string, string>; eventsOnly?: boolean }) {
  const date = params.get("date") ?? undefined;
  const tab: Tab = !eventsOnly && params.get("tab") === "data" ? "data" : "timeline";
  const [days, setDays] = useState<Day[] | null>(() => cacheGet<Day[]>(`days:${gameId}`)?.data ?? null);
  const [tl, setTl] = useState<Timeline | null>(null);
  const [at, setAt] = useState(0);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<TimelineEvent | null>(null);
  const base = at0 ?? `/games/${encodeURIComponent(gameId)}/timeline`;

  const go = (next: { date?: string; tab?: Tab }) => {
    const q = new URLSearchParams(keep);
    const d = next.date ?? date;
    const t = next.tab ?? tab;
    if (d) q.set("date", d);
    if (t === "data") q.set("tab", "data");
    navigate(`${base}${q.size ? `?${q}` : ""}`, true);
  };

  // `quiet` is the background poll: no busy state, and a failed fetch keeps what is shown.
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setBusy(true);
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
      if (quiet) return;
      const c = cacheGet<Timeline>(key);
      if (isNetworkError(e) && c) {
        setTl(c.data);
        setAt(c.at);
        setStale(true);
      } else if (e instanceof ApiError && e.status === 404) {
        setTl(null);
        setError("");
      } else setError(t("Could not load the daily progress."));
    } finally {
      if (!quiet) setBusy(false);
    }
  }, [gameId, date]);

  // New events show up on their own: often while the game is online, rarely otherwise.
  const onlineRef = useRef(online);
  onlineRef.current = online;
  useEffect(() => {
    let first = true;
    return startPolling(() => {
      const quiet = !first;
      first = false;
      return load(quiet);
    }, () => (onlineRef.current ? LIVE_MS : IDLE_MS));
  }, [load]);
  const reload = useCallback(() => load(), [load]);
  const pull = usePullToRefresh(reload);

  if (busy && !tl) return <Spinner />;
  if (!tl) {
    return (
      <div class="card empty" style={{ marginTop: "12px" }}>
        {error || t("No activity recorded yet. Play with the game paired and your days show up here.")}
      </div>
    );
  }
  const { older, newer } = dayNeighbours(days ?? [], tl.date);
  const heading = t("Daily progress ({day})", { day: formatDay(tl.date) });

  return (
    <div class="daily">
      {pull > 0 && <div class="ptr" style={{ height: `${pull / 2}px` }}>{pullLabel(pull)}</div>}
      {stale && at > 0 && <StaleBanner at={at} onRetry={reload} />}
      {error && <ErrorBanner>{error}</ErrorBanner>}

      {!eventsOnly && (
        <div class="daily-tabs" role="tablist">
          {(["timeline", "data"] as const).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => go({ tab: k })}>
              {k === "timeline" ? t("Timeline") : t("Data")}
            </button>
          ))}
        </div>
      )}

      <h2 class="daily-title">{heading}</h2>
      <div class="daily-meta">
        {tl.updated_at && <span class="muted small">{t("Last updated: {when}", { when: formatDateTime(tl.updated_at) })}</span>}
        <button class="icon-btn" aria-label={t("Refresh")} disabled={busy} onClick={reload}><Icon name="refresh" /></button>
      </div>

      <div class="daypick">
        <button class="icon-btn" aria-label={t("Previous day")} disabled={!older} onClick={() => older && go({ date: older.date })}><Icon name="chev_left" /></button>
        <select
          aria-label={t("Choose a day")}
          value={tl.date}
          onChange={(e) => go({ date: (e.target as HTMLSelectElement).value })}
        >
          {(days ?? [{ date: tl.date, events: tl.events.length }]).map((d) => (
            <option key={d.date} value={d.date}>
              {formatDayShort(d.date)}
              {d.play_seconds ? ` · ${t("{n} min", { n: deltaParts(d.play_seconds, "seconds").num.replace("+", "") })}` : ""}
            </option>
          ))}
        </select>
        <button class="icon-btn" aria-label={t("Next day")} disabled={!newer} onClick={() => newer && go({ date: newer.date })}><Icon name="chev_right" /></button>
      </div>

      {tab === "timeline" ? (
        tl.events.length === 0 ? (
          <div class="empty">{t("Nothing happened on this day.")}</div>
        ) : (
          <ol class="tl">
            {[...tl.events].sort((a, b) => b.at - a.at).map((e) => <EventRow key={`${e.kind}:${e.id}`} e={e} gameId={gameId} onOpen={setOpen} />)}
          </ol>
        )
      ) : tl.stats.length === 0 ? (
        <div class="empty">{t("No stats changed on this day.")}</div>
      ) : (
        <div class="stack">
          {tl.stats.map((s) => {
            const def = data.catalogue.stats.find((x) => x.id === s.id);
            const p = deltaParts(s.delta, s.unit);
            const name = ptEntry("stats", s.id, "title", s.title);
            return (
              <section class="card ornate delta" key={s.id} aria-label={name}>
                <div class="row" style={{ flexWrap: "nowrap", alignItems: "baseline" }}>
                  <h3 class="grow">{name}</h3>
                  <span class="delta-num">{p.num}{p.unit && <small> {p.unit}</small>}</span>
                </div>
                {s.daily_total && <div class="muted">{t("Total {n}", { n: s.value.toLocaleString(locale()) })}</div>}
                {s.breakdown && s.breakdown.length > 0 && (
                  <Breakdown rows={s.breakdown.map((r) => ({ ...r, label: pt(r.label) }))} unit={s.unit} delta groupTitles={def?.breakdown?.groups} />
                )}
                {s.tier && <TierProgress tier={s.tier} delta={s.delta} unit={s.unit} />}
              </section>
            );
          })}
        </div>
      )}

      {open?.shot && (
        <ShotViewer
          key={open.shot.id}
          gameId={gameId}
          shot={{ kind: "auto", taken_at: open.at, bytes: 0, ...open.shot }}
          caption={eventText(open, "title") ?? open.title}
          shareTags={shareTagsOf(data)}
          onClose={() => setOpen(null)}
          onDeleted={() => { setOpen(null); void load(true); }}
          onError={setError}
        />
      )}
    </div>
  );
}
