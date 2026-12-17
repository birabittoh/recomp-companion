// In-memory creations and Showcase for the mock server, the routes of spec 3.6 ("Creations and showcase").
// One list serves every mock player: the signed-in one is "u1", the others are fixed names. Pictures are the
// placeholder art of the fixtures; looks are placeholder data with the shape the Sandbox reads.

import type { Pack, Shot } from "../src/types";
import { shotSvg } from "./fixtures.ts";

export interface MockReply { status: number; body: unknown; type?: string }

/** The signed-in mock player; the rest are published by fixed names. */
const ME = "u1";
const PEOPLE: Record<string, { name: string; avatar_url: string }> = {
  u2: { name: "Mira", avatar_url: "" },
  u3: { name: "Tomas", avatar_url: "" },
};
const SLOTS = ["torso", "legs", "face", "hair", "arms", "feet", "head", "weapon", "shield", "accessory"];
const MIME = ["image/webp", "image/jpeg", "image/png"];
const MAX_PER_USER = 100;
const DATA_MAX = 32 * 1024;
const THUMB_MAX = 64 * 1024;
const MAX_TAGS = 3;
/** The server's default: an entry whose score falls to this or below is deleted. */
const DELETE_SCORE = -10;

interface Picture { seed: number; w: number; h: number }
interface Stored {
  id: string;
  owner: string;
  kind: string;
  data: Record<string, unknown>;
  tags: string[];
  picture: Picture | null;
  ui: boolean;
  /** Photos: the screenshot id they were copied from. */
  source: string;
  created_at: number;
  updated_at: number;
  published_at: number | null;
  votes: Record<string, 1 | -1>;
}

const fail = (status: number, error: string): MockReply => ({ status, body: { ok: false, error } });
const done = (body: Record<string, unknown> = {}): MockReply => ({ status: 200, body: { ok: true, ...body } });
const now = () => Math.floor(Date.now() / 1000);

/** A look as the Sandbox saves it: `{ v: 1, look }` (companion app/creations.ts). */
const look = (female: boolean, n: number) => ({
  v: 1,
  look: {
    female,
    gear: Object.fromEntries(SLOTS.map((s) => [s, 0xffff])),
    skin: n % 8,
    eyes: (n * 3) % 8,
    hairColour: n % 10,
    height: 1,
    width: 1,
  },
});

/** Placeholder UI layer: a transparent PNG-like overlay, here a translucent bar over the picture. */
const uiSvg = (p: Picture) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${p.w}" height="${p.h}" viewBox="0 0 ${p.w} ${p.h}">` +
  `<rect width="${p.w}" height="${Math.round(p.h / 12)}" fill="#000" fill-opacity=".45"/>` +
  `<text x="12" y="${Math.round(p.h / 24) + 6}" font-family="sans-serif" font-size="${Math.round(p.h / 26)}" fill="#fff">HUD</text></svg>`;

