import { packUrl } from "../api";
import { Icon } from "../icons";
import { t } from "../i18n";
import type { GameMap } from "../types";

const BUILT_IN = ["sun", "moon", "sunset"] as const;

export function AltIcon({ gameId, alt }: { gameId: string; alt: GameMap["alt"] }) {
  const i = alt?.icon;
  if (!i) return null;
  if ((BUILT_IN as readonly string[]).includes(i)) return <Icon name={i as (typeof BUILT_IN)[number]} />;
  return <img src={packUrl(gameId, i)} alt="" width={18} height={18} draggable={false} />;
}

/** Segmented switch between the alternates of one place; `members` are in switch order. */
export function AltSwitch(props: { gameId: string; members: GameMap[]; currentId: string; onPick: (m: GameMap) => void }) {
  if (props.members.length < 2) return null;
  return (
    <div class="alt-switch" role="tablist" aria-label={t("Version of this place")} onPointerDown={(e) => e.stopPropagation()}>
      {props.members.map((m) => (
        <button key={m.id} class="chip" role="tab" aria-selected={m.id === props.currentId} onClick={() => m.id !== props.currentId && props.onPick(m)}>
          <AltIcon gameId={props.gameId} alt={m.alt} />
          {m.alt?.label ?? m.title ?? m.id}
        </button>
      ))}
    </div>
  );
}
