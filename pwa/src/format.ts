import type { Unit } from "./types";

const nf = (max = 0) => new Intl.NumberFormat("en-US", { maximumFractionDigits: max });

export function formatSeconds(v: number): string {
  const s = Math.max(0, Math.floor(v));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${s}s`;
}

/** Distance values are metres. */
export function formatDistance(v: number): string {
  const a = Math.abs(v);
  if (a >= 1000) return `${nf(a >= 100000 ? 0 : 1).format(v / 1000)} km`;
  return `${nf(0).format(v)} m`;
}

export function formatStat(value: number | undefined | null, unit?: Unit | string): string {
  if (value === undefined || value === null || Number.isNaN(value)) return "-";
  switch (unit) {
    case "seconds":
      return formatSeconds(value);
    case "currency":
      return nf(0).format(Math.round(value));
    case "percent":
      return `${nf(1).format(value)}%`;
    case "distance":
      return formatDistance(value);
    case "count":
      return nf(0).format(Math.round(value));
    default:
      return nf(2).format(value);
  }
}

export function formatDate(unix: number, now = Date.now()): string {
  const d = new Date(unix * 1000);
  const diff = now / 1000 - unix;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

export function presenceLabel(p: { online?: boolean; playing?: boolean; last_seen?: number | null } | undefined, now = Date.now()): string {
  if (p?.online) return p.playing ? "Playing now" : "Online";
  return p?.last_seen ? `Last seen ${formatDate(p.last_seen, now)}` : "Not seen yet";
}

const nfInt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Big number plus a small unit, for daily deltas ("+65" "minutes"). */
export function deltaParts(delta: number, unit?: string): { num: string; unit: string } {
  const sign = delta < 0 ? "-" : "+";
  const a = Math.abs(delta);
  switch (unit) {
    case "seconds": {
      if (a < 60) return { num: `${sign}${Math.round(a)}`, unit: "seconds" };
      const m = Math.round(a / 60);
      if (m < 600) return { num: `${sign}${m}`, unit: m === 1 ? "minute" : "minutes" };
      return { num: `${sign}${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`, unit: "" };
    }
    case "distance":
      return a >= 1000 ? { num: `${sign}${(a / 1000).toFixed(a >= 100000 ? 0 : 1)}`, unit: "km" } : { num: `${sign}${Math.round(a)}`, unit: "m" };
    case "percent":
      return { num: `${sign}${(+a.toFixed(1)).toString()}`, unit: "%" };
    default:
      return { num: `${sign}${nfInt.format(Math.round(a))}`, unit: "" };
  }
}

/** "2026-11-24" as a long local date. Parsed as a calendar day, never shifted by the time zone. */
export function formatDay(date: string, locale?: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(y, m - 1, d));
}

export function formatDayShort(date: string, locale?: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(Date.UTC(y, m - 1, d));
}

export const formatClock = (unix: number, locale?: string, timeZone?: string) =>
  new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(unix * 1000);

export const formatDateTime = (unix: number, locale?: string, timeZone?: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone }).format(unix * 1000);
