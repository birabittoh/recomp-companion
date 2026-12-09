import type { CSSProperties } from "preact";
import { packUrl } from "./api";
import { Icon } from "./icons";
import { t } from "./i18n";
import { pt } from "./packstrings";
import type { MarkerKind, Pack } from "./types";

let defs = new Map<string, MarkerKind>();

/** The pack's marker kinds (spec 4), for the helpers below; the map view sets them as it renders. */
export function useMarkerKinds(pack: Pack | null | undefined): void {
  defs = new Map((pack?.marker_kinds ?? []).map((k) => [k.id, k]));
}

const builtIn = (k: string): { label: string; one: string } | undefined =>
  ({
    chest: { label: t("Chests"), one: t("Chest") },
    npc: { label: t("NPCs"), one: t("NPC") },
    save: { label: t("Save points"), one: t("Save point") },
    shop: { label: t("Shops"), one: t("Shop") },
    interact: { label: t("Interactables"), one: t("Interactable") },
    passage: { label: t("Passages"), one: t("Passage") },
    enemy: { label: t("Enemies"), one: t("Enemy") },
  })[k];

export interface KindInfo {
  label: string;
  one: string;
  icon: string;
  image?: string;
  color?: string;
  /** Set for the pack's own kinds only; the built-in ones have their own rules. */
  spoiler?: NonNullable<MarkerKind["spoiler"]>;
}

export function kindInfo(k: string): KindInfo {
  const names = builtIn(k);
  const d = defs.get(k);
  const cap = k.charAt(0).toUpperCase() + k.slice(1);
  const icon = names ? k : "marker";
  if (d) return { label: d.label, one: d.one ?? d.label, icon, image: d.icon, color: d.color, spoiler: d.spoiler ?? "kind" };
  return { label: names?.label ?? pt(cap), one: names?.one ?? pt(cap), icon };
}

export function kindStyle(k: string): CSSProperties {
  const c = defs.get(k)?.color;
  return c ? { ["--kc" as string]: c } : {};
}

export function KindGlyph({ kind, gameId }: { kind: string; gameId: string }) {
  const k = kindInfo(kind);
  return k.image ? <i class="kind-img" style={{ ["--img" as string]: `url("${packUrl(gameId, k.image)}")` }} /> : <Icon name={k.icon} />;
}
