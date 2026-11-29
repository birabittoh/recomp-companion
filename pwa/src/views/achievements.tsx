import { packUrl } from "../api";
import { achievementTotals, achievementViews } from "../catalogue";
import { formatDate } from "../format";
import { Icon } from "../icons";
import { communityLine, isRare } from "../community";
import type { Aggregate, GameData } from "../types";
import { Bar, CommunityNote, SpoilerToggle } from "../ui";

export function AchievementsTab({ data, gameId, spoilers, onSpoilers, agg }: { data: GameData; gameId: string; spoilers: boolean; onSpoilers: (v: boolean) => void; agg: Aggregate | null }) {
  const views = achievementViews(data.catalogue, data.state);
  const t = achievementTotals(views);
  if (views.length === 0) return <div class="empty">No achievements for this game.</div>;
  return (
    <div class="stack">
      <div class="card">
        <div class="row" style={{ marginBottom: "10px" }}>
          <b class="grow">{t.unlocked} of {t.total} unlocked</b>
          <span class="score">{t.score}/{t.scoreTotal} G</span>
        </div>
        <Bar value={t.score} max={t.scoreTotal || 1} />
      </div>
      {agg && !agg.available && <CommunityNote />}
      <div class="row"><SpoilerToggle on={spoilers} onChange={onSpoilers} /></div>
      <div class="list">
        {views.map((a) => {
          const pct = agg?.available ? agg.achievements?.[a.id] : undefined;
          return (
          <div class={`item${a.unlocked ? " done" : ""}${a.hidden ? " secret" : ""}`} key={a.id}>
            {a.icon && !a.hidden ? (
              <img class="ach-icon" src={packUrl(gameId, a.icon)} alt="" loading="lazy" />
            ) : (
              <span class="ach-icon"><Icon name="gem" style={{ width: "22px" }} /></span>
            )}
            <div class="body">
              <div class="title" style={a.unlocked ? { color: "var(--text)" } : undefined}>
                {a.hidden ? "Secret achievement" : a.title || a.id}
                {(a.source === "runtime" || a.source === "mod") && <span class="badge">Mod</span>}
                {a.secret && !a.hidden && <span class="badge">Secret</span>}
                {isRare(pct) && <span class="badge">Rare</span>}
              </div>
              {!a.hidden && a.description && <div class="muted small">{a.description}</div>}
              {pct !== undefined && <div class="muted small">{communityLine(pct)}</div>}
              {a.unlocked && a.at ? <div class="muted small">Unlocked {formatDate(a.at)}</div> : null}
            </div>
            {!a.hidden && (a.gamerscore ?? 0) > 0 && <span class="score">{a.gamerscore} G</span>}
          </div>
          );
        })}
      </div>
    </div>
  );
}
