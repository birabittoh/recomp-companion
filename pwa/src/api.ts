import { withBase } from "./base";
import type { PackStrings } from "./packstrings";
import type { SeenPatch, SeenStore } from "./seen";
import type {
  Aggregate, AppConfig, CloudSaves, Day, Device, GameData, GameSummary, PairInfo, Quota, Shot, Timeline, User,
} from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
  get unauthorized() {
    return this.status === 401;
  }
}

/** True when the request never reached the server (offline, DNS, CORS). */
export const isNetworkError = (e: unknown) => !(e instanceof ApiError);

// After a 429 every call waits out the server's Retry-After instead of retrying hot.
let coolUntil = 0;
/** Ms left before the server accepts calls again after a 429; 0 when it does. */
export const cooldownMs = (now = Date.now()) => Math.max(0, coolUntil - now);

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (cooldownMs()) throw new ApiError(429, "rate_limited");
  const res = await fetch(withBase(path), {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try {
    // The server names its own files and pictures from its root.
    json = JSON.parse(await res.text(), (_k, v) => (typeof v === "string" && (v.startsWith("/packs/") || v.startsWith("/api/v1/")) ? withBase(v) : v));
  } catch {
    /* empty body */
  }
  if (res.status === 429) {
    const s = Number(res.headers.get("retry-after"));
    coolUntil = Date.now() + 1000 * (Number.isFinite(s) && s > 0 ? Math.min(s, 300) : 10);
  }
  if (!res.ok || (json && json.ok === false)) {
    throw new ApiError(res.status, (json && json.error) || `http_${res.status}`);
  }
  return json as T;
}

const enc = encodeURIComponent;
const list = <T>(v: any, key: string): T[] => (Array.isArray(v) ? v : Array.isArray(v?.[key]) ? v[key] : []);

export const api = {
  config: () => call<AppConfig>("GET", "/api/v1/config"),
  me: async (): Promise<User> => {
    const v = await call<{ user: User; settings?: { spoilers: boolean } }>("GET", "/api/v1/me");
    return { ...v.user, settings: v.settings ?? v.user.settings };
  },
  setSettings: (settings: { spoilers?: boolean; share_stats?: boolean }) => call<unknown>("PATCH", "/api/v1/me", { settings }),
  days: async (id: string, limit = 90) => list<Day>(await call("GET", `/api/v1/games/${enc(id)}/days?limit=${limit}`), "days"),
  timeline: (id: string, date?: string) =>
    call<Timeline>("GET", `/api/v1/games/${enc(id)}/timeline${date ? `?date=${enc(date)}` : ""}`),
  seen: (id: string) => call<{ seen: SeenStore | null }>("GET", `/api/v1/games/${enc(id)}/seen`),
  setSeen: (id: string, patch: SeenPatch) => call<unknown>("PATCH", `/api/v1/games/${enc(id)}/seen`, patch),
  aggregate: (id: string) => call<Aggregate>("GET", `/api/v1/games/${enc(id)}/aggregate`),
  games: async () => list<GameSummary>(await call("GET", "/api/v1/games"), "games"),
  game: (id: string) => call<GameData>("GET", `/api/v1/games/${enc(id)}`),
  screenshots: async (id: string): Promise<{ shots: Shot[]; quota?: Quota }> => {
    const v = await call<any>("GET", `/api/v1/games/${enc(id)}/screenshots`);
    return { shots: list<Shot>(v, "screenshots"), quota: v && !Array.isArray(v) ? v.quota : undefined };
  },
  deleteScreenshot: (id: string) => call<unknown>("DELETE", `/api/v1/screenshots/${enc(id)}`),
  devices: async () => list<Device>(await call("GET", "/api/v1/devices"), "devices"),
  saves: async () => list<CloudSaves>(await call("GET", "/api/v1/saves"), "games"),
  restoreSave: (game: string, rev: number) => call<{ rev: number }>("POST", `/api/v1/saves/${enc(game)}/${rev}/restore`),
  unpair: (id: string) => call<unknown>("DELETE", `/api/v1/devices/${enc(id)}`),
  pairInfo: (code: string) => call<PairInfo>("GET", `/api/v1/pair/${enc(code)}`),
  claim: (code: string) => call<unknown>("POST", "/api/v1/pair/claim", { pair_code: code }),
  browse: async () => list<GameSummary>(await call("GET", "/api/v1/browse"), "games"),
  browseGame: (id: string, variant: string | undefined, spoilers: boolean) =>
    call<GameData>("GET", `/api/v1/browse/${enc(id)}?${new URLSearchParams({ ...(variant ? { variant } : {}), ...(spoilers ? { spoilers: "1" } : {}) })}`),
  packStrings: (url: string) => call<PackStrings>("GET", url),
  logout: () => call<unknown>("POST", "/auth/logout"),
  deleteAccount: () => call<unknown>("DELETE", "/api/v1/me"),
};

export const loginUrl = (next: string, dev = false, name = "player") =>
  dev
    ? `/auth/dev/login?name=${enc(name)}&next=${enc(next)}`
    : `/auth/discord/login?next=${enc(next)}`;

export const packUrl = (gameId: string, rel: string) =>
  /^(https?:)?\/\//.test(rel) ? rel : withBase(rel.startsWith("/") ? rel : `/packs/${enc(gameId)}/${rel.replace(/^\.?\//, "")}`);
