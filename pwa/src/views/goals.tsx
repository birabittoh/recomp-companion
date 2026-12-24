import { extension } from "../ext";
import { t } from "../i18n";
import { navigate } from "../router";
import { milestoneViews } from "../catalogue";
import { GOALS, hasNew, seenReady } from "../seen";
import { useRef } from "preact/hooks";
import type { Aggregate, GameData } from "../types";
import { MilestonesTab } from "./milestones";
import { TimelineView } from "./timeline";

type Tab = "recent" | "all";

interface Props { data: GameData; gameId: string; params: URLSearchParams; spoilers: boolean; agg?: Aggregate | null; online?: boolean }

/** The Goals page: what the game's extension puts at its top, then the goals. */
export function GoalsView(props: Props) {
  return (
    <>
      {extension.goalsTop && <extension.goalsTop data={props.data} gameId={props.gameId} spoilers={props.spoilers} />}
      <GoalTabs {...props} />
    </>
  );
}

/**
 * The goals. A pack with `goals_recent` gets two tabs: Recent first, the daily progress
 * timeline (goals reached that day with their auto screenshots), then the goal list. A category or
 * a focused goal opens the list; a guest has no history, so only the list.
 */
function GoalTabs({ data, gameId, params, spoilers, agg, online }: Props) {
  const category = params.get("category");
  const focus = params.get("focus");
  // Opened with new progress in the list, the page starts on it (decided once the record is in).
  const opened = useRef<Tab | null>(null);
  const list = <MilestonesTab data={data} gameId={gameId} spoilers={spoilers} agg={agg} category={category} focus={focus} />;
  if (!data.pack?.goals_recent || data.guest) return list;
  const asked = params.get("show");
  const base = `/games/${encodeURIComponent(gameId)}/goals`;
  const views = milestoneViews(data.catalogue, data.state);
  const isNew = hasNew(GOALS, category ? views.filter((m) => m.category === category) : views);
  if (!opened.current && seenReady()) opened.current = isNew ? "all" : "recent";
  const tab: Tab = asked === "recent" || asked === "all" ? asked : category || focus ? "all" : opened.current ?? "recent";
  // The list holds the new progress: its tab says so until it is opened.
  const listNew = tab === "recent" && isNew;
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
            {k === "all" && listNew && <span class="new-dot inline" role="img" aria-label={t("New progress")} />}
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
