import { achievementViews } from "../catalogue";
import { communityLine } from "../community";
import { t } from "../i18n";
import type { Aggregate, GameData } from "../types";
import { CommunityNote, Spinner } from "../ui";
import { CommunityTotals } from "./stats";

export function CommunityView({ data, agg }: { data: GameData; agg: Aggregate | null }) {
  if (!agg) return <Spinner />;
  if (!agg.available) {
    return (
      <div class="card center" style={{ marginTop: "12px" }}>
        <h2>{t("Community")}</h2>
        <CommunityNote />
      </div>
    );
  }
  const rarest = achievementViews(data.catalogue, data.state)
    .filter((a) => !a.hidden && agg.achievements?.[a.id] !== undefined)
    .sort((a, b) => agg.achievements![a.id] - agg.achievements![b.id])
    .slice(0, 5);
  return (
    <div>
      <div class="card" style={{ marginTop: "12px" }}>
        <div class="big">{agg.players}</div>
        <div class="muted small">{t("players share their progress")}</div>
      </div>
      <CommunityTotals data={data} agg={agg} />
      {rarest.length > 0 && (
        <>
          <h2 class="section-title">{t("Rarest achievements")}</h2>
          <div class="list">
            {rarest.map((a) => (
              <div class={`item${a.unlocked ? " done" : ""}`} key={a.id}>
                <div class="body">
                  <div class="title" style={{ color: "var(--text)" }}>{a.title || a.id}</div>
                  <div class="muted small">{communityLine(agg.achievements![a.id])}{a.unlocked ? ` · ${t("you have it")}` : ""}</div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
