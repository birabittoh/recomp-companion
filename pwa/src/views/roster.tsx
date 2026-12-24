import { useMemo, useState } from "preact/hooks";
import { packUrl } from "../api";
import { curveOf } from "../levels";
import { milestoneMarkers, milestoneViews } from "../catalogue";
import { heldIds, isDone, possession, usableBy } from "../items";
import { locale, t } from "../i18n";
import { useCast } from "../known";
import { pageById, pageHref, pageTitle } from "../pages";
import { type Member, memberFor, mergeRoster, rosterMembers } from "../roster";
import { useRosterAsk } from "../rosterask";
import { pt } from "../packstrings";
import type { Ability, AbilityKind, GameData, Gauge, RosterCharacter, RosterPage } from "../types";
import { Bar, Check } from "../ui";
import { ItemIcon, Tick } from "./items";
import { LevelGraph, Shape } from "./levelgraph";
import { MilestoneItem } from "./milestones";

const num = (n: number): string => new Intl.NumberFormat(locale()).format(n);

function Pic({ gameId, rel, cls, size }: { gameId: string; rel: string; cls: string; size?: number }) {
  const [bad, setBad] = useState(false);
  if (bad) return null;
  return <img class={cls} src={packUrl(gameId, rel)} alt="" width={size} height={size} loading="lazy" draggable={false} onError={() => setBad(true)} />;
}

/** A gauge the page declares: with colours, one gradient over the whole track that the fill reveals from the left. */
export function GaugeBar({ g, value, max }: { g: Gauge; value: number; max: number }) {
  if (!g.colors?.length) return <Bar value={value} max={max} />;
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const bg = g.colors.length === 1 ? g.colors[0] : `linear-gradient(90deg, ${g.colors.join(", ")})`;
  return (
    <div class="bar gauge" role="progressbar" aria-label={pt(g.label)} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <i style={{ width: `${pct}%`, backgroundImage: g.colors.length === 1 ? undefined : bg, backgroundColor: g.colors.length === 1 ? bg : undefined, backgroundSize: `${pct > 0 ? 10000 / pct : 100}% 100%` }} />
    </div>
  );
}

/** Every gauge the member's answer has numbers for. */
function Gauges({ page, m, compact = false }: { page: RosterPage; m: Member; compact?: boolean }) {
  const shown = (page.gauges ?? []).filter((g) => m.values[g.value] !== undefined && m.values[g.max]);
  return (
    <>
      {shown.map((g) => (
        <div key={g.value}>
          {!compact && <span class="counter small">{t("{value}/{max} {label}", { value: m.values[g.value], max: m.values[g.max], label: pt(g.label) })}</span>}
          <GaugeBar g={g} value={m.values[g.value]} max={m.values[g.max]} />
        </div>
      ))}
    </>
  );
}

/** The answer's members: live when the game answered, else the last one this browser saw. */
function useMembers(gameId: string, page: RosterPage, online: boolean) {
  const ask = useRosterAsk(gameId, page.request, online);
  const liveMembers = rosterMembers(ask.live);
  const members = liveMembers ?? rosterMembers(ask.cached);
  return { ask, members, isLive: !!liveMembers };
}

/** The member's name in the selected language when the page knows the character. */
const displayName = (m: Member, characters: RosterCharacter[]): string => {
  const id = m.id?.toLowerCase();
  const c = id ? characters.find((x) => x.id === id) : undefined;
  return c ? pt(c.name) : m.name;
};

/** The running game's answer as a card: one row per member, as the overview shows it. */
export function RosterPanel({ gameId, page, full = false }: { gameId: string; page: RosterPage; full?: boolean }) {
  const { live: data, note } = useRosterAsk(gameId, page.request, true);
  if (data === undefined) {
    if (!full) return null;
    return <div class="card empty">{note || t("Waiting for the game.")}</div>;
  }
  const members = rosterMembers(data);
  return (
    <div class="card">
      <div class="row" style={{ marginBottom: "10px" }}>
        <b class="grow">{pageTitle(page)}</b>
      </div>
      {members ? (
        <div class="list">
          {members.map((m) => {
            const c = m.id ? page.characters.find((x) => x.id === m.id!.toLowerCase()) : undefined;
            const g = (page.gauges ?? []).find((x) => m.values[x.value] !== undefined && m.values[x.max]);
            return (
              <div key={m.id ?? m.name}>
                <div class="row">
                  {c && <Pic gameId={gameId} rel={c.portrait} cls="portrait" size={48} />}
                  <b class="grow">{displayName(m, page.characters)}</b>
                  {m.level !== undefined && <span class="counter">{t("Lv {n}", { n: m.level })}</span>}
                  {g && <span class="counter">{t("{value}/{max} {label}", { value: m.values[g.value], max: m.values[g.max], label: pt(g.label) })}</span>}
                </div>
                <Gauges page={page} m={m} compact />
              </div>
            );
          })}
        </div>
      ) : (
        <pre class="small" style={{ margin: 0, overflow: "auto" }}>{JSON.stringify(data, null, 2)}</pre>
      )}
    </div>
  );
}

