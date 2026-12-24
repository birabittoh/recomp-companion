import { useState } from "preact/hooks";
import { counted, counter, goalTarget, groupMilestones, milestoneMarkers, milestoneProgress, milestoneTitle, milestoneViews } from "../catalogue";
import type { MilestoneView } from "../catalogue";
import { communityLine } from "../community";
import { t } from "../i18n";
import type { Aggregate, GameData } from "../types";
import { packUrl } from "../api";
import { linkHref } from "../pages";
import { Bar, Check, CommunityNote, useFlash } from "../ui";
import { GOALS, useSeen, useTour } from "../seen";

type Filter = "all" | "left" | "done";

const chipStyle = { minHeight: "32px", padding: "0 10px", fontSize: "0.8rem" };

export function MilestoneItem({ m, data, gameId, spoilers, mapHref, pct, flash, fresh, glow, passed }: {
  m: MilestoneView; data: GameData; gameId: string; spoilers?: boolean; mapHref?: string; pct?: number; flash?: boolean; fresh?: boolean; glow?: boolean;
  /** Its new progress was just shown: the dot fades out. */
  passed?: boolean }) {
  const c = counter(m);
  return (
    <div class={`item${m.done ? " done" : ""}${m.hidden ? " secret" : ""}${flash ? " flash" : ""}${fresh ? " fresh" : ""}${glow ? " glow" : ""}`} data-focus={m.id}>
      {fresh && <span class={`new-dot${passed ? " out" : ""}`} role="img" aria-label={passed ? undefined : t("New progress")} aria-hidden={passed || undefined} />}
      <span class="check">{m.done && <Check />}</span>
      <div class="body">
        <div class="title">{milestoneTitle(m)}{m.secret && !m.hidden && <span class="badge">{t("Secret")}</span>}</div>
        {!m.hidden && m.description && <div class="muted small">{m.description}</div>}
        {spoilers && !m.hidden && m.image && <img class="milestone-image" src={packUrl(gameId, m.image)} alt="" loading="lazy" />}
        {pct !== undefined && <div class="muted small">{communityLine(pct)}</div>}
        {c && !m.per_day && (
          <div style={{ marginTop: "8px" }} data-progress>
            <Bar value={m.done ? goalTarget(m)! : m.progress} max={goalTarget(m)!} />
          </div>
        )}
        {m.steps && !m.hidden && (
          <div class="steps" data-progress>
            {m.steps.map((s) => {
              const got = m.done || m.progress >= s;
              return <span key={s} class={`step${got ? " done" : ""}`} aria-label={got ? t("{n}, reached", { n: s }) : String(s)}>{s}</span>;
            })}
          </div>
        )}
      </div>
      {c && <span class="counter" data-progress>{c}</span>}
      {m.link && !m.hidden && (
        <a class="chip" data-page-link={m.link.page} href={linkHref(data, gameId, m.link)}>
          {t("Details")}
        </a>
      )}
      {mapHref && !m.hidden && <a class="chip" style={chipStyle} href={mapHref}>{t("Map")}</a>}
    </div>
  );
}

export function MilestonesTab({ data, gameId, spoilers, agg, category, focus }: {
  category?: string | null; focus?: string | null; data: GameData; gameId: string; spoilers: boolean; agg?: Aggregate | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const flash = useFlash(focus);
  const views = milestoneViews(data.catalogue, data.state);
  const scoped = category ? views.filter((v) => v.category === category) : views;
  const seen = useSeen(GOALS, scoped);
  const total = milestoneProgress(scoped);
  const catTitle = category ? data.catalogue.categories.find((c) => c.id === category)?.title ?? category : "";
  const shown = scoped.filter((v) => filter === "all" || (filter === "done" ? v.done : !v.done));
  const groups = groupMilestones(shown, data.catalogue);
  // The goals that moved on, in the list's order: each comes into view and glows in turn.
  const tour = useTour(seen.ready ? groupMilestones(scoped, data.catalogue).flatMap((g) => g.items).filter(seen.fresh).map((m) => m.id) : null);
  const doneIn = (id: string) => views.filter((v) => (v.category ?? "") === id);
  const mapOf = (m: MilestoneView) => {
    const k = milestoneMarkers(m).find((x) => data.pack?.maps?.some((y) => y.id === x.map_id));
    return k ? `/games/${encodeURIComponent(gameId)}/map?map=${encodeURIComponent(k.map_id ?? "")}&focus=${encodeURIComponent(m.id)}` : undefined;
  };

  return (
    <div>
      {category && (
        <div class="row" style={{ margin: "4px 4px 0" }}>
          <span class="muted small grow">{t("Showing {name}", { name: catTitle })}</span>
          <a class="chip" href={`/games/${encodeURIComponent(gameId)}/goals`}>{t("Show all")}</a>
        </div>
      )}
      <div class="chips" role="group" aria-label={t("Filter")} data-progress>
        {(["all", "left", "done"] as const).map((f) => (
          <button class="chip" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "all" ? t("All {n}", { n: total.total }) : f === "left" ? t("Left {n}", { n: total.total - total.done }) : t("Done {n}", { n: total.done })}
          </button>
        ))}
      </div>
      {agg && !agg.available && <CommunityNote />}
      {groups.length === 0 && <div class="empty">{t("Nothing here.")}</div>}
      {groups.map((g) => {
        const all = g.id === "_other" ? views.filter((v) => !data.catalogue.categories.some((c) => c.id === v.category)) : doneIn(g.id);
        const goals = all.filter(counted);
        const done = goals.filter((v) => v.done).length;
        return (
          <details class="group" open key={g.id}>
            <summary>
              {g.title}
              <span class="counter" data-progress>{done}/{goals.length}</span>
            </summary>
            <div class="list">
              {g.items.map((m) => (
                <MilestoneItem m={m} data={data} gameId={gameId} spoilers={spoilers} key={m.id} flash={flash === m.id} fresh={seen.fresh(m)} passed={tour.passed.has(m.id)} glow={tour.glow === m.id} mapHref={mapOf(m)} pct={agg?.available ? agg.milestones?.[m.id] : undefined} />
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
