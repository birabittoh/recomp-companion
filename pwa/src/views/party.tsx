import { useMemo, useState } from "preact/hooks";
import { packUrl } from "../api";
import { levelFor, toNext } from "../exp";
import { heldIds, isDone, possession, wearableBy } from "../equipment";
import { locale, t } from "../i18n";
import { useCast } from "../known";
import { type Member, memberFor, mergeRoster, partyMembers } from "../party";
import { usePartyAsk } from "../partyask";
import { pt } from "../packstrings";
import type { GameData, PartyCharacter, PartyMagic } from "../types";
import { Bar, Check, SpoilerToggle } from "../ui";
import { ItemIcon, Tick } from "./equipment";
import { ExpGraph } from "./expgraph";
import { PartyPanel } from "./overview";

const num = (n: number): string => new Intl.NumberFormat(locale()).format(n);

function Pic({ gameId, rel, cls, size }: { gameId: string; rel: string; cls: string; size?: number }) {
  const [bad, setBad] = useState(false);
  if (bad) return null;
  return <img class={cls} src={packUrl(gameId, rel)} alt="" width={size} height={size} loading="lazy" draggable={false} onError={() => setBad(true)} />;
}

/** The answer's members: live when the game answered, else the last one this browser saw. */
function useMembers(gameId: string, online: boolean) {
  const ask = usePartyAsk(gameId, online);
  const liveMembers = partyMembers(ask.live);
  const members = liveMembers ?? partyMembers(ask.cached);
  return { ask, members, isLive: !!liveMembers };
}

interface SpoilerProps {
  spoilers: boolean;
  onSpoilers: (v: boolean) => void;
}

export function PartyView({ data, gameId, spoilers, onSpoilers }: { data: GameData; gameId: string } & SpoilerProps) {
  const characters = data.pack?.party?.characters;
  if (!characters?.length) return <PartyPanel gameId={gameId} page />;
  return <Roster data={data} gameId={gameId} characters={characters} spoilers={spoilers} onSpoilers={onSpoilers} />;
}

function Roster({ data, gameId, characters, spoilers, onSpoilers }: { data: GameData; gameId: string; characters: PartyCharacter[] } & SpoilerProps) {
  const online = !!data.presence?.online;
  const { ask, members, isLive } = useMembers(gameId, online);
  const cast = useCast(data, gameId, spoilers, members);
  const base = `/games/${encodeURIComponent(gameId)}`;
  const all = useMemo(() => mergeRoster(characters, members, (n) => pt(n)), [characters, members]);
  const rows = all.filter((r) => cast.state(r.character.id) !== "hidden");
  return (
    <div class="stack">
      <div class="row">
        <span class="grow muted small" role="status">
          {online && ask.busy ? t("Asking the game…") : online && ask.note && !isLive ? ask.note : ""}
        </span>
        {online && (
          <button class="btn sm" disabled={ask.busy} onClick={ask.run}>
            {ask.busy ? t("Asking…") : t("Refresh")}
          </button>
        )}
        {(cast.anyHidden || spoilers) && <SpoilerToggle on={spoilers} onChange={onSpoilers} />}
      </div>
      {rows.length === 0 && <div class="empty">{t("Characters show up here once you meet them.")}</div>}
      <div class="char-grid">
        {rows.map(({ character: c, inParty, member }) => (
          <a class={`card char-card${inParty ? "" : " out"}`} key={c.id} href={`${base}/party/${encodeURIComponent(c.id)}`}>
            <Pic gameId={gameId} rel={c.portrait} cls="portrait" size={72} />
            <b>{pt(c.name)}</b>
            {inParty && member?.level !== undefined && <span class="counter">{t("Lv {n}", { n: member.level })}</span>}
            {!inParty && <span class="muted small">{t("Not in the party")}</span>}
            {inParty && isLive && member?.hp !== undefined && member.hp_max ? (
              <>
                <span class="counter small">{t("{hp}/{max} HP", { hp: member.hp, max: member.hp_max })}</span>
                <Bar value={member.hp} max={member.hp_max} />
              </>
            ) : null}
          </a>
        ))}
      </div>
    </div>
  );
}

function Glyph({ kind }: { kind: "light" | "dark" }) {
  return (
    <svg class={`glyph ${kind}`} viewBox="0 0 24 24" role="img" aria-label={kind === "light" ? t("Light") : t("Dark")}>
      {kind === "light" ? (
        <>
          <circle cx="12" cy="12" r="4.5" />
          <path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.8 2.8M16.2 16.2L19 19M19 5l-2.8 2.8M7.8 16.2L5 19" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </>
      ) : (
        <path d="M15 3a9 9 0 1 0 6 15A8 8 0 0 1 15 3z" />
      )}
    </svg>
  );
}

