import { useEffect, useMemo, useState } from "preact/hooks";
import { packUrl } from "../api";
import { type EquipFilter, type Possession, groupEntries, groupOwners, heldIds, isDone, matchesFilter, ownersText, possession } from "../equipment";
import { flagReader } from "../flags";
import { t } from "../i18n";
import { type Cast, useCast } from "../known";
import { pt } from "../packstrings";
import type { Equipment, EquipmentEntry, EquipmentSource, GameData } from "../types";
import { Check, SpoilerToggle, useFlash } from "../ui";

const KIND_TEXT: Record<string, () => string> = {
  chest: () => t("Chest"),
  hidden: () => t("Hidden item"),
  unison: () => t("Mysterious Unison"),
  session: () => t("Session reward"),
  shop: () => t("Shop"),
  give: () => t("Gift"),
  drop: () => t("Enemy drop"),
  start: () => t("Starting gear"),
};
const kindText = (k: string) => KIND_TEXT[k]?.() ?? k;

const POSSESSION_TEXT: Record<Possession, () => string> = {
  held: () => t("Held now"),
  seen: () => t("Held before"),
  none: () => t("Not held"),
  unknown: () => t("Not reported by the game"),
};

export function Tick({ p }: { p: Possession }) {
  return (
    <span class={`check tick-${p}`} role="img" aria-label={POSSESSION_TEXT[p]()} title={POSSESSION_TEXT[p]()}>
      {isDone(p) && <Check />}
    </span>
  );
}

/** The item's pack icon; with `keepSpace`, items without art (costumes) get an empty frame so rows line up. */
export function ItemIcon({ gameId, icon, keepSpace = false }: { gameId: string; icon?: string; keepSpace?: boolean }) {
  return icon ? (
    <img class="item-icon" src={packUrl(gameId, icon)} alt="" width={24} height={24} loading="lazy" />
  ) : keepSpace ? (
    <span class="item-icon item-icon-empty" aria-hidden="true" />
  ) : null;
}

/** Who can use an item; met characters out of the party are dimmed when named one by one. */
function Owners({ owners, roster, cast }: { owners: string[]; roster: string[]; cast: Cast }) {
  const text = ownersText(owners, roster);
  if (text !== owners.map((n) => pt(n)).join(", ")) return <span class="muted small"> {text}</span>;
  return (
    <span class="muted small">
      {" "}
      {owners.map((n, i) => (
        <span key={n} class={cast.byName(n) === "out" ? "owner-out" : undefined}>
          {i ? ", " : ""}
          {pt(n)}
        </span>
      ))}
    </span>
  );
}

const chipStyle = { minHeight: "32px", padding: "0 10px", fontSize: "0.8rem" };

