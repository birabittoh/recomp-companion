// Experience curve of the game (sub_821E8308), verified against the game.
export const MAX_LEVEL = 99;
export const MAX_EXP = 99_999_999;

/** The one place the recurrence lives. Float32 like the game; every value stays exact. */
function costs(): number[] {
  let c = 200;
  let inc = 10;
  let step = 45;
  const out: number[] = [];
  for (let l = 1; l < MAX_LEVEL; l++) {
    out.push(Math.trunc(c));
    c = Math.fround(c + inc);
    inc = Math.fround(inc + step);
    step = Math.fround(step + 9);
  }
  return out;
}

const COSTS = costs();
/** TOTALS[l - 1] is the EXP at which level l starts; capped at MAX_EXP. */
const TOTALS: number[] = [0];
for (const c of COSTS) TOTALS.push(Math.min(MAX_EXP, TOTALS[TOTALS.length - 1] + c));

const clampLevel = (level: number): number => Math.min(MAX_LEVEL, Math.max(1, Math.floor(level)));

/** EXP to go from `level` to the next one; 0 at the cap. */
export const cost = (level: number): number => (level >= MAX_LEVEL ? 0 : COSTS[clampLevel(level) - 1]);

/** Total EXP at which `level` starts. */
export const totalAt = (level: number): number => TOTALS[clampLevel(level) - 1];

/** Level reached with `exp` total EXP. */
export function levelFor(exp: number): number {
  let l = 1;
  while (l < MAX_LEVEL && TOTALS[l] <= exp) l++;
  return l;
}

/** EXP still needed for the next level; null at the cap. */
export const toNext = (exp: number): number | null => {
  const l = levelFor(exp);
  return l >= MAX_LEVEL ? null : TOTALS[l] - exp;
};

/** One point per level, 1..99. */
export const curve = (): { level: number; exp: number }[] => TOTALS.map((exp, i) => ({ level: i + 1, exp }));
