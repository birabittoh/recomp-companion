import type { Context, Hono } from "hono";
import { tx } from "./db.js";
import { type Ctx, type DeviceRow, authDevice, nowS, readJson, requireUser } from "./ctx.js";
import { GAME_RE, HttpError } from "./util.js";

/**
 * Cloud saves (spec 4.6): one current save per user and game, the head, and the revisions before it.
 *
 * A device uploads its save file whole. Only the device that plays the save, the holder, moves the
 * head on, and only from the revision it has (`base_rev`): anything else is kept as a backup the
 * player can download or restore from the app. A device becomes the holder when the game loads its
 * save into play (`claim`), if what it has is the head; another device that was playing then finds
 * itself no longer the holder and stops moving the head. `force` puts a save over a head it did not
 * start from: the client sends it only for a save of its own written after the head was.
 */

export const SAVE_KEEP = 30;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The client's blob hash, as 16 hex chars: FNV-1a 64 of the bytes xor their length, from the
 * client's own offset 1469598103934665603 (one digit short of FNV's, kept for its clients).
 */
export function saveHash(b: Uint8Array): string {
  let h = 1469598103934665603n;
  const p = 0x100000001b3n;
  const m = 0xffffffffffffffffn;
  for (const x of b) h = ((h ^ BigInt(x)) * p) & m;
  h ^= BigInt(b.length);
  return h.toString(16).padStart(16, "0");
}

export interface SaveRow {
  rev: number;
  hash: string;
  size: number;
  saved_at: number;
  created_at: number;
  device_id: string;
  device_name: string;
  kind: string;
  parent: number;
}
interface HeadRow { rev: number; holder: string; holder_name: string; held_at: number }

export function saveLimit(c: Ctx, gameId: string): number {
  const cs = c.packs.get(gameId)?.cloud_save;
  if (!cs) return 0;
  return typeof cs === "object" && cs.max_bytes ? cs.max_bytes : 1024 * 1024;
}

const ROW = "rev, hash, size, saved_at, created_at, device_id, device_name, kind, parent";

async function headOf(c: Ctx, user: string, game: string): Promise<{ head: SaveRow | null; h: HeadRow | null }> {
  const h = await c.db.prepare(`SELECT rev, ${HOLDER}, holder_name, held_at FROM save_heads WHERE user_id = ? AND game_id = ?`).get(user, game) as HeadRow | undefined;
  const head = h && h.rev
    ? (await c.db.prepare(`SELECT ${ROW} FROM saves WHERE user_id = ? AND game_id = ? AND rev = ?`).get(user, game, h.rev) as SaveRow | undefined) ?? null
    : null;
  return { head, h: h ?? null };
}

/** The holder counts while it is paired: an unpaired device cannot give the save up any more. */
const HOLDER = "CASE WHEN EXISTS (SELECT 1 FROM devices WHERE id = save_heads.holder AND token_hash IS NOT NULL) THEN holder ELSE '' END AS holder";

/** What a device is told: the head and whether it holds it. */
async function headOut(c: Ctx, d: DeviceRow) {
  const { head, h } = await headOf(c, d.user_id, d.game_id);
  return {
    head: head ? { rev: head.rev, hash: head.hash, size: head.size, saved_at: head.saved_at, device_name: head.device_name } : null,
    holder: h?.holder ? { mine: h.holder === d.id, device_name: h.holder_name, held_at: h.held_at } : null,
  };
}

async function setHead(c: Ctx, user: string, game: string, rev: number, holder?: { id: string; name: string } | null, t = 0): Promise<void> {
  const cur = await c.db.prepare("SELECT holder, holder_name, held_at FROM save_heads WHERE user_id = ? AND game_id = ?").get(user, game) as HeadRow | undefined;
  const hid = holder === undefined ? cur?.holder ?? "" : holder?.id ?? "";
  const hname = holder === undefined ? cur?.holder_name ?? "" : holder?.name ?? "";
  const hat = holder === undefined ? cur?.held_at ?? 0 : t;
  await c.db
    .prepare("INSERT INTO save_heads (user_id, game_id, rev, holder, holder_name, held_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, game_id) DO UPDATE SET rev = excluded.rev, holder = excluded.holder, holder_name = excluded.holder_name, held_at = excluded.held_at")
    .run(user, game, rev, hid, hname, hat);
}