function Magic({ m, gameId, learned }: { m: PartyMagic; gameId: string; learned: boolean | undefined }) {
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
          {m.icon && !bad ? (
            <img class="magic-icon" src={packUrl(gameId, m.icon)} alt="" width={28} height={28} loading="lazy" onError={() => setBad(true)} />
          ) : (
            <Glyph kind={m.kind} />
          )}
          <span class="title grow">{m.name}</span>
        </div>
        <div class="muted small">
          {t("Lv {n}", { n: m.level })}
          {m.echoes !== undefined ? ` · ${t("Echoes: {n}", { n: m.echoes })}` : ""}
        </div>
      </div>
    </div>
  );
}

export function PartyDetail({ data, gameId, id, spoilers }: { data: GameData; gameId: string; id: string; spoilers: boolean }) {
  const online = !!data.presence?.online;
  const { members } = useMembers(gameId, online);
  const cast = useCast(data, gameId, spoilers, members);
  const base = `/games/${encodeURIComponent(gameId)}`;
  const c = data.pack?.party?.characters.find((x) => x.id === id);
  const eq = data.pack?.equipment;
  const held = useMemo(() => heldIds(data.state), [data.state.inventory]);
  if (!c || cast.state(c.id) === "hidden") {
    return (
      <div class="empty">
        {t("Character not found")}{" "}
        <a href={`${base}/party`}>
          <u>{t("Party")}</u>
        </a>
      </div>
    );
  }
  const member: Member | undefined = members ? memberFor(c, members, [c.name, pt(c.name)]) : undefined;
  const exp = member?.exp;
  const level = member?.level ?? (exp !== undefined ? levelFor(exp) : undefined);
  const next = exp !== undefined ? toNext(exp) : undefined;
  const wear = eq ? wearableBy(eq, c.name) : [];
  const poss = (eid: string) => possession(eid, held, data.state.inventory_seen);
  const found = wear.filter((e) => isDone(poss(e.id))).length;
  const big = c.portrait_big ?? c.portrait;

  return (
    <div class="stack">
      <div class={`card center${cast.state(c.id) === "out" ? " char-out" : ""}`}>
        <Pic gameId={gameId} rel={big} cls="portrait-big" />
        <h2 style={{ margin: "8px 0 0" }}>{pt(c.name)}</h2>
        {members && !member && <div class="muted small">{t("Not in the party")}</div>}
      </div>

      <section class="card">
        <h2 class="section-title">{t("Experience")}</h2>
        <div class="row" style={{ marginBottom: "8px" }}>
          <b class="grow">{level !== undefined ? t("Level {n}", { n: level }) : ""}</b>
          <span class="counter">{exp !== undefined ? t("{n} EXP", { n: num(exp) }) : t("EXP not known yet")}</span>
        </div>
        {exp !== undefined && (
          <div class="muted small" style={{ marginBottom: "8px" }}>
            {next === null ? t("Max level") : t("{n} EXP to next level", { n: num(next as number) })}
          </div>
        )}
        <ExpGraph magic={c.magic} exp={exp} level={level} iconUrl={(rel) => packUrl(gameId, rel)} />
        <div class="muted small">
          <span class="legend-dot light" aria-hidden="true" />
          {t("Light")}
          <span class="legend-dot dark" aria-hidden="true" style={{ marginLeft: "12px" }} />
          {t("Dark")}
        </div>
      </section>

      {c.magic.length > 0 && (
        <section>
          <h2 class="section-title">{t("Abilities")}</h2>
          <div class="list">
            {c.magic.map((m) => (
              <Magic key={`${m.kind}${m.id}`} m={m} gameId={gameId} learned={level === undefined ? undefined : m.level <= level} />
            ))}
          </div>
        </section>
      )}

      {eq && wear.length > 0 && (
        <section>
          <div class="row">
            <h2 class="section-title grow">{t("Wearable equipment")}</h2>
            <a class="chip" href={`${base}/equipment?owner=${encodeURIComponent(c.name)}`}>
              {t("{done} of {total}", { done: found, total: wear.length })}
            </a>
          </div>
          <div class="list">
            {wear.map((e) => {
              const p = poss(e.id);
              return (
                <a class={`item${isDone(p) ? " done" : ""}`} key={e.id} href={`${base}/equipment?focus=${encodeURIComponent(e.id)}`}>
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