function Sources({ sources, gameId, maps, flag }: { sources: EquipmentSource[]; gameId: string; maps: Set<string>; flag: (n: number) => boolean | undefined }) {
  const base = `/games/${encodeURIComponent(gameId)}`;
  if (!sources.length) return <div class="muted small">{t("No known source yet")}</div>;
  return (
    <div class="rewards">
      {sources.map((s, i) => {
        const got = typeof s.flag === "number" ? flag(s.flag) : undefined;
        const marks = (s.markers ?? []).filter((m) => m.map_id && maps.has(m.map_id));
        return (
          <div class={`reward${got ? " done" : ""}`} key={i}>
            <div class="row">
              <span class="badge" style={{ marginLeft: 0 }}>{kindText(s.kind)}</span>
              <span class="grow">{s.title}</span>
              {got && <span class="muted small">{t("Already collected")}</span>}
            </div>
            <div class="chips" style={{ paddingBottom: 0 }}>
              {marks.map((m, j) => (
                <a class="chip" key={j} style={chipStyle} href={`${base}/map?map=${encodeURIComponent(m.map_id!)}&at=${m.x},${m.y}`}>
                  {marks.length > 1 ? `${t("Map")} ${j + 1}` : t("Map")}
                </a>
              ))}
              {s.challenge && (
                <a class="chip" style={chipStyle} href={`${base}/challenges?focus=${encodeURIComponent(s.challenge)}`}>
                  {t("Challenges")}
                </a>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

type ShownEntry = EquipmentEntry & { unmet?: boolean };

/** Owners narrowed to the characters met; gear only unmet characters can wear is `unmet`, shown like a secret trophy. */
function visibleEquipment(eq: Equipment | null | undefined, cast: Cast): (Omit<Equipment, "entries"> & { entries: ShownEntry[] }) | null | undefined {
  if (!eq || !cast.anyHidden) return eq;
  const entries = eq.entries.map((e): ShownEntry => {
    if (!e.owners?.length) return e;
    const owners = e.owners.filter((o) => cast.byName(o) !== "hidden");
    return owners.length ? { ...e, owners } : { ...e, owners, unmet: true };
  });
  return { ...eq, entries };
}

export function EquipmentView({ data, gameId, spoilers, onSpoilers, focus, ownerParam }: { data: GameData; gameId: string; spoilers: boolean; onSpoilers: (v: boolean) => void; focus?: string | null; ownerParam?: string | null }) {
  const cast = useCast(data, gameId, spoilers);
  const eq = visibleEquipment(data.pack?.equipment, cast);
  const target = focus ? eq?.entries.find((e) => e.id === focus) : undefined;
  // A character link opens on the first group that has gear for them.
  const firstFor = (o: string | null | undefined) =>
    o ? eq?.groups.find((g) => eq.entries.some((e) => e.group === g.id && e.owners?.includes(o)))?.id ?? null : null;
  const [group, setGroup] = useState<string | null>(target?.group ?? firstFor(ownerParam));
  const flash = useFlash(target ? focus : null);
  const [filter, setFilter] = useState<EquipFilter>("all");
  const [owner, setOwner] = useState<string | null>(ownerParam ?? null);
  const [open, setOpen] = useState<Set<string>>(() => new Set(target ? [target.id] : []));
  useEffect(() => {
    if (!ownerParam || target) return;
    setOwner(ownerParam);
    setFilter("all");
    const g = firstFor(ownerParam);
    if (g) setGroup(g);
  }, [ownerParam]);
  // Another focus link while the page is up: show the item's group and open it.
  useEffect(() => {
    if (!target) return;
    setGroup(target.group);
    setOwner(null);
    setFilter("all");
    setOpen((o) => new Set(o).add(target.id));
  }, [focus]);
  const held = useMemo(() => heldIds(data.state), [data.state.inventory]);
  const flag = useMemo(() => flagReader(data.state.flags), [data.state.flags]);
  if (!eq?.entries.length) return <div class="empty">{t("Nothing here.")}</div>;
  const seen = data.state.inventory_seen;
  const roster = [...new Set(eq.entries.flatMap((e) => e.owners ?? []))];
  const maps = new Set((data.pack?.maps ?? []).map((m) => m.id));
  const groups = eq.groups.filter((g) => eq.entries.some((e) => e.group === g.id));
  const cur = groups.find((g) => g.id === group) ?? groups[0];
  if (!cur) return <div class="empty">{t("Nothing here.")}</div>;
  const owners = groupOwners(eq.entries, cur.id);
  const who = owner && owners.includes(owner) ? owner : null;
  const poss = (id: string) => possession(id, held, seen);
  const rows = (groupEntries(eq.entries, cur.id, who) as ShownEntry[]).filter((e) => !(who && e.unmet)).map((e) => ({ e, p: poss(e.id) }));
  const shown = rows.filter((r) => matchesFilter(r.p, filter));
  const doneIn = (id: string) => eq.entries.filter((e) => e.group === id && isDone(poss(e.id))).length;
  const totalIn = (id: string) => eq.entries.filter((e) => e.group === id).length;
  const doneN = rows.filter((r) => isDone(r.p)).length;
  const label: Record<EquipFilter, () => string> = {
    all: () => t("All {n}", { n: rows.length }),
    left: () => t("Left {n}", { n: rows.length - doneN }),
    done: () => t("Done {n}", { n: doneN }),
  };
  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  return (
    <div>
      <div class="chips" role="tablist">
        {groups.map((g) => (
          <button class="chip" role="tab" key={g.id} aria-selected={g.id === cur.id} onClick={() => setGroup(g.id)}>
            {g.title} {doneIn(g.id)}/{totalIn(g.id)}
          </button>
        ))}
      </div>
      <div class="chips" role="group" aria-label={t("Filter")}>
        {(["all", "left", "done"] as const).map((f) => (
          <button class="chip" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {label[f]()}
          </button>
        ))}
        <SpoilerToggle on={spoilers} onChange={onSpoilers} />
        {owners.length > 1 && (
          <select class="btn" aria-label={t("Character")} value={who ?? ""} onChange={(e) => setOwner((e.target as HTMLSelectElement).value || null)}>
            <option value="">{t("Everyone")}</option>
            {owners.map((o) => (
              <option key={o} value={o}>
                {pt(o)}
              </option>
            ))}
          </select>
        )}
      </div>
      {shown.length === 0 && <div class="empty">{t("Nothing here.")}</div>}
      <div class="list">
        {shown.map(({ e, p }) => {
          const count = data.state.inventory?.items?.[e.id];
          if (e.unmet && !isDone(p)) {
            return (
              <div class={`item secret${flash === e.id ? " flash" : ""}`} data-focus={e.id} key={e.id}>
                <Tick p={p} />
                <div class="body">
                  <span class="equip-head">
                    <ItemIcon gameId={gameId} keepSpace />
                    <span class="title" aria-label={t("Unknown")}>???</span>
                  </span>
                </div>
              </div>
            );
          }
          const expanded = open.has(e.id);
          return (
            <div class={`item${isDone(p) ? " done" : ""}${flash === e.id ? " flash" : ""}`} data-focus={e.id} key={e.id}>
              <Tick p={p} />
              <div class="body">
                <button class="equip-head" aria-expanded={expanded} onClick={() => toggle(e.id)}>
                  <ItemIcon gameId={gameId} icon={e.icon} />
                  <span class="title">{e.title}</span>
                  {count && count > 1 ? <span class="counter"> x{count}</span> : null}
                  {e.owners?.length ? <Owners owners={e.owners} roster={roster} cast={cast} /> : null}
                </button>
                {expanded &&
                  (spoilers || isDone(p) ? (
                    <Sources sources={e.sources ?? []} gameId={gameId} maps={maps} flag={flag} />
                  ) : (
                    <div class="muted small">{t("Turn on spoilers to see where to find it")}</div>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
