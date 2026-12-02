/**
 * A level curve from a roster page's `levels`: levels[i] is the total experience at which level
 * i + 1 starts, ascending, the first one 0.
 */
export interface Curve {
  max: number;
  /** Total experience at which `level` starts. */
  totalAt: (level: number) => number;
  /** Experience to go from `level` to the next one; 0 at the cap. */
  cost: (level: number) => number;
  /** Level reached with `exp` total experience. */
  levelFor: (exp: number) => number;
  /** Experience still needed for the next level; null at the cap. */
  toNext: (exp: number) => number | null;
  /** One point per level. */
  points: () => { level: number; exp: number }[];
}

export function curveOf(levels: number[] | undefined): Curve | null {
  if (!levels || levels.length < 2) return null;
  const max = levels.length;
  const clamp = (l: number) => Math.min(max, Math.max(1, Math.floor(l)));
  const totalAt = (l: number) => levels[clamp(l) - 1];
  const levelFor = (exp: number) => {
    let l = 1;
    while (l < max && levels[l] <= exp) l++;
    return l;
  };
  return {
    max,
    totalAt,
    cost: (l) => (l >= max ? 0 : levels[clamp(l)] - totalAt(l)),
    levelFor,
    toNext: (exp) => {
      const l = levelFor(exp);
      return l >= max ? null : levels[l] - exp;
    },
    points: () => levels.map((exp, i) => ({ level: i + 1, exp })),
  };
}
