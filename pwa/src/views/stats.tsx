import { Breakdown, TierProgress } from "../breakdown-ui";
import { breakdownRows, statTotal, tierOf } from "../breakdown";
import { groupStats } from "../catalogue";
import { formatStat } from "../format";
import { flagReader } from "../flags";
import { heldIds, isDone, possession } from "../equipment";
import { packUrl } from "../api";
import { t } from "../i18n";
import { useCast } from "../known";
import type { GameData } from "../types";
import { SpoilerToggle } from "../ui";

export interface Collected {
  done: number;
  total: number;
}

/** Session rewards whose flag is set, of those with a flag; undefined while the game has sent no flags. */
export function sessionRewards(data: GameData): Collected | undefined {
  const flag = flagReader(data.state.flags);
  const flags = (data.pack?.challenges?.entries ?? []).flatMap((e) => e.rewards.flatMap((r) => (typeof r.flag === "number" ? [r.flag] : [])));
  if (!flags.length) return undefined;
  const got = flags.map(flag);
  return got.every((g) => g === undefined) ? undefined : { done: got.filter(Boolean).length, total: flags.length };
}

/** Equipment ever held, of every entry; undefined while the game reports no inventory. */
export function equipmentFound(data: GameData): Collected | undefined {
  const entries = data.pack?.equipment?.entries ?? [];
  const held = heldIds(data.state);
  if (!entries.length || !held) return undefined;
  const seen = data.state.inventory_seen;
  return { done: entries.filter((e) => isDone(possession(e.id, held, seen))).length, total: entries.length };
}

function CollectionStats({ data, gameId }: { data: GameData; gameId: string }) {
  const icons = data.pack?.collection ?? {};
  const rows = [
    { id: "session_rewards", title: t("Session rewards collected"), c: sessionRewards(data), icon: icons.session_rewards },
    { id: "equipment_found", title: t("Equipment found"), c: equipmentFound(data), icon: icons.equipment_found },
    ...data.catalogue.stats
      .filter((s) => s.collection)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((s) => {
        const v = statTotal(data.state.stats?.[s.id]);
        return { id: s.id, title: s.title, c: v === undefined ? undefined : { done: v, total: s.total ?? 0 }, icon: s.icon };
      }),
  ].filter((r) => r.c);
  if (rows.length === 0) return null;
  return (
    <section>
      <h2 class="section-title">{t("Collection")}</h2>
      <div class="grid2">
        {rows.map((r) => (
          <div class="card stat" key={r.id} data-testid={`collected-${r.id}`}>
            <div class="stat-head">
              {r.icon && <img class="stat-icon" src={packUrl(gameId, r.icon)} alt="" loading="lazy" />}
              <div>
                <div class="muted small">{r.title}</div>
                <div class="v">{r.c!.total ? `${r.c!.done} / ${r.c!.total}` : r.c!.done}</div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function StatsTab({ data, gameId, spoilers, onSpoilers }: { data: GameData; gameId: string; spoilers: boolean; onSpoilers: (v: boolean) => void }) {
  const cast = useCast(data, gameId, spoilers);
  const who = (s: { character?: string }) => (s.character ? cast.state(s.character) : "in");
  const all = groupStats(data.catalogue);
  const hides = all.some((g) => g.items.some((s) => s.character && cast.state(s.character) === "hidden"));
  const groups = all.map((g) => ({ ...g, items: g.items.filter((s) => who(s) !== "hidden") })).filter((g) => g.items.length);
  if (all.length === 0) return <div class="empty">{t("This game has not reported any stats yet.")}</div>;
  return (
    <div>
      {(hides || (spoilers && all.some((g) => g.items.some((s) => s.character)))) && (
        <div class="chips">
          <SpoilerToggle on={spoilers} onChange={onSpoilers} />
        </div>
      )}
      {groups.map((g) => (
        <section key={g.id}>
          <h2 class="section-title">{g.title}</h2>
          <div class="grid2">
            {g.items.map((s) => (
              <div class={`card stat${s.breakdown ? " wide" : ""}${who(s) === "out" ? " out" : ""}`} key={s.id}>
                <div class="stat-head">
                  {s.icon && <img class="stat-icon" src={packUrl(gameId, s.icon)} alt="" loading="lazy" />}
                  <div>
                    <div class="muted small">{s.title}</div>
                    <div class="v">{formatStat(statTotal(data.state.stats?.[s.id]), s.unit)}</div>
                  </div>
                </div>
                {s.breakdown && (
                  <Breakdown
                    rows={breakdownRows(data.state.stats?.[s.id], s, data.catalogue.labels ?? data.pack?.labels)}
                    unit={s.unit}
                    groupTitles={s.breakdown.groups}
                  />
                )}
                {s.tiers && statTotal(data.state.stats?.[s.id]) !== undefined && (
                  <TierProgress tier={tierOf(s.tiers, statTotal(data.state.stats?.[s.id])!)!} unit={s.unit} />
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
      <CollectionStats data={data} gameId={gameId} />
    </div>
  );
}
