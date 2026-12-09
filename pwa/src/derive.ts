// Values a pack reads out of a blob the game reports (spec 4.4). Pure and free of imports:
// pwa/src/derive.ts is the same file, so a save opened in the browser gives the same numbers.

export interface Field {
  /** Byte offset in the blob. */
  at: number;
  /** Little endian; `bits` counts the set bits of a run of `bits` bits. Default u8. */
  type?: "u8" | "u16" | "u32" | "bits";
  /** Bits to drop below the field (for `bits`: where the run starts). */
  shift?: number;
  /** Width of the field in bits; the whole integer when absent. */
  bits?: number;
}

export interface Read extends Field {
  blob: string;
  /** Records to go through, `stride` bytes apart; without it the field is read once. */
  count?: number;
  stride?: number;
  /** Where the blob itself keeps how many of the `count` records are in use; several fields are added up. */
  count_from?: Field | Field[];
  /** What to make of the records: how many are within min..max (default), the largest, or the sum. */
  agg?: "count" | "max" | "sum";
  min?: number;
  max?: number;
  /** Multiplies the result. */
  scale?: number;
  /** More reads added to this one (hours and minutes of a play time). */
  plus?: Read[];
}

const WIDTH = { u8: 1, u16: 2, u32: 4 } as const;

function field(b: Uint8Array, f: Field, base: number): number | undefined {
  const at = f.at + base;
  if (f.type === "bits") {
    const from = at * 8 + (f.shift ?? 0);
    const n = f.bits ?? 8;
    if (at < 0 || from + n > b.length * 8) return undefined;
    let set = 0;
    for (let i = from; i < from + n; i++) set += (b[i >> 3] >> (i & 7)) & 1;
    return set;
  }
  const w = WIDTH[f.type ?? "u8"];
  if (at < 0 || at + w > b.length) return undefined;
  let v = 0;
  for (let i = w - 1; i >= 0; i--) v = v * 256 + b[at + i];
  v = Math.floor(v / 2 ** (f.shift ?? 0));
  return f.bits === undefined ? v : v % 2 ** f.bits;
}

/** The value, or undefined when the blob is missing or too short. */
export function readValue(blobs: Record<string, Uint8Array | undefined>, r: Read): number | undefined {
  const b = blobs[r.blob];
  if (!b) return undefined;
  let v: number | undefined;
  if (r.count === undefined) {
    v = field(b, r, 0);
    if (v !== undefined && (r.min !== undefined || r.max !== undefined)) v = v >= (r.min ?? -Infinity) && v <= (r.max ?? Infinity) ? 1 : 0;
  } else {
    let used = r.count;
    if (r.count_from) {
      used = 0;
      for (const f of [r.count_from].flat()) {
        const n = field(b, f, 0);
        if (n === undefined) return undefined;
        used += n;
      }
    }
    v = 0;
    for (let i = 0; i < Math.min(used, r.count); i++) {
      const x = field(b, r, i * (r.stride ?? 1));
      if (x === undefined) return undefined;
      if (r.agg === "max") v = Math.max(v, x);
      else if (r.agg === "sum") v += x;
      else if (x >= (r.min ?? 1) && x <= (r.max ?? Infinity)) v++;
    }
  }
  if (v === undefined) return undefined;
  v *= r.scale ?? 1;
  for (const p of r.plus ?? []) {
    const x = readValue(blobs, p);
    if (x === undefined) return undefined;
    v += x;
  }
  return v;
}

/** Where a blob holds the game's flag bitset, so markers and pages can test flags (spec 4). */
export interface FlagRead {
  blob: string;
  at: number;
  bytes: number;
  first: number;
}

export function readFlags(blobs: Record<string, Uint8Array | undefined>, f: FlagRead): Uint8Array | undefined {
  const b = blobs[f.blob];
  return b && f.at + f.bytes <= b.length ? b.subarray(f.at, f.at + f.bytes) : undefined;
}

export interface Derivable {
  id: string;
  total?: number;
  read?: Read;
}

/** A milestone is done once its value reaches `total` (1 without one). */
export function readMilestone(blobs: Record<string, Uint8Array | undefined>, m: Derivable): { done: boolean; progress: number } | undefined {
  const v = m.read && readValue(blobs, m.read);
  if (v === undefined) return undefined;
  const total = m.total && m.total > 0 ? m.total : 0;
  return { done: v >= (total || 1), progress: total ? Math.min(v, total) : 0 };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): boolean => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const optInt = (v: unknown, lo: number, hi: number): boolean => v === undefined || isInt(v, lo, hi);
const optNum = (v: unknown): boolean => v === undefined || (typeof v === "number" && Number.isFinite(v));
const MAX_AT = 1 << 20;

function fieldOk(f: unknown): boolean {
  if (!isObj(f) || !isInt(f.at, 0, MAX_AT)) return false;
  if (f.type !== undefined && !["u8", "u16", "u32", "bits"].includes(f.type as string)) return false;
  const top = f.type === "bits" ? 65536 : 32;
  return optInt(f.shift, 0, top) && optInt(f.bits, 1, top);
}

const countOk = (f: unknown): boolean => (Array.isArray(f) ? f.length > 0 && f.length <= 4 && f.every(fieldOk) : fieldOk(f));

/** Checks a pack's `read`; nesting is one level deep. */
export function readOk(r: unknown, nested = false): boolean {
  if (!isObj(r) || !fieldOk(r) || typeof r.blob !== "string" || !/^[a-z0-9_-]{1,32}$/.test(r.blob)) return false;
  if (!optInt(r.count, 1, 65536) || !optInt(r.stride, 1, 65536) || (r.count_from !== undefined && !countOk(r.count_from))) return false;
  if (r.agg !== undefined && !["count", "max", "sum"].includes(r.agg as string)) return false;
  if (!optNum(r.min) || !optNum(r.max) || !optNum(r.scale)) return false;
  return r.plus === undefined || (!nested && Array.isArray(r.plus) && r.plus.length <= 8 && r.plus.every((p) => readOk(p, true)));
}

export const flagReadOk = (f: unknown): boolean =>
  isObj(f) && typeof f.blob === "string" && /^[a-z0-9_-]{1,32}$/.test(f.blob) && isInt(f.at, 0, MAX_AT) && isInt(f.bytes, 1, 4096) && isInt(f.first, 0, 1_000_000);