export function RosterView({ data, gameId, page, spoilers }: { data: GameData; gameId: string; page: RosterPage; spoilers: boolean }) {
  if (!page.characters.length) return <RosterPanel gameId={gameId} page={page} full />;
  return <Characters data={data} gameId={gameId} page={page} spoilers={spoilers} />;
}

function Characters({ data, gameId, page, spoilers }: { data: GameData; gameId: string; page: RosterPage; spoilers: boolean }) {
  const online = !!data.presence?.online;
  const { ask, members, isLive } = useMembers(gameId, page, online);
  const cast = useCast(data, gameId, spoilers, members);
  const all = useMemo(() => mergeRoster(page.characters, members, (n) => pt(n)), [page.characters, members]);
  const rows = all.filter((r) => cast.state(r.character.id) !== "hidden");
  return (
    <div class="stack">
      <div class="row">
        <span class="grow muted small" role="status">
          {online && ask.note && !isLive ? ask.note : ""}
        </span>
      </div>
      {rows.length === 0 && <div class="empty">{t("Characters show up here once you meet them.")}</div>}
      <div class="char-grid">
        {rows.map(({ character: c, isMember, member }) => (
          <a class={`card char-card${isMember ? "" : " out"}`} key={c.id} href={`${pageHref(gameId, page.id)}/${encodeURIComponent(c.id)}`}>
            <Pic gameId={gameId} rel={c.portrait} cls="portrait" size={72} />
            <b>{pt(c.name)}</b>
            {isMember && member?.level !== undefined && <span class="counter">{t("Lv {n}", { n: member.level })}</span>}
            {!isMember && <span class="muted small">{t("Not with you now")}</span>}
            {isMember && isLive && member ? <Gauges page={page} m={member} /> : null}
          </a>
        ))}
      </div>
    </div>
  );
}

/** A pack icon, else a built-in glyph, else the kind's shape. */
function KindGlyph({ kind, gameId }: { kind?: AbilityKind; gameId: string }) {
  const style = kind?.color ? { color: kind.color, fill: kind.color } : undefined;
  if (kind?.icon === "sun")
    return (
      <svg class="glyph" style={style} viewBox="0 0 24 24" role="img" aria-label={pt(kind.title)}>
        <circle cx="12" cy="12" r="4.5" />
        <path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.8 2.8M16.2 16.2L19 19M19 5l-2.8 2.8M7.8 16.2L5 19" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
      </svg>
    );
  if (kind?.icon === "moon")
    return (
      <svg class="glyph" style={style} viewBox="0 0 24 24" role="img" aria-label={pt(kind.title)}>
        <path d="M15 3a9 9 0 1 0 6 15A8 8 0 0 1 15 3z" />
      </svg>
    );
  if (kind?.icon) return <img class="ability-icon" src={packUrl(gameId, kind.icon)} alt={pt(kind.title)} width={24} height={24} loading="lazy" />;
  return (
    <svg class="glyph" viewBox="0 0 24 24" role="img" aria-label={kind ? pt(kind.title) : ""}>
      <Shape kind={kind} x={12} y={12} r={7} />
    </svg>
  );
}

function AbilityRow({ a, kind, gameId, learned, fieldText }: { a: Ability; kind?: AbilityKind; gameId: string; learned: boolean | undefined; fieldText: string }) {
  const [bad, setBad] = useState(false);
  return (
    <div class={`item${learned ? " done" : ""}`}>
      {learned ? (
        <span class="check tick-held" role="img" aria-label={t("Learned")}>
          <Check />
        </span>
      ) : (
        <span class="check" aria-hidden="true" />
      )}
      <div class="body">
        <div class="row" style={{ flexWrap: "nowrap" }}>
          {a.icon && !bad ? (
            <img class="ability-icon" src={packUrl(gameId, a.icon)} alt="" width={28} height={28} loading="lazy" onError={() => setBad(true)} />
          ) : (
            <KindGlyph kind={kind} gameId={gameId} />
          )}
          <span class="title grow">{a.name}</span>
        </div>
        <div class="muted small">
          {t("Lv {n}", { n: a.level })}
          {fieldText ? ` · ${fieldText}` : ""}
        </div>
      </div>
    </div>
  );
}

