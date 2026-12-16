// Last fetched data lives in localStorage so the app can show it offline.
// Screenshot lists are intentionally never stored (their URLs expire).
import { BASE } from "./base";
const PREFIX = `rcomp:v1${BASE}:`;

export interface Cached<T> {
  at: number;
  data: T;
}

export function cacheGet<T>(key: string): Cached<T> | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as Cached<T>) : null;
  } catch {
    return null;
  }
}

export function cacheSet<T>(key: string, data: T): number {
  const at = Date.now();
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ at, data }));
  } catch {
    /* quota or private mode: run uncached */
  }
  return at;
}

export function cacheClear(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}
