export interface Member {
  name: string;
  level?: number;
  hp?: number;
  hp_max?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Returns the member list when the answer looks like one, else null (render as JSON). */
export function partyMembers(data: unknown): Member[] | null {
  const list = Array.isArray(data) ? data : isObj(data) ? (data.party ?? data.members) : null;
  if (!Array.isArray(list) || list.length === 0) return null;
  const out: Member[] = [];
  for (const m of list) {
    if (!isObj(m) || typeof m.name !== "string") return null;
    const num = (v: unknown) => (typeof v === "number" ? v : undefined);
    out.push({ name: m.name, level: num(m.level), hp: num(m.hp), hp_max: num(m.hp_max) });
  }
  return out;
}

export function asLocation(data: unknown): { map_id: string; x: number; y: number; label?: string } | null {
  if (!isObj(data)) return null;
  const label = typeof data.label === "string" ? data.label : undefined;
  const xy = typeof data.x === "number" && typeof data.y === "number";
  if (!label && !xy) return null;
  return { map_id: typeof data.map_id === "string" ? data.map_id : "", x: xy ? (data.x as number) : 0, y: xy ? (data.y as number) : 0, label };
}

// Remember whether a game answers "party" so we do not wait 60 s on every visit.
const support = new Map<string, { yes: boolean; at: number }>();
const NO_TTL = 5 * 60_000;
export const partySupport = {
  get(gameId: string, now = Date.now()): boolean | undefined {
    const s = support.get(gameId);
    if (!s) return undefined;
    if (!s.yes && now - s.at > NO_TTL) return undefined;
    return s.yes;
  },
  set(gameId: string, yes: boolean, now = Date.now()) {
    support.set(gameId, { yes, at: now });
  },
  clear() {
    support.clear();
  },
};