async function insertSave(c: Ctx, user: string, game: string, data: Uint8Array, hash: string, savedAt: number, dev: { id: string; name: string }, kind: string, parent: number): Promise<number> {
  const t = nowS(c);
  const last = await c.db.prepare("SELECT MAX(rev) AS r FROM saves WHERE user_id = ? AND game_id = ?").get(user, game) as { r: number | null };
  const rev = (last.r ?? 0) + 1;
  await c.db
    .prepare("INSERT INTO saves (user_id, game_id, rev, hash, size, data, saved_at, created_at, device_id, device_name, kind, parent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(user, game, rev, hash, data.length, data, savedAt || t, t, dev.id, dev.name, kind, parent);
  // The oldest go, never the head.
  const head = (await c.db.prepare("SELECT rev FROM save_heads WHERE user_id = ? AND game_id = ?").get(user, game) as { rev: number } | undefined)?.rev ?? 0;
  await c.db
    .prepare("DELETE FROM saves WHERE user_id = ? AND game_id = ? AND rev <> ? AND rev <> ? AND rev NOT IN (SELECT rev FROM saves WHERE user_id = ? AND game_id = ? ORDER BY rev DESC LIMIT ?)")
    .run(user, game, head, rev, user, game, SAVE_KEEP);
  return rev;
}

const int = (v: unknown, d = 0): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : d);

