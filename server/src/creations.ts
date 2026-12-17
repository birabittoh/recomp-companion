import type { Context, Hono } from "hono";
import { type Param, tx } from "./db.js";
import { type Ctx, type UserRow, clientIp, maybeUser, nowS, readJson, requireUser } from "./ctx.js";
import type { Pack } from "./packs.js";
import { GAME_RE, HttpError, randomB64u, sha256Hex } from "./util.js";
import { sniffImage, type ImageInfo } from "./imageinfo.js";

/**
 * Creations and the showcase: looks made in the Sandbox and screenshots shared by their owners.
 * Published entries are immutable (only their owner can delete them); the score is computed from
 * the votes, and an entry whose score falls to the configured floor is deleted.
 */

export const MAX_TAGS = 3;
const THUMB_MIMES = ["image/webp", "image/jpeg", "image/png"];

type Showcase = NonNullable<Pack["showcase"]>;

/** A row of `creations` with its author and vote counts (the listing's join). */
interface Row {
  id: string;
  user_id: string;
  game_id: string;
  kind: string;
  data: string;
  image_key: string;
  image_mime: string;
  image_w: number;
  image_h: number;
  image_bytes: number;
  ui_key: string;
  ui_bytes: number;
  source: string;
  created_at: number;
  updated_at: number;
  published_at: number | null;
  author_name: string;
  author_avatar: string;
  up: number;
  down: number;
}

export interface CreationOut {
  id: string;
  kind: string;
  data: Record<string, unknown>;
  tags: string[];
  created_at: number;
  updated_at: number;
  published_at: number | null;
  image: { url: string; width: number; height: number } | null;
  ui_url?: string;
  up?: number;
  down?: number;
  score?: number;
  author?: { name: string; avatar_url: string };
  mine?: boolean;
  my_vote?: -1 | 0 | 1;
  /** Own photos only: the screenshot id it was shared from (the owner's "Shared" marks). */
  source?: string;
}

/** A picture stored in the blob store, with what the row needs to know about it. */
interface Pic {
  key: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
}

/** What a new row holds. */
interface NewRow {
  id: string;
  user_id: string;
  game_id: string;
  kind: string;
  data: string;
  pic: Pic | null;
  ui: Pic | null;
  source: string;
  now: number;
  published: boolean;
  tags: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The showcase part of the pack; every route answers 404 for a game without one. */
function showcaseOf(c: Ctx, gid: string): Showcase {
  const sc = GAME_RE.test(gid) ? c.packs.get(gid)?.showcase : undefined;
  if (!sc) throw new HttpError(404, "not_found");
  return sc;
}

const verOf = (key: string): string => sha256Hex(key).slice(0, 16);

async function dropBlob(c: Ctx, key: string): Promise<void> {
  try {
    await c.blobs.delete(key);
  } catch (e) {
    // The row is already gone; the startup sweeper retries orphans.
    c.log("warn", `blob delete failed for ${key}: ${(e as Error).message}`);
  }
}

/** Tags in the pack's order; an id the pack no longer lists is left out (the database keeps it). */
function tagsOf(v: unknown, sc: Showcase): string[] {
  if (!Array.isArray(v) || v.length > MAX_TAGS || v.some((t) => typeof t !== "string") || new Set(v).size !== v.length) throw new HttpError(400, "bad_tags");
  const known = new Set(sc.tags);
  if (v.some((t) => !known.has(t as string))) throw new HttpError(400, "bad_tags");
  return sc.tags.filter((t) => v.includes(t));
}

/** The `data` object, as the JSON text stored. */
function dataOf(c: Ctx, v: unknown): string {
  if (!isObj(v)) throw new HttpError(400, "bad_data");
  const s = JSON.stringify(v);
  if (Buffer.byteLength(s) > c.cfg.showcaseDataMaxBytes) throw new HttpError(413, "too_large");
  return s;
}

interface Picture {
  mime: string;
  buf: Buffer;
  info: ImageInfo;
}

/**
 * A picture sent in a body: undefined = no change, null = remove, else decoded and checked
 * (size from the bytes, dimensions from the picture itself, never from the request).
 */
function imageOf(c: Ctx, v: unknown): Picture | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!isObj(v) || typeof v.data !== "string" || !v.data || typeof v.mime !== "string" || !THUMB_MIMES.includes(v.mime)) throw new HttpError(400, "bad_image");
  const buf = Buffer.from(v.data, "base64");
  if (buf.length > c.cfg.showcaseThumbMaxBytes) throw new HttpError(413, "too_large");
  const info = sniffImage(buf);
  if (!info || info.mime !== v.mime) throw new HttpError(400, "bad_image");
  if (info.width > c.cfg.showcaseThumbMaxDim || info.height > c.cfg.showcaseThumbMaxDim) throw new HttpError(400, "bad_image");
  return { mime: info.mime, buf, info };
}

