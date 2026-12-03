import { flagReader, type StateDoc } from "./state.js";
import type { Page } from "./pages.js";

export interface Collected { done: number; total: number }

/**
 * What the pages with a `collection` add to the overall percentage: every item of an items page,
 * and the flagged rewards of a checklist page that are not already a milestone or an item.
 */
export function collected(pages: Page[], s: StateDoc): Collected {
  const flag = s.flags ? flagReader(s.flags) : () => undefined;
  const held = new Set<string>(Object.keys(s.inventory?.items ?? {}));
  for (const slots of Object.values(s.inventory?.worn ?? {})) for (const id of slots) if (id && id !== "0") held.add(id);
  const out: Collected = { done: 0, total: 0 };
  for (const p of pages) {
    if (!p.collection) continue;
    if (p.type === "items") {
      for (const e of p.entries) {
        out.total++;
        if (held.has(e.id) || Object.prototype.hasOwnProperty.call(s.inventory_seen ?? {}, e.id)) out.done++;
      }
    } else if (p.type === "checklist") {
      for (const e of p.entries)
        for (const r of e.rewards) {
          if (typeof r.flag !== "number" || r.milestone || r.link) continue;
          out.total++;
          if (flag(r.flag) === true) out.done++;
        }
    }
  }
  return out;
}