export function registerCloudSave(app: Hono, c: Ctx): void {
  const device = async (h: Context) => {
    const b = await readJson(h);
    const d = await authDevice(c, h, b);
    if (!saveLimit(c, d.game_id)) throw new HttpError(404, "no_cloud_save");
    return { b, d };
  };

  app.post("/api/v1/device/save/head", async (h) => {
    const { d } = await device(h);
    return h.json({ ok: true, ...(await headOut(c, d)) });
  });

  app.post("/api/v1/device/save/get", async (h) => {
    const { b, d } = await device(h);
    const r = await c.db
      .prepare(`SELECT ${ROW}, data FROM saves WHERE user_id = ? AND game_id = ? AND rev = ?`)
      .get(d.user_id, d.game_id, int(b.rev)) as (SaveRow & { data: Uint8Array }) | undefined;
    if (!r) throw new HttpError(404, "not_found");
    return h.json({ ok: true, rev: r.rev, hash: r.hash, saved_at: r.saved_at, device_name: r.device_name, data: Buffer.from(r.data).toString("base64") });
  });

  /** The game loaded the save into play on this device: it becomes the holder when it has the head. */
  app.post("/api/v1/device/save/claim", async (h) => {
    const { b, d } = await device(h);
    const granted = await tx(c.db, async () => {
      const { head } = await headOf(c, d.user_id, d.game_id);
      const ok = !head || head.rev === int(b.base_rev) || (typeof b.hash === "string" && b.hash === head.hash);
      if (ok) await setHead(c, d.user_id, d.game_id, head?.rev ?? 0, { id: d.id, name: d.name }, nowS(c));
      return ok;
    });
    return h.json({ ok: true, granted, ...(await headOut(c, d)) });
  });

  app.post("/api/v1/device/save/put", async (h) => {
    const { b, d } = await device(h);
    if (typeof b.data !== "string" || b.data.length % 4 !== 0 || !B64_RE.test(b.data)) throw new HttpError(400, "bad_request");
    const data = new Uint8Array(Buffer.from(b.data, "base64"));
    if (!data.length) throw new HttpError(400, "bad_request");
    if (data.length > saveLimit(c, d.game_id)) throw new HttpError(413, "too_large");
    const hash = saveHash(data);
    const asHead = b.as !== "backup";
    const force = b.force === true;
    const base = int(b.base_rev);
    const savedAt = int(b.saved_at);
    const res = await tx(c.db, async (): Promise<{ status: "ok" | "conflict"; rev: number }> => {
      const { head, h: hr } = await headOf(c, d.user_id, d.game_id);
      const dev = { id: d.id, name: d.name };
      if (!asHead) {
        // A backup the server already has (any kept revision) is not stored twice.
        const same = await c.db.prepare("SELECT rev FROM saves WHERE user_id = ? AND game_id = ? AND hash = ? ORDER BY rev DESC LIMIT 1").get(d.user_id, d.game_id, hash) as { rev: number } | undefined;
        return { status: "ok", rev: same?.rev ?? await insertSave(c, d.user_id, d.game_id, data, hash, savedAt, dev, "backup", base) };
      }
      if (head && head.hash === hash) return { status: "ok", rev: head.rev };
      const holderOk = !hr?.holder || hr.holder === d.id;
      if (!force && (!holderOk || (head?.rev ?? 0) !== base)) return { status: "conflict", rev: 0 };
      const rev = await insertSave(c, d.user_id, d.game_id, data, hash, savedAt, dev, force ? "forced" : "save", base);
      await setHead(c, d.user_id, d.game_id, rev, force || !hr?.holder ? dev : undefined, nowS(c));
      return { status: "ok", rev };
    });
    if (res.status === "conflict") return h.json({ ok: false, error: "conflict", ...(await headOut(c, d)) }, 409);
    return h.json({ ok: true, rev: res.rev, ...(await headOut(c, d)) });
  });

  // ---- the app ----
  const user = (h: Context) => requireUser(c, h);
  const revParam = (h: Context): number => {
    const r = Number(h.req.param("rev"));
    if (!Number.isSafeInteger(r)) throw new HttpError(404, "not_found");
    return r;
  };
  const gameParam = (h: Context): string => {
    const g = h.req.param("game_id") ?? "";
    if (!GAME_RE.test(g)) throw new HttpError(400, "bad_game_id");
    return g;
  };

  /** Every game the user has saves of, with the head and the kept revisions, newest first. */
  app.get("/api/v1/saves", async (h) => {
    const u = await user(h);
    const games = await c.db.prepare("SELECT DISTINCT game_id FROM saves WHERE user_id = ?").all(u.id) as { game_id: string }[];
    const out = [];
    for (const { game_id } of games) {
      const { h: hr } = await headOf(c, u.id, game_id);
      const revs = await c.db.prepare(`SELECT ${ROW} FROM saves WHERE user_id = ? AND game_id = ? ORDER BY rev DESC`).all(u.id, game_id) as unknown as SaveRow[];
      out.push({
        game_id,
        game_title: c.packs.get(game_id)?.title ?? game_id,
        head: hr?.rev ?? 0,
        holder: hr?.holder ? { device_name: hr.holder_name, held_at: hr.held_at } : null,
        saves: revs.map(({ device_id: _d, ...r }) => r),
      });
    }
    return h.json({ ok: true, games: out });
  });

  app.get("/api/v1/saves/:game_id/:rev", async (h) => {
    const u = await user(h);
    const g = gameParam(h);
    const r = await c.db.prepare("SELECT data, saved_at FROM saves WHERE user_id = ? AND game_id = ? AND rev = ?").get(u.id, g, revParam(h)) as
      | { data: Uint8Array; saved_at: number }
      | undefined;
    if (!r) throw new HttpError(404, "not_found");
    const name = `${g}-${new Date(r.saved_at * 1000).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}.sav`;
    return h.body(new Uint8Array(r.data), 200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "private, no-store",
    });
  });

  /** Makes an older revision the head again, as a new revision. No device holds it after. */
  app.post("/api/v1/saves/:game_id/:rev/restore", async (h) => {
    const u = await user(h);
    const g = gameParam(h);
    const rev = await tx(c.db, async () => {
      const r = await c.db.prepare("SELECT data, hash, saved_at FROM saves WHERE user_id = ? AND game_id = ? AND rev = ?").get(u.id, g, revParam(h)) as
        | { data: Uint8Array; hash: string; saved_at: number }
        | undefined;
      if (!r) throw new HttpError(404, "not_found");
      const n = await insertSave(c, u.id, g, new Uint8Array(r.data), r.hash, nowS(c), { id: "", name: "" }, "restore", revParam(h));
      await setHead(c, u.id, g, n, null, nowS(c));
      return n;
    });
    return h.json({ ok: true, rev });
  });
}