const extOf = (mime: string): string => (mime === "image/webp" ? "webp" : mime === "image/png" ? "png" : "jpg");

/** Writes a picture under a fresh key; a failed write leaves nothing behind. */
async function putPic(c: Ctx, key: string, buf: Buffer, mime: string, info: ImageInfo): Promise<Pic> {
  try {
    await c.blobs.put(key, buf, mime);
  } catch (e) {
    c.log("error", `blob put failed: ${(e as Error).message}`);
    await dropBlob(c, key);
    throw new HttpError(503, "storage_unavailable");
  }
  return { key, mime, width: info.width, height: info.height, bytes: buf.length };
}

const stemOf = (uid: string, gid: string): string => `showcase/${uid}/${gid}/${randomB64u(12)}`;

/** Inserts a row and its tags; the cap is counted in the same transaction. */
async function insertRow(c: Ctx, r: NewRow): Promise<void> {
  await tx(c.db, async () => {
    const n = (await c.db.prepare("SELECT COUNT(*) AS n FROM creations WHERE user_id = ? AND game_id = ?").get(r.user_id, r.game_id)) as { n: number };
    if (n.n >= c.cfg.showcaseMaxPerUser) throw new HttpError(409, "too_many");
    await c.db
      .prepare(
        `INSERT INTO creations (id, user_id, game_id, kind, data, image_key, image_mime, image_w, image_h, image_bytes, ui_key, ui_bytes, source, created_at, updated_at, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id,
        r.user_id,
        r.game_id,
        r.kind,
        r.data,
        r.pic?.key ?? "",
        r.pic?.mime ?? "",
        r.pic?.width ?? 0,
        r.pic?.height ?? 0,
        r.pic?.bytes ?? 0,
        r.ui?.key ?? "",
        r.ui?.bytes ?? 0,
        r.source,
        r.now,
        r.now,
        r.published ? r.now : null,
      );
    for (const t of r.tags) await c.db.prepare("INSERT INTO creation_tags (creation_id, tag) VALUES (?, ?)").run(r.id, t);
  });
}

/** Removes a row with its tags and votes, then its pictures. */
async function deleteRow(c: Ctx, r: Pick<Row, "id" | "image_key" | "ui_key">): Promise<void> {
  await tx(c.db, async () => {
    await c.db.prepare("DELETE FROM creation_votes WHERE creation_id = ?").run(r.id);
    await c.db.prepare("DELETE FROM creation_tags WHERE creation_id = ?").run(r.id);
    await c.db.prepare("DELETE FROM creations WHERE id = ?").run(r.id);
  });
  if (r.image_key) await dropBlob(c, r.image_key);
  if (r.ui_key) await dropBlob(c, r.ui_key);
}

/** The listing query: every creation with its author and vote counts. */
const BASE = `SELECT c.*, u.name AS author_name, u.avatar_url AS author_avatar,
       COALESCE(v.up, 0) AS up, COALESCE(v.down, 0) AS down
FROM creations c
JOIN users u ON u.id = c.user_id
LEFT JOIN (SELECT creation_id,
                  SUM(CASE WHEN value > 0 THEN 1 ELSE 0 END) AS up,
                  SUM(CASE WHEN value < 0 THEN 1 ELSE 0 END) AS down
           FROM creation_votes GROUP BY creation_id) v ON v.creation_id = c.id`;

async function oneRow(c: Ctx, gid: string, id: string): Promise<Row | undefined> {
  return (await c.db.prepare(`${BASE} WHERE c.id = ? AND c.game_id = ?`).get(id, gid)) as Row | undefined;
}

/** The API shape of rows: tags in the pack's order, votes and author for published ones. */
async function render(c: Ctx, gid: string, sc: Showcase, rows: Row[], viewer: string | null): Promise<CreationOut[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => "?").join(", ");
  const rank = new Map(sc.tags.map((t, i) => [t, i]));
  const tags = new Map<string, string[]>();
  for (const t of (await c.db.prepare(`SELECT creation_id, tag FROM creation_tags WHERE creation_id IN (${ph})`).all(...ids)) as { creation_id: string; tag: string }[]) {
    if (!rank.has(t.tag)) continue;
    tags.set(t.creation_id, [...(tags.get(t.creation_id) ?? []), t.tag]);
  }
  for (const list of tags.values()) list.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
  const mine = new Map<string, number>();
  if (viewer) {
    for (const v of (await c.db.prepare(`SELECT creation_id, value FROM creation_votes WHERE user_id = ? AND creation_id IN (${ph})`).all(viewer, ...ids)) as {
      creation_id: string;
      value: number;
    }[])
      mine.set(v.creation_id, v.value);
  }
  return rows.map((r) => {
    const out: CreationOut = {
      id: r.id,
      kind: r.kind,
      data: r.kind === "photo" ? {} : (JSON.parse(r.data) as Record<string, unknown>),
      tags: tags.get(r.id) ?? [],
      created_at: r.created_at,
      updated_at: r.updated_at,
      published_at: r.published_at,
      image: r.image_key ? { url: `/api/v1/games/${gid}/showcase/${r.id}/image?v=${verOf(r.image_key)}`, width: r.image_w, height: r.image_h } : null,
    };
    if (r.ui_key) out.ui_url = `/api/v1/games/${gid}/showcase/${r.id}/image?layer=ui&v=${verOf(r.ui_key)}`;
    if (r.published_at !== null) {
      out.up = r.up;
      out.down = r.down;
      out.score = 1 + r.up - r.down;
      out.author = { name: r.author_name, avatar_url: r.author_avatar };
    }
    if (viewer) {
      out.mine = r.user_id === viewer;
      out.my_vote = (mine.get(r.id) ?? 0) as -1 | 0 | 1;
      if (r.user_id === viewer && r.kind === "photo" && r.source) out.source = r.source;
    }
    return out;
  });
}

const intQuery = (h: Context, name: string, def: number, min: number, max: number): number => {
  const raw = h.req.query(name);
  if (raw === undefined || raw === "") return def;
  if (!/^\d+$/.test(raw)) throw new HttpError(400, "bad_request");
  const n = Number(raw);
  if (n < min || n > max) throw new HttpError(400, "bad_request");
  return n;
};

export function registerCreations(app: Hono, c: Ctx): void {
  const base = "/api/v1/games/:game_id";
  const browseBudget = (h: Context) => c.limiter.budget(`browse:${clientIp(c, h)}`, c.cfg.rateUserHeavyPerMin);
  const owned = async (gid: string, id: string, u: UserRow): Promise<Row> => {
    const r = (await c.db.prepare(`${BASE} WHERE c.id = ? AND c.game_id = ? AND c.user_id = ?`).get(id, gid, u.id)) as Row | undefined;
    if (!r) throw new HttpError(404, "not_found");
    return r;
  };

  // ---- owner routes -------------------------------------------------------------------------

  app.get(`${base}/creations`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    const u = await requireUser(c, h);
    const rows = (await c.db
      .prepare(`${BASE} WHERE c.game_id = ? AND c.user_id = ? ORDER BY c.updated_at DESC, c.id DESC`)
      .all(gid, u.id)) as Row[];
    return h.json({ ok: true, items: await render(c, gid, sc, rows, u.id), max: c.cfg.showcaseMaxPerUser });
  });

  app.post(`${base}/creations`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    const u = await requireUser(c, h);
    c.limiter.check(`create:${u.id}`, 20);
    const b = await readJson(h);
    if (typeof b.kind !== "string" || !sc.kinds.includes(b.kind)) throw new HttpError(400, "bad_kind");
    const data = dataOf(c, b.data);
    const img = imageOf(c, b.image);
    const id = `cr_${randomB64u(12)}`;
    const pic = img ? await putPic(c, `${stemOf(u.id, gid)}.${extOf(img.mime)}`, img.buf, img.mime, img.info) : null;
    try {
      await insertRow(c, { id, user_id: u.id, game_id: gid, kind: b.kind, data, pic, ui: null, source: "", now: nowS(c), published: false, tags: [] });
    } catch (e) {
      if (pic) await dropBlob(c, pic.key);
      throw e;
    }
    const row = await oneRow(c, gid, id);
    return h.json({ ok: true, item: (await render(c, gid, sc, row ? [row] : [], u.id))[0] });
  });

  app.patch(`${base}/creations/:id`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    const u = await requireUser(c, h);
    c.limiter.check(`create:${u.id}`, 20);
    const row = await owned(gid, h.req.param("id"), u);
    const b = await readJson(h);
    if (row.published_at !== null) throw new HttpError(409, "published");
    const data = b.data === undefined ? undefined : dataOf(c, b.data);
    const img = imageOf(c, b.image);
    const pic = img ? await putPic(c, `${stemOf(u.id, gid)}.${extOf(img.mime)}`, img.buf, img.mime, img.info) : null;
    const now = nowS(c);
    try {
      const changed = await c.db
        .prepare(
          `UPDATE creations SET data = ?, image_key = ?, image_mime = ?, image_w = ?, image_h = ?, image_bytes = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND published_at IS NULL`,
        )
        .run(
          data ?? row.data,
          img === undefined ? row.image_key : (pic?.key ?? ""),
          img === undefined ? row.image_mime : (pic?.mime ?? ""),
          img === undefined ? row.image_w : (pic?.width ?? 0),
          img === undefined ? row.image_h : (pic?.height ?? 0),
          img === undefined ? row.image_bytes : (pic?.bytes ?? 0),
          now,
          row.id,
          u.id,
        );
      if (changed.changes === 0) throw new HttpError(409, "published");
    } catch (e) {
      if (pic) await dropBlob(c, pic.key);
      throw e;
    }
    // The replaced picture goes once the row points at the new one.
    if (img !== undefined && row.image_key) await dropBlob(c, row.image_key);
    const fresh = await oneRow(c, gid, row.id);
    return h.json({ ok: true, item: (await render(c, gid, sc, fresh ? [fresh] : [], u.id))[0] });
  });

  app.post(`${base}/creations/:id/publish`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    const u = await requireUser(c, h);
    c.limiter.check(`create:${u.id}`, 20);
    const row = await owned(gid, h.req.param("id"), u);
    const b = await readJson(h);
    const tags = tagsOf(b.tags, sc);
    if (row.published_at !== null) throw new HttpError(409, "published");
    if (row.kind === "photo") throw new HttpError(400, "bad_kind");
    await tx(c.db, async () => {
      const changed = await c.db
        .prepare("UPDATE creations SET published_at = ? WHERE id = ? AND user_id = ? AND published_at IS NULL")
        .run(nowS(c), row.id, u.id);
      if (changed.changes === 0) throw new HttpError(409, "published");
      for (const t of tags) await c.db.prepare("INSERT INTO creation_tags (creation_id, tag) VALUES (?, ?)").run(row.id, t);
    });
    const fresh = await oneRow(c, gid, row.id);
    return h.json({ ok: true, item: (await render(c, gid, sc, fresh ? [fresh] : [], u.id))[0] });
  });

  app.post(`${base}/creations/:id/copy`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    const u = await requireUser(c, h);
    c.limiter.check(`create:${u.id}`, 20);
    const src = (await c.db
      .prepare("SELECT * FROM creations WHERE id = ? AND game_id = ? AND (published_at IS NOT NULL OR user_id = ?)")
      .get(h.req.param("id"), gid, u.id)) as Row | undefined;
    if (!src) throw new HttpError(404, "not_found");
    if (src.kind === "photo") throw new HttpError(400, "not_copyable");
    let pic: Pic | null = null;
    if (src.image_key) {
      const buf = await c.blobs.get(src.image_key);
      if (!buf) throw new HttpError(404, "not_found");
      const info = sniffImage(buf);
      if (!info) throw new HttpError(404, "not_found");
      pic = await putPic(c, `${stemOf(u.id, gid)}.${extOf(src.image_mime)}`, buf, src.image_mime, info);
    }
    const id = `cr_${randomB64u(12)}`;
    try {
      await insertRow(c, { id, user_id: u.id, game_id: gid, kind: src.kind, data: src.data, pic, ui: null, source: "", now: nowS(c), published: false, tags: [] });
    } catch (e) {
      if (pic) await dropBlob(c, pic.key);
      throw e;
    }
    const row = await oneRow(c, gid, id);
    return h.json({ ok: true, item: (await render(c, gid, sc, row ? [row] : [], u.id))[0] });
  });

  app.post(`${base}/creations/photo`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    if (!sc.photos) throw new HttpError(404, "not_found");
    const u = await requireUser(c, h);
    c.limiter.check(`create:${u.id}`, 20);
    const b = await readJson(h);
    const shot = (await c.db
      .prepare("SELECT id, blob_key, ui_key FROM screenshots WHERE id = ? AND user_id = ? AND game_id = ?")
      .get(typeof b.shot_id === "string" ? b.shot_id : "", u.id, gid)) as { id: string; blob_key: string; ui_key: string } | undefined;
    if (!shot) throw new HttpError(404, "not_found");
    const dup = await c.db.prepare("SELECT id FROM creations WHERE user_id = ? AND game_id = ? AND source = ?").get(u.id, gid, shot.id);
    if (dup) throw new HttpError(409, "already_shared");
    const tags = tagsOf(b.tags, sc);

    const buf = await c.blobs.get(shot.blob_key);
    if (!buf) throw new HttpError(404, "not_found");
    if (buf.length > c.cfg.showcasePhotoMaxBytes) throw new HttpError(413, "too_large");
    const info = sniffImage(buf);
    if (!info || (info.mime !== "image/jpeg" && info.mime !== "image/webp")) throw new HttpError(400, "bad_image");
    if (info.width > c.cfg.showcasePhotoMaxDim || info.height > c.cfg.showcasePhotoMaxDim) throw new HttpError(400, "bad_image");

    let ui: Buffer | null = null;
    if (b.ui === true && shot.ui_key) {
      ui = await c.blobs.get(shot.ui_key);
      if (!ui) throw new HttpError(404, "not_found");
      if (ui.length > c.cfg.showcaseUiMaxBytes) throw new HttpError(413, "too_large");
      const uinfo = sniffImage(ui);
      if (!uinfo || uinfo.mime !== "image/png" || uinfo.width !== info.width || uinfo.height !== info.height) throw new HttpError(400, "bad_image");
    }

    const stem = stemOf(u.id, gid);
    const pic = await putPic(c, `${stem}.${extOf(info.mime)}`, buf, info.mime, info);
    let uiPic: Pic | null = null;
    if (ui) {
      try {
        uiPic = await putPic(c, `${stem}.ui.png`, ui, "image/png", sniffImage(ui)!);
      } catch (e) {
        await dropBlob(c, pic.key);
        throw e;
      }
    }
    const id = `cr_${randomB64u(12)}`;
    try {
      await insertRow(c, { id, user_id: u.id, game_id: gid, kind: "photo", data: "{}", pic, ui: uiPic, source: shot.id, now: nowS(c), published: true, tags });
    } catch (e) {
      await dropBlob(c, pic.key);
      if (uiPic) await dropBlob(c, uiPic.key);
      throw e;
    }
    const row = await oneRow(c, gid, id);
    return h.json({ ok: true, item: (await render(c, gid, sc, row ? [row] : [], u.id))[0] });
  });

  app.delete(`${base}/creations/:id`, async (h) => {
    const gid = h.req.param("game_id");
    showcaseOf(c, gid);
    const u = await requireUser(c, h);
    const row = await owned(gid, h.req.param("id"), u);
    await deleteRow(c, row);
    return h.json({ ok: true });
  });

  // ---- public routes ------------------------------------------------------------------------

  app.get(`${base}/showcase`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    browseBudget(h);
    const viewer = await maybeUser(c, h);
    const kind = h.req.query("kind") ?? "";
    if (kind && kind !== "photo" && !sc.kinds.includes(kind)) throw new HttpError(400, "bad_kind");
    const rawTags = (h.req.query("tags") ?? "").split(",").filter((t) => t !== "");
    const tags = [...new Set(rawTags)];
    if (tags.length > MAX_TAGS || tags.some((t) => !sc.tags.includes(t))) throw new HttpError(400, "bad_tags");
    const sort = h.req.query("sort") ?? "top";
    if (sort !== "top" && sort !== "new") throw new HttpError(400, "bad_request");
    const limit = intQuery(h, "limit", 24, 1, 48);
    const offset = intQuery(h, "offset", 0, 0, 10000);

    const where = ["c.game_id = ?", "c.published_at IS NOT NULL"];
    const args: Param[] = [gid];
    if (kind) {
      where.push("c.kind = ?");
      args.push(kind);
    }
    if (tags.length) {
      where.push(`c.id IN (SELECT creation_id FROM creation_tags WHERE tag IN (${tags.map(() => "?").join(", ")}) GROUP BY creation_id HAVING COUNT(*) = ?)`);
      args.push(...tags, tags.length);
    }
    const order = sort === "new" ? "c.published_at DESC, c.id DESC" : "(COALESCE(v.up, 0) - COALESCE(v.down, 0)) DESC, c.published_at DESC, c.id DESC";
    const found = (await c.db
      .prepare(`${BASE} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit + 1, offset)) as Row[];
    const more = found.length > limit;
    const items = await render(c, gid, sc, found.slice(0, limit), viewer?.id ?? null);
    return h.json({ ok: true, items, more });
  });

  // Registered before showcase/:id so "tags" is not taken for an id.
  app.get(`${base}/showcase/tags`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    browseBudget(h);
    const kind = h.req.query("kind") ?? "";
    if (kind && kind !== "photo" && !sc.kinds.includes(kind)) throw new HttpError(400, "bad_kind");
    const rows = (await c.db
      .prepare(
        `SELECT t.tag, COUNT(*) AS n FROM creation_tags t JOIN creations c ON c.id = t.creation_id
         WHERE c.game_id = ? AND c.published_at IS NOT NULL${kind ? " AND c.kind = ?" : ""} GROUP BY t.tag`,
      )
      .all(...(kind ? [gid, kind] : [gid]))) as { tag: string; n: number }[];
    const known = new Set(sc.tags);
    const counts: Record<string, number> = {};
    for (const r of rows) if (known.has(r.tag) && r.n > 0) counts[r.tag] = r.n;
    return h.json({ ok: true, counts });
  });

  app.get(`${base}/showcase/:id`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    browseBudget(h);
    const viewer = await maybeUser(c, h);
    const row = (await c.db
      .prepare(`${BASE} WHERE c.id = ? AND c.game_id = ? AND (c.published_at IS NOT NULL OR c.user_id = ?)`)
      .get(h.req.param("id"), gid, viewer?.id ?? "")) as Row | undefined;
    if (!row) throw new HttpError(404, "not_found");
    return h.json({ ok: true, item: (await render(c, gid, sc, [row], viewer?.id ?? null))[0] });
  });

  // Published pictures are public; a private one is shown to its owner only. Only the global per-IP budget applies.
  app.get(`${base}/showcase/:id/image`, async (h) => {
    const gid = h.req.param("game_id");
    showcaseOf(c, gid);
    const layer = h.req.query("layer");
    if (layer !== undefined && layer !== "ui") throw new HttpError(400, "bad_request");
    const ui = layer === "ui";
    const viewer = await maybeUser(c, h);
    const r = (await c.db
      .prepare("SELECT id, user_id, image_mime, image_key, ui_key, published_at FROM creations WHERE id = ? AND game_id = ?")
      .get(h.req.param("id"), gid)) as { id: string; user_id: string; image_mime: string; image_key: string; ui_key: string; published_at: number | null } | undefined;
    if (!r || (r.published_at === null && r.user_id !== viewer?.id)) throw new HttpError(404, "not_found");
    const key = ui ? r.ui_key : r.image_key;
    const buf = key ? await c.blobs.get(key) : null;
    if (!buf) throw new HttpError(404, "not_found");
    const v = verOf(key);
    const tag = `"${v}"`;
    const published = r.published_at !== null;
    const headers = { etag: tag, "cache-control": published && h.req.query("v") === v ? "public, max-age=31536000, immutable" : "private, no-cache" };
    if (h.req.header("if-none-match") === tag) return h.body(null, 304, headers);
    return h.body(new Uint8Array(buf), 200, { ...headers, "content-type": ui ? "image/png" : r.image_mime });
  });

  // ---- votes ------------------------------------------------------------------------------

  app.post(`${base}/showcase/:id/vote`, async (h) => {
    const gid = h.req.param("game_id");
    const sc = showcaseOf(c, gid);
    const u = await requireUser(c, h);
    c.limiter.check(`vote:${u.id}`, 60);
    const b = await readJson(h);
    if (b.value !== 1 && b.value !== -1 && b.value !== 0) throw new HttpError(400, "bad_vote");
    const value = b.value;
    const id = h.req.param("id");
    const row = (await c.db.prepare("SELECT * FROM creations WHERE id = ? AND game_id = ? AND published_at IS NOT NULL").get(id, gid)) as
      | (Pick<Row, "id" | "user_id" | "image_key" | "ui_key">)
      | undefined;
    if (!row) throw new HttpError(404, "not_found");
    if (row.user_id === u.id) throw new HttpError(403, "own");

    const res = await tx(c.db, async () => {
      if (value === 0) await c.db.prepare("DELETE FROM creation_votes WHERE creation_id = ? AND user_id = ?").run(id, u.id);
      else
        await c.db
          .prepare(
            `INSERT INTO creation_votes (creation_id, user_id, value, created_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(creation_id, user_id) DO UPDATE SET value = excluded.value`,
          )
          .run(id, u.id, value, nowS(c));
      // Each vote is 1 or -1, so the sum is up minus down.
      const s = (await c.db.prepare("SELECT COALESCE(SUM(value), 0) AS s FROM creation_votes WHERE creation_id = ?").get(id)) as { s: number };
      const score = 1 + s.s;
      if (c.cfg.showcaseDeleteScore < 0 && score <= c.cfg.showcaseDeleteScore) {
        await c.db.prepare("DELETE FROM creation_votes WHERE creation_id = ?").run(id);
        await c.db.prepare("DELETE FROM creation_tags WHERE creation_id = ?").run(id);
        await c.db.prepare("DELETE FROM creations WHERE id = ?").run(id);
        return { deleted: true as const, score };
      }
      return { deleted: false as const, score };
    });
    if (res.deleted) {
      c.log("info", `showcase: ${id} removed at score ${res.score}`);
      if (row.image_key) await dropBlob(c, row.image_key);
      if (row.ui_key) await dropBlob(c, row.ui_key);
      return h.json({ ok: true, deleted: true });
    }
    const fresh = await oneRow(c, gid, id);
    return h.json({ ok: true, item: (await render(c, gid, sc, fresh ? [fresh] : [], u.id))[0] });
  });
}

/** Removes the showcase pictures without a row and rows whose picture is gone. */
export async function sweepShowcaseOrphans(c: Ctx): Promise<{ blobs: number; rows: number }> {
  const keys = new Set(await c.blobs.list("showcase/"));
  const rows = (await c.db.prepare("SELECT id, image_key, ui_key FROM creations WHERE image_key <> '' OR ui_key <> ''").all()) as {
    id: string;
    image_key: string;
    ui_key: string;
  }[];
  const known = new Set(rows.flatMap((r) => [r.image_key, r.ui_key].filter(Boolean)));
  let blobs = 0;
  let missing = 0;
  for (const k of keys)
    if (!known.has(k)) {
      await dropBlob(c, k);
      blobs++;
    }
  for (const r of rows) {
    if (r.image_key && !keys.has(r.image_key)) {
      await deleteRow(c, r);
      missing++;
    } else if (r.ui_key && !keys.has(r.ui_key)) {
      // The entry survives without its layer.
      await c.db.prepare("UPDATE creations SET ui_key = '', ui_bytes = 0 WHERE id = ?").run(r.id);
    }
  }
  return { blobs, rows: missing };
}
