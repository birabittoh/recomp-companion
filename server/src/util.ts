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
  ) {
    super(code);
  }
}

// Sliding window limiter keyed by an arbitrary string.
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private now: () => number) {}
  /** Returns true when the hit is allowed. */
  allow(key: string, max: number, windowMs = 60_000): boolean {
    const t = this.now();
    const arr = (this.hits.get(key) ?? []).filter((x) => t - x < windowMs);
    if (arr.length >= max) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(t);
    this.hits.set(key, arr);
    return true;
  }
  prune(windowMs = 60_000): void {
    const t = this.now();
    for (const [k, v] of this.hits) {
      if (!v.some((x) => t - x < windowMs)) this.hits.delete(k);
    }
  }
}
