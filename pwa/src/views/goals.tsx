import { t } from "../i18n";
import { navigate } from "../router";
import type { Aggregate, GameData } from "../types";
import { MilestonesTab } from "./milestones";
import { TimelineView } from "./timeline";

type Tab = "recent" | "all";

/**
 * The Goals page. A pack with `goals_recent` gets two tabs: Recent first, the daily progress
 * timeline (goals reached that day with their auto screenshots), then the goal list. A category or
 * a focused goal opens the list; a guest has no history, so only the list.
 */
export function GoalsView({ data, gameId, params, spoilers, agg, online }: {
  data: GameData; gameId: string; params: URLSearchParams; spoilers: boolean; agg?: Aggregate | null; online?: boolean }) {
  const category = params.get("category");
  const focus = params.get("focus");
  const list = <MilestonesTab data={data} gameId={gameId} spoilers={spoilers} agg={agg} category={category} focus={focus} />;
  if (!data.pack?.goals_recent || data.guest) return list;
  const asked = params.get("show");
  const tab: Tab = asked === "recent" || asked === "all" ? asked : category || focus ? "all" : "recent";
  const base = `/games/${encodeURIComponent(gameId)}/goals`;
  const go = (k: Tab) => {
    const q = new URLSearchParams({ show: k });
    if (k === "all" && category) q.set("category", category);
    navigate(`${base}?${q}`, true);
  };
  return (
    <div>
      <div class="daily-tabs" role="tablist">
        {(["recent", "all"] as const).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => go(k)}>
            {k === "recent" ? t("Recent") : t("All goals")}
          </button>
        ))}
      </div>
      {tab === "recent" ? (
        <TimelineView gameId={gameId} data={data} params={params} online={online} base={base} keep={{ show: "recent" }} eventsOnly />
      ) : (
        <div style={{ marginTop: "12px" }}>{list}</div>
      )}
    </div>
  );
}
