import { useState } from "preact/hooks";
import { counter, groupMilestones, milestoneProgress, milestoneTitle, milestoneViews } from "../catalogue";
import type { MilestoneView } from "../catalogue";
import { communityLine } from "../community";
import type { Aggregate, GameData } from "../types";
import { Bar, Check, CommunityNote, SpoilerToggle } from "../ui";

type Filter = "all" | "left" | "done";

export function MilestoneItem({ m, mapHref, pct }: { m: MilestoneView; mapHref?: string; pct?: number }) {
  const c = counter(m);
  return (
    <div class={`item${m.done ? " done" : ""}${m.hidden ? " secret" : ""}`}>
      <span class="check">{m.done && <Check />}</span>
      <div class="body">
        <div class="title">{milestoneTitle(m)}{m.secret && !m.hidden && <span class="badge">Secret</span>}</div>
        {!m.hidden && m.description && <div class="muted small">{m.description}</div>}
        {pct !== undefined && <div class="muted small">{communityLine(pct)}</div>}
        {c && (
          <div style={{ marginTop: "8px" }}>
            <Bar value={m.done ? m.total! : m.progress} max={m.total!} />
          </div>
        )}
      </div>
      {c && <span class="counter">{c}</span>}
      {mapHref && !m.hidden && <a class="chip" style={{ minHeight: "32px", padding: "0 10px", fontSize: "0.8rem" }} href={mapHref}>Map</a>}
    </div>
  );
}

export function MilestonesTab({ data, gameId, spoilers, onSpoilers, agg }: { data: GameData; gameId: string; spoilers: boolean; onSpoilers: (v: boolean) => void; agg: Aggregate | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const views = milestoneViews(data.catalogue, data.state);
  const total = milestoneProgress(views);
  const shown = views.filter((v) => filter === "all" || (filter === "done" ? v.done : !v.done));
  const groups = groupMilestones(shown, data.catalogue);
  const doneIn = (id: string) => views.filter((v) => (v.category ?? "") === id);
  const mapOf = (m: MilestoneView) =>
    m.marker && data.pack?.maps?.some((x) => x.id === m.marker!.map_id)
      ? `/games/${encodeURIComponent(gameId)}/maps?map=${encodeURIComponent(m.marker.map_id ?? "")}&focus=${encodeURIComponent(m.id)}`
      : undefined;

  return (
    <div>
      <div class="chips" role="group" aria-label="Filter">
        {(["all", "left", "done"] as const).map((f) => (
          <button class="chip" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === "all" ? `All ${total.total}` : f === "left" ? `Left ${total.total - total.done}` : `Done ${total.done}`}
          </button>
        ))}
        <SpoilerToggle on={spoilers} onChange={onSpoilers} />
      </div>
      {agg && !agg.available && <CommunityNote />}
      {groups.length === 0 && <div class="empty">Nothing here.</div>}
      {groups.map((g) => {
        const all = g.id === "_other" ? views.filter((v) => !data.catalogue.categories.some((c) => c.id === v.category)) : doneIn(g.id);
        const done = all.filter((v) => v.done).length;
        return (
          <details class="group" open key={g.id}>
            <summary>
              {g.title}
              <span class="counter">{done}/{all.length}</span>
            </summary>
            <div class="list">
              {g.items.map((m) => (
                <MilestoneItem m={m} key={m.id} mapHref={mapOf(m)} pct={agg?.available ? agg.milestones?.[m.id] : undefined} />
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
