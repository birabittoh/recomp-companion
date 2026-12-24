import { useMemo, useState } from "preact/hooks";
import { packUrl } from "../api";
import { flagReader } from "../flags";
import { t } from "../i18n";
import { linkHref } from "../pages";
import type { ChecklistEntry, ChecklistPage, GameData } from "../types";
import { Check, useFlash } from "../ui";

type Filter = "all" | "left" | "partial" | "done";
/** left: no reward collected (or unknown); partial: some; done: all. */
export type Progress = "left" | "partial" | "done";
/** none: no held item earns anything; some: one earns a reward; best: one earns the best. */
export type Standing = "none" | "some" | "best";

type Held = (milestone: string) => boolean | undefined;
type Flag = (n: number) => boolean | undefined;

/** How the held items do against the rewards still to collect; undefined
 *  while the game has not reported them or when nothing is left. */
export function standing(e: ChecklistEntry, held: Held, flag: Flag = () => undefined): Standing | undefined {
  const open = e.rewards.filter((r) => typeof r.flag !== "number" || flag(r.flag) !== true);
  if (!open.length) return undefined;
  const best = Math.min(...open.map((r) => r.tier));
  let known = false;
  let some = false;
  for (const r of open)
    for (const id of r.items) {
      const h = held(id);
      if (h === undefined) continue;
      known = true;
      if (h && r.tier === best) return "best";
      if (h) some = true;
    }
  return known ? (some ? "some" : "none") : undefined;
}

/** Every reward collected; undefined when a reward flag is unknown. */
export function entryDone(e: ChecklistEntry, flag: Flag): boolean | undefined {
  const flags = e.rewards.flatMap((r) => (typeof r.flag === "number" ? [r.flag] : []));
  if (!flags.length) return undefined;
  const got = flags.map(flag);
  return got.includes(undefined) ? undefined : got.every(Boolean);
}

/** How many rewards are collected, counting unknown flags as not collected. */
export function entryProgress(e: ChecklistEntry, flag: Flag): Progress {
  const got = e.rewards.flatMap((r) => (typeof r.flag === "number" ? [flag(r.flag)] : []));
  const n = got.filter(Boolean).length;
  return n && n === got.length ? "done" : n ? "partial" : "left";
}

const STANDING_TEXT: Record<Standing, () => string> = {
  none: () => t("You hold nothing that earns a reward here"),
  some: () => t("You hold something that earns a reward here"),
  best: () => t("You hold what earns the best reward here"),
};

function Dot({ s }: { s: Standing }) {
  return <span class={`standing s-${s}`} role="img" aria-label={STANDING_TEXT[s]()} title={STANDING_TEXT[s]()} />;
}

