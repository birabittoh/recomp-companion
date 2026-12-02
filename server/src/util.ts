import crypto from "node:crypto";

export const ID_RE = /^[a-z0-9_.:-]{1,64}$/;
export const GAME_RE = /^[a-z0-9_-]{1,64}$/;

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const sha256Hex = (s: string | Buffer): string =>
  crypto.createHash("sha256").update(s).digest("hex");
export const randomHex = (n: number): string => crypto.randomBytes(n).toString("hex");
export const randomB64u = (n: number): string => crypto.randomBytes(n).toString("base64url");

export function newPairCode(): string {
  const b = crypto.randomBytes(8);
  let out = "";
  for (const x of b) out += B32[x & 31];
  return out;
}

// Crockford normalisation: case-insensitive, dash and spaces ignored, O->0, I/L->1.
export function normalizePairCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const c = raw.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(c) ? c : null;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    /** Seconds, sent as Retry-After. */
    public retryAfter?: number,
  ) {
    super(code);
  }
}

export const rateLimited = (waitMs: number, code = "rate_limited"): HttpError => new HttpError(429, code, Math.max(1, Math.ceil(waitMs / 1000)));

/** Map that forgets its least recently touched key past `max`, so spoofed keys cannot grow it. */
class Lru<V> extends Map<string, V> {
  constructor(private max: number) {
    super();
  }
  touch(k: string, v: V): void {
    this.delete(k);
    super.set(k, v);
    if (this.size > this.max) this.delete(this.keys().next().value as string);
  }
}

/**
 * Two limiters keyed by arbitrary strings: an exact sliding window log for the
 * small budgets, and token buckets (constant memory per key) for the large ones.
 */
export class RateLimiter {
  private hits: Lru<number[]>;
  private buckets: Lru<{ n: number; t: number; w: number }>;
  constructor(
    private now: () => number,
    maxKeys = 50_000,
  ) {
    this.hits = new Lru(maxKeys);
    this.buckets = new Lru(maxKeys);
  }
  get size(): number {
    return this.hits.size + this.buckets.size;
  }
  /** Sliding window: 0 when the hit is allowed, else ms until it would be. */
  hit(key: string, max: number, windowMs = 60_000): number {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < windowMs);
    if (arr.length >= max) {
      this.hits.touch(key, arr);
      return arr.length ? arr[0] + windowMs - t : windowMs;
    }
    arr.push(t);
    this.hits.touch(key, arr);
    return 0;
  }
  allow(key: string, max: number, windowMs = 60_000): boolean {
    return this.hit(key, max, windowMs) === 0;
  }
  /** Throws a 429 with Retry-After when the sliding window is full. */
  check(key: string, max: number, windowMs = 60_000): void {
    const w = this.hit(key, max, windowMs);
    if (w) throw rateLimited(w);
  }
  /** Token bucket of `max` refilled over `windowMs`: 0 when allowed, else ms until a token. A max of 0 disables it. */
  take(key: string, max: number, windowMs = 60_000): number {
    if (max <= 0) return 0;
    const t = this.now();
    const b = this.buckets.get(key);
    const n = b ? Math.min(max, b.n + ((t - b.t) * max) / windowMs) : max;
    if (n < 1) {
      this.buckets.touch(key, { n, t, w: windowMs });
      return Math.ceil(((1 - n) * windowMs) / max);
    }
    this.buckets.touch(key, { n: n - 1, t, w: windowMs });
    return 0;
  }
  budget(key: string, max: number, windowMs = 60_000): void {
    const w = this.take(key, max, windowMs);
    if (w) throw rateLimited(w);
  }
  /** Ms until the bucket has a token again, without taking one; 0 when it has. */
  empty(key: string, max: number, windowMs = 60_000): number {
    const b = this.buckets.get(key);
    if (!b || max <= 0) return 0;
    const n = Math.min(max, b.n + ((this.now() - b.t) * max) / windowMs);
    return n >= 1 ? 0 : Math.ceil(((1 - n) * windowMs) / max);
  }
  prune(windowMs = 60_000): void {
    const t = this.now();
    for (const [k, v] of this.hits) if (!v.some((x) => t - x < windowMs)) this.hits.delete(k);
    for (const [k, b] of this.buckets) if (t - b.t >= b.w) this.buckets.delete(k);
  }
}

/** Counts simultaneous holders; `enter` returns false at the cap. A cap of 0 disables it. */
export class Gate {
  private n = new Map<string, number>();
  constructor(private max: number) {}
  enter(key = ""): boolean {
    const v = this.n.get(key) ?? 0;
    if (this.max > 0 && v >= this.max) return false;
    this.n.set(key, v + 1);
    return true;
  }
  leave(key = ""): void {
    const v = (this.n.get(key) ?? 1) - 1;
    if (v > 0) this.n.set(key, v);
    else this.n.delete(key);
  }
  count(key = ""): number {
    return this.n.get(key) ?? 0;
  }
}
