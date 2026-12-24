import { withBase } from "./base";
import type { PackStrings } from "./packstrings";
import type { ImageArg } from "./creations";
import type { SeenPatch, SeenStore } from "./seen";
import type {
  Aggregate, AppConfig, CloudSaves, Creation, CreationList, Day, Device, GameData, GameSummary, PairInfo, Quota, Shot,
  Timeline, User,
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

// Replies asked for ahead of the page that reads them (preload.ts): the page's own call takes them, once.
const PRIMED_MS = 5_000;
const primed = new Map<string, { p: Promise<unknown>; done: number }>();
let priming = false;

/** Runs GETs of `api` so that the next same call gets their reply. */
export function prime<T>(ask: () => Promise<T>): Promise<T> {
  priming = true;
  try {
    return ask();
  } finally {
    priming = false;
  }
}

export function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Anything that writes may change what was read before.
  if (method !== "GET") {
    primed.clear();
    return request<T>(method, path, body);
  }
  const hit = primed.get(path);
  if (!priming) primed.delete(path);
  if (hit && (!hit.done || Date.now() - hit.done < PRIMED_MS)) return hit.p as Promise<T>;
  const p = request<T>(method, path);
  if (priming) {
    const e = { p: p as Promise<unknown>, done: 0 };
    const end = () => void (e.done = Date.now());
    p.then(end, end);
    primed.set(path, e);
  }
  return p;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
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
  eraseProgress: () => call<unknown>("DELETE", "/api/v1/me/progress"),
  games: async () => list<GameSummary>(await call("GET", "/api/v1/games"), "games"),
  game: (id: string, spoilers?: boolean) => call<GameData>("GET", `/api/v1/games/${enc(id)}${spoilers ? "?spoilers=1" : ""}`),
  screenshots: async (id: string): Promise<{ shots: Shot[]; quota?: Quota }> => {
    const v = await call<any>("GET", `/api/v1/games/${enc(id)}/screenshots`);
    return { shots: list<Shot>(v, "screenshots"), quota: v && !Array.isArray(v) ? v.quota : undefined };
  },
  deleteScreenshot: (id: string) => call<unknown>("DELETE", `/api/v1/screenshots/${enc(id)}`),
  devices: async () => list<Device>(await call("GET", "/api/v1/devices"), "devices"),
  saves: async () => list<CloudSaves>(await call("GET", "/api/v1/saves"), "games"),
  restoreSave: (game: string, rev: number) => call<{ rev: number }>("POST", `/api/v1/saves/${enc(game)}/${rev}/restore`),
  renameDevice: (id: string, name: string) => call<{ name: string }>("PATCH", `/api/v1/devices/${enc(id)}`, { name }),
  unpair: (id: string) => call<unknown>("DELETE", `/api/v1/devices/${enc(id)}`),
  pairInfo: (code: string) => call<PairInfo>("GET", `/api/v1/pair/${enc(code)}`),
  claim: (code: string) => call<unknown>("POST", "/api/v1/pair/claim", { pair_code: code }),
  browse: async () => list<GameSummary>(await call("GET", "/api/v1/browse"), "games"),
  browseGame: (id: string, variant: string | undefined, spoilers: boolean) =>
    call<GameData>("GET", `/api/v1/browse/${enc(id)}?${new URLSearchParams({ ...(variant ? { variant } : {}), ...(spoilers ? { spoilers: "1" } : {}) })}`),
  packStrings: (url: string) => call<PackStrings>("GET", url),
  logout: () => call<unknown>("POST", "/auth/logout"),
  deleteAccount: () => call<unknown>("DELETE", "/api/v1/me"),
  // Creations (spec 3.6): the caller's pool. Owner routes need a session.
  creations: (g: string) => call<{ items: Creation[]; max: number }>("GET", `/api/v1/games/${enc(g)}/creations`),
  createCreation: (g: string, kind: string, data: Record<string, unknown>, image?: ImageArg) =>
    call<{ item: Creation }>("POST", `/api/v1/games/${enc(g)}/creations`, { kind, data, image }),
  updateCreation: (g: string, id: string, patch: { data?: Record<string, unknown>; image?: ImageArg }) =>
    call<{ item: Creation }>("PATCH", `/api/v1/games/${enc(g)}/creations/${enc(id)}`, patch),
  publishCreation: (g: string, id: string, tags: string[]) =>
    call<{ item: Creation }>("POST", `/api/v1/games/${enc(g)}/creations/${enc(id)}/publish`, { tags }),
  copyCreation: (g: string, id: string) => call<{ item: Creation }>("POST", `/api/v1/games/${enc(g)}/creations/${enc(id)}/copy`),
  sharePhoto: (g: string, shotId: string, ui: boolean, tags: string[]) =>
    call<{ item: Creation }>("POST", `/api/v1/games/${enc(g)}/creations/photo`, { shot_id: shotId, ui, tags }),
  deleteCreation: (g: string, id: string) => call<{ ok: true }>("DELETE", `/api/v1/games/${enc(g)}/creations/${enc(id)}`),
  // The Showcase: public, guests included. Votes need a session.
  showcase: (
    g: string,
    q: { kind?: string; tags?: string[]; sort?: "top" | "new"; limit?: number; offset?: number } = {},
  ) => {
    const p = new URLSearchParams();
    if (q.kind) p.set("kind", q.kind);
    if (q.tags?.length) p.set("tags", q.tags.join(","));
    if (q.sort) p.set("sort", q.sort);
    if (q.limit !== undefined) p.set("limit", String(q.limit));
    if (q.offset) p.set("offset", String(q.offset));
    const s = p.toString();
    return call<CreationList>("GET", `/api/v1/games/${enc(g)}/showcase${s ? `?${s}` : ""}`);
  },
  showcaseTags: async (g: string, kind?: string): Promise<Record<string, number>> => {
    const v = await call<{ counts: Record<string, number> }>("GET", `/api/v1/games/${enc(g)}/showcase/tags${kind ? `?kind=${enc(kind)}` : ""}`);
    return v.counts ?? {};
  },
  showcaseItem: async (g: string, id: string): Promise<Creation> => (await call<{ item: Creation }>("GET", `/api/v1/games/${enc(g)}/showcase/${enc(id)}`)).item,
  /** value 1 up, -1 down, 0 takes the vote back. `deleted` when the score fell to the deletion mark. */
  vote: (g: string, id: string, value: 1 | -1 | 0) =>
    call<{ item?: Creation; deleted?: boolean }>("POST", `/api/v1/games/${enc(g)}/showcase/${enc(id)}/vote`, { value }),
};

export const loginUrl = (next: string, dev = false, name = "player") =>
  dev
    ? `/auth/dev/login?name=${enc(name)}&next=${enc(next)}`
    : `/auth/discord/login?next=${enc(next)}`;

/** The hash makes the address the save's own: revisions are numbered per account. */
export const savePreviewUrl = (gameId: string, rev: number, hash: string) => `/api/v1/saves/${enc(gameId)}/${rev}/preview?v=${enc(hash)}`;

export const packUrl = (gameId: string, rel: string) =>
  /^(https?:)?\/\//.test(rel) ? rel : withBase(rel.startsWith("/") ? rel : `/packs/${enc(gameId)}/${rel.replace(/^\.?\//, "")}`);