export function creationsMock(opts: {
  gameId: string;
  pack: Pack;
  shots: () => Shot[];
  loggedIn: () => boolean;
  name: () => string;
}) {
  const base = `/api/v1/games/${opts.gameId}`;
  const sc = opts.pack.showcase;
  const KINDS = sc?.kinds ?? [];
  const TAGS = sc?.tags ?? [];
  let nextId = 100;
  let nextSeed = 500;
  const newId = () => `c${++nextId}`;

  const store: Stored[] = [
    { id: "c1", owner: ME, kind: "look", data: look(false, 1), tags: [], picture: { seed: 101, w: 512, h: 512 }, ui: false, source: "",
      created_at: now() - 3 * 86400, updated_at: now() - 86400, published_at: null, votes: {} },
    { id: "c2", owner: ME, kind: "look", data: look(true, 2), tags: ["room", "night"], picture: { seed: 102, w: 512, h: 512 }, ui: false, source: "",
      created_at: now() - 4 * 86400, updated_at: now() - 2 * 86400, published_at: now() - 2 * 86400, votes: { u2: 1, u3: 1 } },
    { id: "c3", owner: "u2", kind: "look", data: look(false, 3), tags: ["garden"], picture: { seed: 103, w: 512, h: 512 }, ui: false, source: "",
      created_at: now() - 5 * 86400, updated_at: now() - 86400, published_at: now() - 86400, votes: { [ME]: 1, u3: 1 } },
    { id: "c4", owner: "u3", kind: "look", data: look(true, 4), tags: ["building", "cozy"], picture: { seed: 104, w: 512, h: 512 }, ui: false, source: "",
      created_at: now() - 6 * 86400, updated_at: now() - 3 * 86400, published_at: now() - 3 * 86400, votes: { u2: -1 } },
    { id: "c5", owner: "u2", kind: "photo", data: {}, tags: ["garden", "night"], picture: { seed: 105, w: 960, h: 540 }, ui: true, source: "s3",
      created_at: now() - 86400, updated_at: now() - 86400, published_at: now() - 86400, votes: { [ME]: 1, u3: 1 } },
  ];

  const mine = (id: string) => store.find((c) => c.id === id && c.owner === ME);
  const find = (id: string) => store.find((c) => c.id === id);
  const visibleTo = (c: Stored) => c.published_at !== null || (opts.loggedIn() && c.owner === ME);
  const count = (owner: string) => store.filter((c) => c.owner === owner).length;
  const scoreOf = (c: Stored) => 1 + Object.values(c.votes).reduce((n, v) => n + v, 0);
  const inPackOrder = (tags: string[]) => TAGS.filter((t) => tags.includes(t));
  const author = (owner: string) => (owner === ME ? { name: opts.name(), avatar_url: "" } : PEOPLE[owner]);

  const view = (c: Stored, signedIn: boolean): Record<string, unknown> => {
    const published = c.published_at !== null;
    const votes = Object.values(c.votes);
    const up = votes.filter((v) => v > 0).length;
    const down = votes.filter((v) => v < 0).length;
    const out: Record<string, unknown> = {
      id: c.id,
      kind: c.kind,
      data: c.kind === "photo" ? {} : c.data,
      tags: published ? c.tags : [],
      created_at: c.created_at,
      updated_at: c.updated_at,
      published_at: c.published_at,
      image: c.picture ? { url: `${base}/showcase/${c.id}/image?v=${c.picture.seed}`, width: c.picture.w, height: c.picture.h } : null,
    };
    if (c.ui && c.picture) out.ui_url = `${base}/showcase/${c.id}/image?layer=ui&v=${c.picture.seed}`;
    if (published) Object.assign(out, { up, down, score: 1 + up - down, author: author(c.owner) });
    if (signedIn) Object.assign(out, { mine: c.owner === ME, my_vote: c.votes[ME] ?? 0 });
    if (signedIn && c.owner === ME && c.kind === "photo") out.source = c.source;
    return out;
  };

  // Tags: known ids only, at most three, no repeats.
  const tagsIn = (t: unknown): { list?: string[]; reply?: MockReply } => {
    if (!Array.isArray(t) || t.length > MAX_TAGS || new Set(t).size !== t.length || t.some((x) => typeof x !== "string" || !TAGS.includes(x)))
      return { reply: fail(400, "bad_tags") };
    return { list: [...t] };
  };

  const validData = (d: unknown): MockReply | null => {
    if (!d || typeof d !== "object" || Array.isArray(d)) return fail(400, "bad_data");
    if (JSON.stringify(d).length > DATA_MAX) return fail(413, "too_large");
    return null;
  };

  // A picture the client sent: undefined keeps the old one, null removes it, else a new one.
  const pictureIn = (img: any): { picture?: Picture | null; reply?: MockReply } => {
    if (img === undefined) return {};
    if (img === null) return { picture: null };
    if (!img || typeof img !== "object" || !MIME.includes(img.mime) || typeof img.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(img.data))
      return { reply: fail(400, "bad_image") };
    if (Math.floor((img.data.length * 3) / 4) > THUMB_MAX) return { reply: fail(413, "too_large") };
    return { picture: { seed: nextSeed++, w: 256, h: 256 } };
  };

  const listMine = (): MockReply =>
    done({
      items: store.filter((c) => c.owner === ME).sort((a, b) => b.updated_at - a.updated_at || (b.id > a.id ? 1 : -1)).map((c) => view(c, true)),
      max: MAX_PER_USER,
    });

  const create = (b: any): MockReply => {
    if (!KINDS.includes(b.kind)) return fail(400, "bad_kind");
    const d = validData(b.data);
    if (d) return d;
    const pic = pictureIn(b.image);
    if (pic.reply) return pic.reply;
    if (count(ME) >= MAX_PER_USER) return fail(409, "too_many");
    const t = now();
    const c: Stored = {
      id: newId(), owner: ME, kind: b.kind, data: b.data, tags: [], picture: pic.picture ?? null, ui: false, source: "",
      created_at: t, updated_at: t, published_at: null, votes: {},
    };
    store.push(c);
    return done({ item: view(c, true) });
  };

  const patch = (id: string, b: any): MockReply => {
    const c = mine(id);
    if (!c) return fail(404, "not_found");
    if (c.published_at !== null) return fail(409, "published");
    if (b.data !== undefined) {
      const d = validData(b.data);
      if (d) return d;
    }
    const pic = pictureIn(b.image);
    if (pic.reply) return pic.reply;
    if (b.data !== undefined) c.data = b.data;
    if (pic.picture !== undefined) c.picture = pic.picture;
    c.updated_at = now();
    return done({ item: view(c, true) });
  };

  const publish = (id: string, b: any): MockReply => {
    const c = mine(id);
    if (!c) return fail(404, "not_found");
    if (c.published_at !== null) return fail(409, "published");
    const t = tagsIn(b.tags);
    if (t.reply) return t.reply;
    c.tags = inPackOrder(t.list!);
    c.published_at = now();
    return done({ item: view(c, true) });
  };

  const copy = (id: string): MockReply => {
    const src = find(id);
    if (!src || !visibleTo(src)) return fail(404, "not_found");
    if (src.kind === "photo") return fail(400, "not_copyable");
    if (count(ME) >= MAX_PER_USER) return fail(409, "too_many");
    const t = now();
    const c: Stored = {
      ...src,
      id: newId(), owner: ME, data: structuredClone(src.data), tags: [], ui: false, source: "",
      picture: src.picture ? { seed: nextSeed++, w: src.picture.w, h: src.picture.h } : null,
      created_at: t, updated_at: t, published_at: null, votes: {},
    };
    store.push(c);
    return done({ item: view(c, true) });
  };

  const sharePhoto = (b: any): MockReply => {
    if (!sc?.photos) return fail(404, "not_found");
    const shot = opts.shots().find((s) => s.id === b.shot_id);
    if (!shot) return fail(404, "not_found");
    if (store.some((c) => c.owner === ME && c.source === shot.id)) return fail(409, "already_shared");
    const t = tagsIn(b.tags);
    if (t.reply) return t.reply;
    if (count(ME) >= MAX_PER_USER) return fail(409, "too_many");
    const now_ = now();
    const c: Stored = {
      id: newId(), owner: ME, kind: "photo", data: {}, tags: inPackOrder(t.list!),
      picture: { seed: nextSeed++, w: shot.width, h: shot.height }, ui: b.ui === true, source: shot.id,
      created_at: now_, updated_at: now_, published_at: now_, votes: {},
    };
    store.push(c);
    return done({ item: view(c, true) });
  };

  const remove = (id: string): MockReply => {
    const i = store.findIndex((c) => c.id === id && c.owner === ME);
    if (i < 0) return fail(404, "not_found");
    store.splice(i, 1);
    return done();
  };

  const castVote = (id: string, b: any): MockReply => {
    if (b.value !== 1 && b.value !== -1 && b.value !== 0) return fail(400, "bad_vote");
    const c = find(id);
    if (!c || c.published_at === null) return fail(404, "not_found");
    if (c.owner === ME) return fail(403, "own");
    if (b.value === 0) delete c.votes[ME];
    else c.votes[ME] = b.value;
    if (scoreOf(c) <= DELETE_SCORE) {
      store.splice(store.indexOf(c), 1);
      return done({ deleted: true });
    }
    return done({ item: view(c, true) });
  };

  // Public: the Showcase, for guests too.
  const list = (q: URLSearchParams): MockReply => {
    const kind = q.get("kind") ?? "";
    const tags = (q.get("tags") ?? "").split(",").filter(Boolean);
    const sort = q.get("sort") ?? "top";
    const limit = Number(q.get("limit") ?? 24);
    const offset = Number(q.get("offset") ?? 0);
    if (tags.length > MAX_TAGS || tags.some((t) => !TAGS.includes(t))) return fail(400, "bad_tags");
    if (sort !== "top" && sort !== "new") return fail(400, "bad_request");
    if (!Number.isInteger(limit) || limit < 1 || limit > 48 || !Number.isInteger(offset) || offset < 0 || offset > 10000)
      return fail(400, "bad_request");
    const rows = store
      .filter((c) => c.published_at !== null && (!kind || c.kind === kind) && tags.every((t) => c.tags.includes(t)))
      .sort((a, b) => {
        if (sort === "top") {
          const d = scoreOf(b) - scoreOf(a);
          if (d) return d;
        }
        return (b.published_at ?? 0) - (a.published_at ?? 0) || (b.id > a.id ? 1 : -1);
      });
    const page = rows.slice(offset, offset + limit + 1);
    return done({ items: page.slice(0, limit).map((c) => view(c, opts.loggedIn())), more: page.length > limit });
  };

  const tagCounts = (kind: string): MockReply => {
    const counts: Record<string, number> = {};
    for (const c of store) {
      if (c.published_at === null || (kind && c.kind !== kind)) continue;
      for (const t of c.tags) if (TAGS.includes(t)) counts[t] = (counts[t] ?? 0) + 1;
    }
    return done({ counts });
  };

  const item = (id: string): MockReply => {
    const c = find(id);
    if (!c || !visibleTo(c)) return fail(404, "not_found");
    return done({ item: view(c, opts.loggedIn()) });
  };

  const image = (id: string, ui: boolean): MockReply => {
    const c = find(id);
    if (!c || !c.picture || !visibleTo(c) || (ui && !c.ui)) return fail(404, "not_found");
    return { status: 200, body: ui ? uiSvg(c.picture) : shotSvg(`s${c.picture.seed}`, c.picture.w, c.picture.h), type: "image/svg+xml" };
  };

  return {
    /** The reply for a creations or showcase call, or null when the path is not one of them. */
    async route(method: string, path: string, query: URLSearchParams, body: () => Promise<any>): Promise<MockReply | null> {
      if (!path.startsWith(`${base}/`)) return null;
      const rest = path.slice(base.length + 1);
      const isOurs = rest === "creations" || rest.startsWith("creations/") || rest === "showcase" || rest.startsWith("showcase/");
      if (!isOurs) return null;
      // A game without a showcase answers 404 to every route, like the server does.
      if (!sc) return fail(404, "not_found");

      if (method === "GET" && rest === "showcase") return list(query);
      if (method === "GET" && rest === "showcase/tags") return tagCounts(query.get("kind") ?? "");
      const img = /^showcase\/([\w-]+)\/image$/.exec(rest);
      if (method === "GET" && img) return image(img[1], query.get("layer") === "ui");
      const one = /^showcase\/([\w-]+)$/.exec(rest);
      if (method === "GET" && one) return item(one[1]);

      // Owner routes: a session is needed.
      const owner = (): MockReply | null => (opts.loggedIn() ? null : fail(401, "unauthorized"));
      if (rest === "creations") {
        const no = owner();
        if (no) return no;
        if (method === "GET") return listMine();
        if (method === "POST") return create(await body());
        return null;
      }
      if (rest === "creations/photo" && method === "POST") {
        const no = owner();
        return no ?? sharePhoto(await body());
      }
      const cr = /^creations\/([\w-]+)(\/publish|\/copy)?$/.exec(rest);
      if (cr) {
        const no = owner();
        if (no) return no;
        const [, id, act] = cr;
        if (!act && method === "PATCH") return patch(id, await body());
        if (!act && method === "DELETE") return remove(id);
        if (act === "/publish" && method === "POST") return publish(id, await body());
        if (act === "/copy" && method === "POST") return copy(id);
        return null;
      }
      const vote = /^showcase\/([\w-]+)\/vote$/.exec(rest);
      if (vote && method === "POST") {
        const no = owner();
        return no ?? castVote(vote[1], await body());
      }
      return null;
    },
  };
}
