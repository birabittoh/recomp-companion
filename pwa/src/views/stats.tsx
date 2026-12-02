import { Breakdown, TierProgress } from "../breakdown-ui";
import { breakdownRows, statTotal, tierOf } from "../breakdown";
import { groupStats } from "../catalogue";
import { bandText, statBar } from "../community";
import { formatStat } from "../format";
import { flagReader } from "../flags";
import { heldIds, isDone, possession } from "../items";
import { pagesOf } from "../pages";
import { pt } from "../packstrings";
import { packUrl } from "../api";
import { t } from "../i18n";
import { useCast } from "../known";
import type { Aggregate, ChecklistPage, GameData, ItemsPage, Stat } from "../types";
import { CommunityNote } from "../ui";

const verdict = (v: "below" | "typical" | "above") =>
  ({ below: t("Below the typical range"), typical: t("In the typical range"), above: t("Above the typical range") })[v];
const TOTAL_UNITS = ["seconds", "count", "distance", "currency"];

function Versus({ value, stat, agg }: { value: number | undefined; stat: Stat; agg: Aggregate }) {
  const d = agg.stats?.[stat.id];
  if (!d || value === undefined) return null;
  const b = statBar(value, d);
  if (!b) return null;
  const pos = (v: number) => `${(v * 100).toFixed(1)}%`;
  return (
    <div style={{ marginTop: "10px" }} data-testid={`vs-${stat.id}`}>
      <div class="vs" role="img" aria-label={`${verdict(b.verdict)}. ${bandText(d, stat.unit)}`}>
        <i class="band" style={{ left: pos(b.band[0]), width: pos(b.band[1] - b.band[0]) }} />
        <i class="med" style={{ left: pos(b.median) }} />
        <i class="you" style={{ left: pos(b.you) }} />
      </div>
      <div class="muted small" style={{ marginTop: "4px" }}>{verdict(b.verdict)}</div>
      <div class="muted small">{bandText(d, stat.unit)}</div>
    </div>
  );
}

export function CommunityTotals({ data, agg }: { data: GameData; agg: Aggregate }) {
  const totals = data.catalogue.stats.filter((s) => TOTAL_UNITS.includes(s.unit ?? "") && agg.stats?.[s.id]).slice(0, 4);
  if (!agg.available || totals.length === 0) return null;
  return (
    <section class="card" style={{ marginTop: "12px" }} aria-label={t("Community totals")}>
      <div class="muted small">{t("All {n} players together", { n: agg.players ?? 0 })}</div>
      <div class="grid2" style={{ marginTop: "8px" }}>
        {totals.map((s) => (
          <div key={s.id}>
            <div class="big">{formatStat(agg.stats![s.id].sum, s.unit)}</div>
            <div class="muted small">{s.title}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export interface Collected {
  done: number;
  total: number;
}

/** Rewards of a checklist page whose flag is set, of those with a flag; undefined while the game has sent no flags. */
export function rewardsCollected(data: GameData, page: ChecklistPage): Collected | undefined {
  const flag = flagReader(data.state.flags);
  const flags = page.entries.flatMap((e) => e.rewards.flatMap((r) => (typeof r.flag === "number" ? [r.flag] : [])));
  if (!flags.length) return undefined;
  const got = flags.map(flag);
  return got.every((g) => g === undefined) ? undefined : { done: got.filter(Boolean).length, total: flags.length };
}

/** Items of an items page ever held, of every entry; undefined while the game reports no inventory. */
export function itemsFound(data: GameData, page: ItemsPage): Collected | undefined {
  const held = heldIds(data.state);
  if (!page.entries.length || !held) return undefined;
  const seen = data.state.inventory_seen;
  return { done: page.entries.filter((e) => isDone(possession(e.id, held, seen))).length, total: page.entries.length };
}

function CollectionStats({ data, gameId }: { data: GameData; gameId: string }) {
  const rows = [
    ...pagesOf(data).flatMap((p) =>
      p.collection && (p.type === "checklist" || p.type === "items")
        ? [{ id: p.id, title: pt(p.collection.title), c: p.type === "checklist" ? rewardsCollected(data, p) : itemsFound(data, p), icon: p.collection.icon }]
        : [],
    ),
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

export function StatsTab({ data, gameId, spoilers, agg }: { data: GameData; gameId: string; spoilers: boolean; agg?: Aggregate | null }) {
  const cast = useCast(data, gameId, spoilers);
  const who = (s: { character?: string }) => (s.character ? cast.state(s.character) : "in");
  const all = groupStats(data.catalogue);
  const groups = all.map((g) => ({ ...g, items: g.items.filter((s) => who(s) !== "hidden") })).filter((g) => g.items.length);
  if (all.length === 0) return <div class="empty">{t("This game has not reported any stats yet.")}</div>;
  const ok = !!agg?.available;
  return (
    <div>
      {agg && !agg.available && <CommunityNote />}
      {ok && <CommunityTotals data={data} agg={agg!} />}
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
                {ok && <Versus value={statTotal(data.state.stats?.[s.id])} stat={s} agg={agg!} />}
              </div>
            ))}
          </div>
        </section>
      ))}
      <CollectionStats data={data} gameId={gameId} />
    </div>
  );
}
