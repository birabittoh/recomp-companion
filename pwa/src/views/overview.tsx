import { useEffect, useRef, useState } from "preact/hooks";
import { packUrl } from "../api";
import { AskError, ask, askMessage } from "../ask";
import { asLocation, partyMembers, partySupport } from "../party";
import { statTotal } from "../breakdown";
import { achievementTotals, achievementViews, milestoneViews, milestoneTitle, overall } from "../catalogue";
import { formatDate, formatStat } from "../format";
import { t } from "../i18n";
import { pt } from "../packstrings";
import type { GameData, Location } from "../types";
import { Bar, Ring } from "../ui";

/** Convention path assets/portraits/<id>.webp; hidden when the pack lacks the file. */
function Portrait({ gameId, id }: { gameId: string; id?: string }) {
  const [bad, setBad] = useState(false);
  if (!id || bad || !/^[a-z0-9_-]+$/i.test(id)) return null;
  return (
    <img class="portrait" src={packUrl(gameId, `assets/portraits/${id}.webp`)} alt="" width="48" height="48"
      loading="lazy" draggable={false} onError={() => setBad(true)} />
  );
}

export function PartyPanel({ gameId, page = false }: { gameId: string; page?: boolean }) {
  const [data, setData] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);

  const run = async () => {
    setBusy(true);
    try {
      const d = await ask(gameId, "party");
      partySupport.set(gameId, true);
      if (live.current) setData(d);
    } catch (e) {
      if (live.current) setNote(askMessage(e));
      // "failed" or silence means the game has no party query; hide the panel.
      if (e instanceof AskError && e.reason !== "offline") partySupport.set(gameId, false);
      if (live.current && e instanceof AskError && e.reason !== "offline") setData(undefined);
    } finally {
      if (live.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (partySupport.get(gameId) !== false) void run();
  }, [gameId]);

  if (data === undefined) {
    if (!page) return null;
    return <div class="card empty">{busy ? t("Asking the game…") : note || t("Waiting for the game.")}</div>;
  }
  const members = partyMembers(data);
  return (
    <div class="card">
      <div class="row" style={{ marginBottom: "10px" }}>
        <b class="grow">{t("Party")}</b>
        <button class="btn sm" disabled={busy} onClick={run}>{busy ? t("Asking…") : t("Refresh")}</button>
      </div>
      {members ? (
        <div class="list">
          {members.map((m) => (
            <div key={m.id ?? m.name}>
              <div class="row">
                <Portrait gameId={gameId} id={m.id} />
                <b class="grow">{m.name}</b>
                {m.level !== undefined && <span class="counter">{t("Lv {n}", { n: m.level })}</span>}
                {m.hp !== undefined && m.hp_max ? <span class="counter">{t("{hp}/{max} HP", { hp: m.hp, max: m.hp_max })}</span> : null}
              </div>
              {m.hp !== undefined && m.hp_max ? <Bar value={m.hp} max={m.hp_max} /> : null}
            </div>
          ))}
        </div>
      ) : (
        <pre class="small" style={{ margin: 0, overflow: "auto" }}>{JSON.stringify(data, null, 2)}</pre>
      )}
    </div>
  );
}

function WhereAmI({ gameId, onLocation }: { gameId: string; onLocation: (l: Location) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div class="row">
      <button
        class="btn sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr("");
          try {
            const loc = asLocation(await ask(gameId, "location"));
            if (loc) onLocation(loc);
          } catch (e) {
            setErr(askMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? t("Asking the game…") : t("Where am I?")}
      </button>
      {err && <span class="small" style={{ color: "var(--danger)" }} role="alert">{err}</span>}
    </div>
  );
}

export function Overview({ data, gameId, onLocation }: { data: GameData; gameId: string; onLocation: (l: Location) => void }) {
  const base = `/games/${encodeURIComponent(gameId)}`;
  const { catalogue: cat, state } = data;
  const prog = overall(data);
  const mv = milestoneViews(cat, state);
  const av = achievementViews(cat, state);
  const at = achievementTotals(av);
  const time = cat.stats.find((s) => s.unit === "seconds");
  const recent = [
    ...mv.filter((m) => m.done && m.at).map((m) => ({ at: m.at!, title: milestoneTitle(m), kind: t("Milestone") })),
    ...av.filter((a) => a.unlocked && a.at).map((a) => ({ at: a.at!, title: a.title || a.id, kind: t("Achievement") })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
  const loc = state.location;
  const map = loc && data.pack?.maps?.find((m) => m.id === loc.map_id);

  return (
    <div class="stack">
      <div class="card hero">
        <Ring percent={prog.percent} label={t("complete")} />
        <div class="meta">
          <div>
            <div class="big">{prog.done}/{prog.total}</div>
            <div class="muted small">{t("milestones done")}</div>
          </div>
          {time && statTotal(state.stats?.[time.id]) !== undefined && (
            <div>
              <div class="big">{formatStat(statTotal(state.stats?.[time.id]), time.unit)}</div>
              <div class="muted small">{time.title.toLowerCase()}</div>
            </div>
          )}
        </div>
      </div>

      {loc && !map && loc.label && (
        <div class="card"><span class="muted small">{t("Currently at")}</span> <b>{pt(loc.label)}</b></div>
      )}
      {loc && map && (
        <a class="card row" style={{ flexWrap: "nowrap" }} href={`${base}/map?map=${encodeURIComponent(loc.map_id)}&locate=1`}>
          <div class="grow">
            <div class="muted small">{t("You are here")}</div>
            <b>{pt(loc.label) || map.title || loc.map_id}</b>
          </div>
          <span class="muted">{t("View map")}</span>
        </a>
      )}

      {data.presence?.online && <WhereAmI gameId={gameId} onLocation={onLocation} />}
      {data.presence?.online && <PartyPanel gameId={gameId} />}

      {at.total > 0 && (
        <a class="card" href={`${base}/trophies`}>
          <div class="row" style={{ marginBottom: "10px" }}>
            <b class="grow">{t("Achievements")}</b>
            <span class="score">{at.score}/{at.scoreTotal} G</span>
          </div>
          <Bar value={at.unlocked} max={at.total} />
          <div class="muted small" style={{ marginTop: "8px" }}>{t("{done} of {total} unlocked", { done: at.unlocked, total: at.total })}</div>
        </a>
      )}

      {recent.length > 0 && (
        <>
          <h2 class="section-title" style={{ marginBottom: 0 }}>{t("Recently")}</h2>
          <div class="list">
            {recent.map((r) => (
              <div class="item done" key={r.kind + r.title + r.at}>
                <div class="body">
                  <div class="title" style={{ color: "var(--text)" }}>{r.title}</div>
                  <div class="muted small">{r.kind} · {formatDate(r.at)}</div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
