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
