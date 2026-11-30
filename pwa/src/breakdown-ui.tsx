import { useState } from "preact/hooks";
import { busiestGroup, groupsOf, tierBar } from "./breakdown";
import { deltaParts, formatStat } from "./format";
import { t } from "./i18n";
import { pt } from "./packstrings";
import type { BreakdownRow, Tier } from "./types";

export const TOP = 5;

export function Breakdown(props: {
  rows: BreakdownRow[];
  unit?: string;
  groupTitles?: Record<string, string>;
  /** Show per day deltas ("+20 minutes") instead of totals. */
  delta?: boolean;
  limit?: number;
}) {
  const { rows, unit, delta } = props;
  const limit = props.limit ?? TOP;
  const groups = groupsOf(rows, props.groupTitles);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const group = picked ?? busiestGroup(rows, groups);
  const shown = (groups.length > 1 ? rows.filter((r) => (r.group || "") === group) : rows)
    .filter((r) => !delta || (r.delta ?? 0) !== 0)
    .sort((a, b) => (delta ? (b.delta ?? 0) - (a.delta ?? 0) : b.value - a.value));
  const visible = open ? shown : shown.slice(0, limit);

  return (
    <div class="bd">
      {groups.length > 1 && (
        <div class="seg" role="tablist">
          {groups.map((g) => (
            <button key={g.id} role="tab" aria-selected={g.id === group} onClick={() => { setPicked(g.id); setOpen(false); }}>
              {pt(g.title)}
            </button>
          ))}
        </div>
      )}
      <ul class="bd-rows">
        {visible.map((r) => {
          const p = delta ? deltaParts(r.delta ?? 0, unit) : null;
          return (
            <li key={`${r.group}/${r.key}`}>
              <span>{pt(r.label || r.key)}</span>
              <span class="bd-val">{p ? `${p.num} ${p.unit}`.trim() : formatStat(r.value, unit)}</span>
            </li>
          );
        })}
        {visible.length === 0 && <li class="muted">{t("Nothing here.")}</li>}
      </ul>
      {shown.length > limit && (
        <button class="expand" aria-expanded={open} aria-label={open ? t("Show fewer") : t("Show all {n}", { n: shown.length })} onClick={() => setOpen(!open)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style={{ transform: open ? "rotate(180deg)" : undefined }}>
            <path d="M5 8l7 7 7-7M8 5l4 4 4-4" />
          </svg>
        </button>
      )}
    </div>
  );
}

export function TierProgress({ tier, delta = 0, unit }: { tier: Tier; delta?: number; unit?: string }) {
  const b = tierBar(tier, delta);
  const pct = (f: number) => `${(f * 100).toFixed(2)}%`;
  return (
    <div class="tier" data-testid="tier">
      <div class="row">
        <span class="grow">{b.remaining === null ? t("All medals earned") : t("To the next medal:")}</span>
        {b.remaining !== null && <b>{formatStat(b.remaining, unit)}</b>}
      </div>
      <div class="tier-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((b.base + b.gain) * 100)}>
        <i class="base" style={{ width: pct(b.base) }} />
        <i class="gain" style={{ width: pct(b.gain) }} />
      </div>
    </div>
  );
}
