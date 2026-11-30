import { packUrl } from "../api";
import { achievementTotals, achievementViews } from "../catalogue";
import { formatDate } from "../format";
import { t } from "../i18n";
import { Icon } from "../icons";
import { communityLine, isRare } from "../community";
import type { Aggregate, GameData } from "../types";
import { Bar, CommunityNote, SpoilerToggle } from "../ui";

export function AchievementsTab({ data, gameId, spoilers, onSpoilers, agg }: { data: GameData; gameId: string; spoilers: boolean; onSpoilers: (v: boolean) => void; agg: Aggregate | null }) {
  const views = achievementViews(data.catalogue, data.state);
  const tot = achievementTotals(views);
  if (views.length === 0) return <div class="empty">{t("No achievements for this game.")}</div>;
  return (
    <div class="stack">
      <div class="card">
        <div class="row" style={{ marginBottom: "10px" }}>
          <b class="grow">{t("{done} of {total} unlocked", { done: tot.unlocked, total: tot.total })}</b>
          <span class="score">{tot.score}/{tot.scoreTotal} G</span>
        </div>
        <Bar value={tot.score} max={tot.scoreTotal || 1} />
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
                {a.hidden ? t("Secret achievement") : a.title || a.id}
                {(a.source === "runtime" || a.source === "mod") && <span class="badge">{t("Mod")}</span>}
                {a.secret && !a.hidden && <span class="badge">{t("Secret")}</span>}
                {isRare(pct) && <span class="badge">{t("Rare")}</span>}
              </div>
              {!a.hidden && a.description && <div class="muted small">{a.description}</div>}
              {pct !== undefined && <div class="muted small">{communityLine(pct)}</div>}
              {a.unlocked && a.at ? <div class="muted small">{t("Unlocked {when}", { when: formatDate(a.at) })}</div> : null}
            </div>
            {!a.hidden && (a.gamerscore ?? 0) > 0 && <span class="score">{a.gamerscore} G</span>}
          </div>
          );
        })}
      </div>
    </div>
  );
}