export function RosterDetail({ data, gameId, page, id, spoilers }: { data: GameData; gameId: string; page: RosterPage; id: string; spoilers: boolean }) {
  const online = !!data.presence?.online;
  const { members } = useMembers(gameId, page, online);
  const cast = useCast(data, gameId, spoilers, members);
  const c = page.characters.find((x) => x.id === id);
  const items = pageById(data, page.items);
  const eq = items?.type === "items" ? items : undefined;
  const held = useMemo(() => heldIds(data.state), [data.state.inventory]);
  const curve = useMemo(() => curveOf(page.levels), [page.levels]);
  if (!c || cast.state(c.id) === "hidden") {
    return (
      <div class="empty">
        {t("Character not found")}{" "}
        <a href={pageHref(gameId, page.id)}>
          <u>{pageTitle(page)}</u>
        </a>
      </div>
    );
  }
  const member: Member | undefined = members ? memberFor(c, members, [c.name, pt(c.name)]) : undefined;
  const exp = member?.exp;
  const level = member?.level ?? (exp !== undefined && curve ? curve.levelFor(exp) : undefined);
  const next = exp !== undefined && curve ? curve.toNext(exp) : undefined;
  const kinds = page.ability_kinds ?? [];
  const fieldText = (a: Ability) =>
    (page.ability_fields ?? [])
      .filter((f) => a.fields?.[f.id] !== undefined)
      .map((f) => t("{label}: {value}", { label: pt(f.label), value: String(a.fields![f.id]) }))
      .join(" · ");
  const usable = eq ? usableBy(eq, c.name) : [];
  const poss = (eid: string) => possession(eid, held, data.state.inventory_seen);
  const found = usable.filter((e) => isDone(poss(e.id))).length;
  const big = c.portrait_big ?? c.portrait;
  const usedKinds = kinds.filter((k) => c.abilities.some((a) => a.kind === k.id));
  // Ids outside the catalogue belong to another variant.
  const goals = c.milestones?.length ? milestoneViews(data.catalogue, data.state).filter((m) => c.milestones!.includes(m.id)) : [];
  const mapOf = (m: (typeof goals)[number]) => {
    const k = milestoneMarkers(m).find((x) => data.pack?.maps?.some((y) => y.id === x.map_id));
    return k ? `/games/${encodeURIComponent(gameId)}/map?map=${encodeURIComponent(k.map_id ?? "")}&focus=${encodeURIComponent(m.id)}` : undefined;
  };

  return (
    <div class="stack">
      <div class={`card center${cast.state(c.id) === "out" ? " char-out" : ""}`}>
        <Pic gameId={gameId} rel={big} cls="portrait-big" />
        <h2 style={{ margin: "8px 0 0" }}>{pt(c.name)}</h2>
        {members && !member && <div class="muted small">{t("Not with you now")}</div>}
        {member && <div style={{ width: "100%", marginTop: "8px" }}><Gauges page={page} m={member} /></div>}
      </div>

      {(curve || level !== undefined) && (
        <section class="card">
          <h2 class="section-title">{t("Experience")}</h2>
          <div class="row" style={{ marginBottom: "8px" }}>
            <b class="grow">{level !== undefined ? t("Level {n}", { n: level }) : ""}</b>
            <span class="counter" data-progress>{exp !== undefined ? t("{n} EXP", { n: num(exp) }) : t("EXP not known yet")}</span>
          </div>
          {exp !== undefined && next !== undefined && (
            <div class="muted small" style={{ marginBottom: "8px" }}>
              {next === null ? t("Max level") : t("{n} EXP to next level", { n: num(next) })}
            </div>
          )}
          {curve && <LevelGraph curve={curve} abilities={c.abilities} kinds={kinds} fieldText={fieldText} exp={exp} level={level} iconUrl={(rel) => packUrl(gameId, rel)} />}
          {usedKinds.length > 1 && (
            <div class="muted small">
              {usedKinds.map((k, i) => (
                <span key={k.id} style={i ? { marginLeft: "12px" } : undefined}>
                  <svg class="legend-dot" viewBox="0 0 12 12" aria-hidden="true"><Shape kind={k} x={6} y={6} r={4} /></svg>
                  {pt(k.title)}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {c.abilities.length > 0 && (
        <section>
          <h2 class="section-title">{pt(page.abilities_title) ?? t("Abilities")}</h2>
          <div class="list">
            {c.abilities.map((a) => (
              <AbilityRow key={`${a.kind ?? ""}${a.id}`} a={a} kind={kinds.find((k) => k.id === a.kind)} gameId={gameId} fieldText={fieldText(a)} learned={level === undefined ? undefined : a.level <= level} />
            ))}
          </div>
        </section>
      )}

      {goals.length > 0 && (
        <section>
          <h2 class="section-title">{pt(page.milestones_title) ?? t("Goals")}</h2>
          <div class="list">
            {goals.map((m) => <MilestoneItem m={m} data={data} gameId={gameId} spoilers={spoilers} key={m.id} mapHref={mapOf(m)} />)}
          </div>
        </section>
      )}

      {eq && usable.length > 0 && (
        <section>
          <div class="row">
            <h2 class="section-title grow">{pageTitle(eq)}</h2>
            <a class="chip" href={`${pageHref(gameId, eq.id)}?owner=${encodeURIComponent(c.name)}`}>
              {data.guest ? t("All {n}", { n: usable.length }) : t("{done} of {total}", { done: found, total: usable.length })}
            </a>
          </div>
          <div class="list">
            {usable.map((e) => {
              const p = poss(e.id);
              return (
                <a class={`item${isDone(p) ? " done" : ""}`} key={e.id} href={pageHref(gameId, eq.id, e.id)}>
                  <Tick p={p} />
                  <div class="body">
                    <span class="equip-head">
                      <ItemIcon gameId={gameId} icon={e.icon} keepSpace />
                      <span class="title">{e.title}</span>
                    </span>
                  </div>
                </a>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
