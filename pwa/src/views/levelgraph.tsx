import { useState } from "preact/hooks";
import { MAX_LEVEL, cost, curve, levelFor, totalAt } from "../exp";
import { t } from "../i18n";
import type { PartyMagic } from "../types";

const W = 320;
const H = 150;
const L = 8;
const R = 8;
const T = 18;
const B = 18;
const IW = W - L - R;
const IH = H - T - B;
const TOP = totalAt(MAX_LEVEL);

const px = (level: number): number => L + ((level - 1) / (MAX_LEVEL - 1)) * IW;
const py = (exp: number): number => T + IH - (exp / TOP) * IH;

export const kindText = (k: "light" | "dark"): string => (k === "light" ? t("Light") : t("Dark"));

/** Light is a circle, dark a diamond, so the two differ without colour. */
function Shape({ kind, x, y }: { kind: "light" | "dark"; x: number; y: number }) {
  return kind === "light" ? (
    <circle class="shape light" cx={x} cy={y} r={5} />
  ) : (
    <rect class="shape dark" x={x - 4} y={y - 4} width={8} height={8} transform={`rotate(45 ${x} ${y})`} />
  );
}

const POINTS = curve()
  .map((p) => `${px(p.level).toFixed(1)},${py(p.exp).toFixed(1)}`)
  .join(" ");

export function ExpGraph({ magic, exp, level, iconUrl }: { magic: PartyMagic[]; exp?: number; level?: number; iconUrl: (rel: string) => string }) {
  const [sel, setSel] = useState<PartyMagic | null>(null);
  const reached = level ?? (exp !== undefined ? levelFor(exp) : undefined);
  const now = (() => {
    if (exp === undefined) return null;
    const l = levelFor(exp);
    const frac = l < MAX_LEVEL ? (exp - totalAt(l)) / cost(l) : 0;
    return { x: px(l + frac), y: py(Math.min(exp, TOP)) };
  })();
  const label = (m: PartyMagic) => t("{name}, {kind}, level {n}", { name: m.name, kind: kindText(m.kind), n: m.level });
  const pick = (m: PartyMagic) => setSel(m);
  return (
    <div>
      <svg class="exp-graph" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={t("Experience curve")}>
        <line class="axis" x1={L} y1={T + IH} x2={W - R} y2={T + IH} />
        <line class="axis" x1={L} y1={T} x2={L} y2={T + IH} />
        <polyline class="curve" points={POINTS} />
        <text x={L} y={H - 4}>1</text>
        <text x={W - R} y={H - 4} text-anchor="end">{MAX_LEVEL}</text>
        {magic.map((m) => {
          const x = px(m.level);
          const y = py(totalAt(m.level));
          const todo = reached !== undefined && m.level > reached;
          return (
            <g
              key={`${m.kind}${m.id}`}
              class={`mark${todo ? " todo" : ""}`}
              tabIndex={0}
              role="button"
              aria-label={label(m)}
              onClick={() => pick(m)}
              onMouseEnter={() => pick(m)}
              onFocus={() => pick(m)}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pick(m);
                }
              }}
            >
              <title>{label(m)}</title>
              <circle cx={x} cy={y} r={9} fill="transparent" />
              <Shape kind={m.kind} x={x} y={y} />
              {m.icon && <image href={iconUrl(m.icon)} x={x - 6} y={y - 6} width={12} height={12} pointer-events="none" />}
            </g>
          );
        })}
        {now && <circle class="now" cx={now.x} cy={now.y} r={4} data-testid="exp-now" />}
      </svg>
      <div class="muted small" aria-live="polite" style={{ minHeight: "1.4em" }}>
        {sel ? `${label(sel)}${sel.echoes !== undefined ? `, ${t("Echoes: {n}", { n: sel.echoes })}` : ""}` : ""}
      </div>
    </div>
  );
}
