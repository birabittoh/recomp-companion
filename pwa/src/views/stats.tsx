import { groupStats } from "../catalogue";
import { formatStat } from "../format";
import type { GameData } from "../types";

export function StatsTab({ data }: { data: GameData }) {
  const groups = groupStats(data.catalogue);
  if (groups.length === 0) return <div class="empty">This game has not reported any stats yet.</div>;
  return (
    <div>
      {groups.map((g) => (
        <section key={g.id}>
          <h2 class="section-title">{g.title}</h2>
          <div class="grid2">
            {g.items.map((s) => (
              <div class="card stat" key={s.id}>
                <div class="muted small">{s.title}</div>
                <div class="v">{formatStat(data.state.stats?.[s.id], s.unit)}</div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