function Rewards({ data, e, ch, flag, held, titleOf, gameId, pieceHref }: { data: GameData; e: ChecklistEntry; ch: ChecklistPage; flag: Flag; held: Held; titleOf: (id: string) => string; gameId: string; pieceHref: (id: string) => string | undefined }) {
  const rewards = [...e.rewards].sort((a, b) => a.tier - b.tier);
  return (
    <div class="rewards">
      {rewards.map((r, i) => {
        const got = typeof r.flag === "number" ? flag(r.flag) : undefined;
        return (
          <div class={`reward${got ? " done" : ""}`} key={i}>
            <div class="row">
              <span class="check small">{got && <Check />}</span>
              {(() => {
                const href = r.link && linkHref(data, gameId, r.link);
                const body = (
                  <>
                    {r.icon && <img class="item-icon" src={packUrl(gameId, r.icon)} alt="" width={24} height={24} loading="lazy" />}{" "}
                    {r.milestone ? titleOf(r.milestone) : r.title}
                  </>
                );
                return (
                  <span class="grow">
                    {href ? <a class="equip-link" href={href}>{body}</a> : body}
                  </span>
                );
              })()}
            </div>
            {r.instead && <div class="muted small">{t("{name} if you already have it", { name: r.instead })}</div>}
            {r.items.length > 0 && (
              <div class="held-items" aria-label={ch.items_title ?? t("Earned with")}>
                {r.items.map((id) => {
                  const h = held(id);
                  const href = pieceHref(id);
                  const cls = `held${h === false ? " missing" : ""}`;
                  const text = ch.labels?.[id] ?? titleOf(id);
                  return href ? (
                    <a key={id} class={cls} href={href} title={titleOf(id)}>
                      {text}
                    </a>
                  ) : (
                    <span key={id} class={cls} title={titleOf(id)}>
                      {text}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ChecklistView({ data, gameId, page: ch, spoilers, focus }: { data: GameData; gameId: string; page: ChecklistPage; spoilers: boolean; focus?: string | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const flash = useFlash(focus);
  const flag = useMemo(() => flagReader(data.state.flags), [data.state.flags]);
  const titles = useMemo(() => new Map(data.catalogue.milestones.map((m) => [m.id, m.title || m.id])), [data.catalogue.milestones]);
  if (!ch.entries.length) return <div class="empty">{t("Nothing here.")}</div>;
  const held: Held = (id) => (ch.held && typeof ch.held[id] === "number" ? flag(ch.held[id]) : undefined);
  const titleOf = (id: string) => titles.get(id) ?? id;
  const maps = new Set((data.pack?.maps ?? []).map((m) => m.id));
  const rows = ch.entries.map((e) => ({ e, done: entryDone(e, flag), p: entryProgress(e, flag), s: spoilers ? standing(e, held, flag) : undefined }));
  const shown = rows.filter((r) => filter === "all" || r.p === filter || r.e.id === flash);
  const count = (p: Progress) => rows.filter((r) => r.p === p).length;
  const label: Record<Filter, () => string> = {
    all: () => t("All {n}", { n: rows.length }),
    left: () => t("Left {n}", { n: count("left") }),
    partial: () => t("Partial {n}", { n: count("partial") }),
    done: () => t("Done {n}", { n: count("done") }),
  };
  const base = `/games/${encodeURIComponent(gameId)}`;
  const cats = new Map(data.catalogue.milestones.map((m) => [m.id, m.category]));
  const pieceHref = (id: string) => {
    if (!cats.has(id)) return undefined;
    const cat = cats.get(id);
    return `${base}/goals?${cat ? `category=${encodeURIComponent(cat)}&` : ""}focus=${encodeURIComponent(id)}`;
  };

  return (
    <div>
      {ch.description && <p class="muted small" style={{ margin: "4px 4px 8px" }}>{ch.description}</p>}
      <div class="chips" role="group" aria-label={t("Filter")} data-progress>
        {(["all", "left", "partial", "done"] as const).map((f) => (
          <button class="chip" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {label[f]()}
          </button>
        ))}
      </div>
      {spoilers && (
        <div class="legend muted small" data-progress>
          {(["best", "some", "none"] as const).map((s) => (
            <span key={s}>
              <Dot s={s} /> {STANDING_TEXT[s]()}
            </span>
          ))}
        </div>
      )}
      {shown.length === 0 && <div class="empty">{t("Nothing here.")}</div>}
      <div class="list">
        {shown.map(({ e, done, s }) => {
          const mk = e.markers?.find((m) => m.map_id && maps.has(m.map_id));
          return (
            <div class={`item${done ? " done" : ""}${flash === e.id ? " flash" : ""}`} data-focus={e.id} key={e.id}>
              <span class={`check${s && !done ? ` s-${s}` : ""}`} {...(s && !done ? { role: "img", "aria-label": STANDING_TEXT[s](), title: STANDING_TEXT[s]() } : {})}>
                {done && <Check />}
              </span>
              <div class="body">
                <div class="title">
                  {e.title}
                </div>
                {e.subtitle && <div class="muted small">{e.subtitle}</div>}
                {spoilers && <Rewards data={data} e={e} ch={ch} flag={flag} held={held} titleOf={titleOf} gameId={gameId} pieceHref={pieceHref} />}
              </div>
              {mk && (
                <a class="chip" style={{ minHeight: "32px", padding: "0 10px", fontSize: "0.8rem" }} href={`${base}/map?map=${encodeURIComponent(mk.map_id!)}&focus=${encodeURIComponent(e.id)}`}>
                  {t("Map")}
                </a>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
