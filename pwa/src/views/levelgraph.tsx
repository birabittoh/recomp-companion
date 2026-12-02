import { useState } from "preact/hooks";
import type { Curve } from "../levels";
import { t } from "../i18n";
import { pt } from "../packstrings";
import type { Ability, AbilityKind } from "../types";

const W = 320;
const H = 150;
const L = 8;
const R = 8;
const T = 18;
const B = 18;
const IW = W - L - R;
const IH = H - T - B;

/** A mark's shape tells kinds apart without colour; the colour comes from the pack. */
export function Shape({ kind, x, y, r = 5 }: { kind?: AbilityKind; x: number; y: number; r?: number }) {
  const style = kind?.color ? { fill: kind.color } : undefined;
  switch (kind?.shape) {
    case "diamond":
      return <rect class="shape" style={style} x={x - r * 0.8} y={y - r * 0.8} width={r * 1.6} height={r * 1.6} transform={`rotate(45 ${x} ${y})`} />;
    case "square":
      return <rect class="shape" style={style} x={x - r * 0.9} y={y - r * 0.9} width={r * 1.8} height={r * 1.8} />;
    case "triangle":
      return <polygon class="shape" style={style} points={`${x},${y - r} ${x + r},${y + r * 0.8} ${x - r},${y + r * 0.8}`} />;
    default:
      return <circle class="shape" style={style} cx={x} cy={y} r={r} />;
  }
}

/** Experience against level with each ability placed at the level it is learned. */
export function LevelGraph({ curve, abilities, kinds, fieldText, exp, level, iconUrl }: {
  curve: Curve;
  abilities: Ability[];
  kinds: AbilityKind[];
  fieldText: (a: Ability) => string;
  exp?: number;
  level?: number;
  iconUrl: (rel: string) => string;
}) {
  const [sel, setSel] = useState<Ability | null>(null);
  const top = curve.totalAt(curve.max) || 1;
  const px = (l: number): number => L + ((l - 1) / Math.max(1, curve.max - 1)) * IW;
  const py = (e: number): number => T + IH - (e / top) * IH;
  const points = curve
    .points()
    .map((p) => `${px(p.level).toFixed(1)},${py(p.exp).toFixed(1)}`)
    .join(" ");
  const kindOf = (a: Ability) => kinds.find((k) => k.id === a.kind);
  const reached = level ?? (exp !== undefined ? curve.levelFor(exp) : undefined);
  const now = (() => {
    if (exp === undefined) return null;
    const l = curve.levelFor(exp);
    const c = curve.cost(l);
    const frac = l < curve.max && c > 0 ? (exp - curve.totalAt(l)) / c : 0;
    return { x: px(l + frac), y: py(Math.min(exp, top)) };
  })();
  const label = (a: Ability) => {
    const k = kindOf(a);
    return k ? t("{name}, {kind}, level {n}", { name: a.name, kind: pt(k.title), n: a.level }) : t("{name}, level {n}", { name: a.name, n: a.level });
  };
  return (
    <div>
      <svg class="exp-graph" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={t("Level curve")}>
        <line class="axis" x1={L} y1={T + IH} x2={W - R} y2={T + IH} />
        <line class="axis" x1={L} y1={T} x2={L} y2={T + IH} />
        <polyline class="curve" points={points} />
        <text x={L} y={H - 4}>1</text>
        <text x={W - R} y={H - 4} text-anchor="end">{curve.max}</text>
        {abilities.map((a) => {
          const x = px(a.level);
          const y = py(curve.totalAt(a.level));
          const todo = reached !== undefined && a.level > reached;
          return (
            <g
              key={`${a.kind ?? ""}${a.id}`}
              class={`mark${todo ? " todo" : ""}`}
              tabIndex={0}
              role="button"
              aria-label={label(a)}
              onClick={() => setSel(a)}
              onMouseEnter={() => setSel(a)}
              onFocus={() => setSel(a)}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSel(a);
                }
              }}
            >
              <title>{label(a)}</title>
              <circle cx={x} cy={y} r={9} fill="transparent" />
              <Shape kind={kindOf(a)} x={x} y={y} />
              {a.icon && <image href={iconUrl(a.icon)} x={x - 6} y={y - 6} width={12} height={12} pointer-events="none" />}
            </g>
          );
        })}
        {now && <circle class="now" cx={now.x} cy={now.y} r={4} data-testid="exp-now" />}
      </svg>
      <div class="muted small" aria-live="polite" style={{ minHeight: "1.4em" }}>
        {sel ? [label(sel), fieldText(sel)].filter(Boolean).join(", ") : ""}
      </div>
    </div>
  );
}
