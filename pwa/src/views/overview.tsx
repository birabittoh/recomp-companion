import { achievementTotals, achievementViews, milestoneViews, milestoneTitle, overall } from "../catalogue";
import { formatDate, formatStat } from "../format";
import type { GameData } from "../types";
import { Bar, Ring } from "../ui";

export function Overview({ data, gameId }: { data: GameData; gameId: string }) {
  const base = `/games/${encodeURIComponent(gameId)}`;
  const { catalogue: cat, state } = data;
  const prog = overall(data);
  const mv = milestoneViews(cat, state);
  const av = achievementViews(cat, state);
  const at = achievementTotals(av);
  const time = cat.stats.find((s) => s.unit === "seconds");
  const recent = [
    ...mv.filter((m) => m.done && m.at).map((m) => ({ at: m.at!, title: milestoneTitle(m), kind: "Milestone" })),
    ...av.filter((a) => a.unlocked && a.at).map((a) => ({ at: a.at!, title: a.title || a.id, kind: "Achievement" })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
  const loc = state.location;
  const map = loc && data.pack?.maps?.find((m) => m.id === loc.map_id);

  return (
    <div class="stack">
      <div class="card hero">
        <Ring percent={prog.percent} label="complete" />
        <div class="meta">
          <div>
            <div class="big">{prog.done}/{prog.total}</div>
            <div class="muted small">milestones done</div>
          </div>
          {time && state.stats?.[time.id] !== undefined && (
            <div>
              <div class="big">{formatStat(state.stats[time.id], time.unit)}</div>
              <div class="muted small">{time.title.toLowerCase()}</div>
            </div>
          )}
        </div>
      </div>

      {loc && !map && loc.label && (
        <div class="card"><span class="muted small">Currently at</span> <b>{loc.label}</b></div>
      )}
      {loc && map && (
        <a class="card row" style={{ flexWrap: "nowrap" }} href={`${base}/maps?map=${encodeURIComponent(loc.map_id)}&locate=1`}>
          <div class="grow">
            <div class="muted small">You are here</div>
            <b>{loc.label || map.title || loc.map_id}</b>
          </div>
          <span class="muted">View map</span>
        </a>
      )}

      {at.total > 0 && (
        <a class="card" href={`${base}/achievements`}>
          <div class="row" style={{ marginBottom: "10px" }}>
            <b class="grow">Achievements</b>
            <span class="score">{at.score}/{at.scoreTotal} G</span>
          </div>
          <Bar value={at.unlocked} max={at.total} />
          <div class="muted small" style={{ marginTop: "8px" }}>{at.unlocked} of {at.total} unlocked</div>
        </a>
      )}

      {recent.length > 0 && (
        <>
          <h2 class="section-title" style={{ marginBottom: 0 }}>Recently</h2>
          <div class="list">
            {recent.map((r) => (
              <div class="item done" key={r.kind + r.title + r.at}>
                <div class="body">
                  <div class="title" style={{ color: "var(--text)" }}>{r.title}</div>
                  <div class="muted small">{r.kind} · {formatDate(r.at)}</div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
