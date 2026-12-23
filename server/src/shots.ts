import { tx } from "./db.js";
import { type Ctx, type DeviceRow, nowS } from "./ctx.js";
import { HttpError, randomB64u, randomHex } from "./util.js";
import { sniffImage } from "./imageinfo.js";
import { attachShot } from "./history.js";
import { REQUEST_TTL_S } from "./live.js";

/** A screenshot's row as the web app gets it (gallery and timeline alike). */
export interface ShotInfo {
  id: string; kind: string; caption: string; trig: string; variant: string; taken_at: number; width: number; height: number;
  bytes: number; ui_bytes: number; blob_key: string; ui_key: string;
}

export async function shotJson(c: Ctx, r: ShotInfo) {
  const url = (await c.blobs.signedGetUrl(r.blob_key)) ?? `/api/v1/screenshots/${r.id}/raw`;
  const uiUrl = r.ui_key ? ((await c.blobs.signedGetUrl(r.ui_key)) ?? `/api/v1/screenshots/${r.id}/raw?layer=ui`) : undefined;
  return {
    id: r.id, kind: r.kind, caption: r.caption, trigger: r.trig, variant: r.variant, taken_at: r.taken_at, width: r.width, height: r.height,
    bytes: r.bytes + r.ui_bytes, url, has_ui: !!r.ui_key, ...(uiUrl && { ui_url: uiUrl }),
  };
}

interface ShotRow {
  id: string;
  user_id: string;
  game_id: string;
  kind: string;
  blob_key: string;
  ui_key: string;
  bytes: number;
  ui_bytes: number;
}

export async function shotQuota(c: Ctx, userId: string, gameId: string) {
  const n = async (kind: string): Promise<number> =>
    ((await c.db.prepare("SELECT COUNT(*) AS n FROM screenshots WHERE user_id = ? AND game_id = ? AND kind = ?").get(userId, gameId, kind)) as { n: number }).n;
  return {
    auto_left: Math.max(0, c.cfg.shotMaxAuto - (await n("auto"))),
    manual_left: Math.max(0, c.cfg.shotMaxManual - (await n("manual"))),
    max_bytes: Math.min(c.cfg.shotClientBytes, c.cfg.shotMaxBytes),
    max_ui_bytes: c.cfg.shotMaxUiBytes,
    max_dim: Math.min(c.cfg.shotClientDim, c.cfg.shotMaxDim),
  };
}

async function dropBlob(c: Ctx, key: string): Promise<void> {
  try {
    await c.blobs.delete(key);
  } catch (e) {
    // The row is already gone; the startup sweeper retries orphans.
    c.log("warn", `blob delete failed for ${key}: ${(e as Error).message}`);
  }
}

export async function deleteShotRows(c: Ctx, rows: { id: string; blob_key: string; ui_key?: string }[]): Promise<void> {
  for (const r of rows) {
    await c.db.prepare("DELETE FROM screenshots WHERE id = ?").run(r.id);
    await dropBlob(c, r.blob_key);
    if (r.ui_key) await dropBlob(c, r.ui_key);
  }
}

/**
 * Clients send every requested shot as a manual one, "remote". When all the requests this device is
 * answering ask for goals (`params.for`), the shot is an automatic one from the start, so it never
 * pushes a manual one out. A mix is told apart by the answer (`goalShot`).
 */
async function answersGoals(c: Ctx, d: DeviceRow): Promise<boolean> {
  const rows = await c.db
    .prepare("SELECT params FROM requests WHERE user_id = ? AND game_id = ? AND device_id = ? AND type = 'screenshot' AND status = 'sent' AND created_at > ?")
    .all(d.user_id, d.game_id, d.id, nowS(c) - REQUEST_TTL_S) as { params: string }[];
  return rows.length > 0 && rows.every((r) => typeof (JSON.parse(r.params) as { for?: unknown }).for === "string");
}

/** The answer to a request for goals: an automatic shot named after them, attached to their events. */
export async function goalShot(c: Ctx, d: DeviceRow, id: string, goals: string): Promise<void> {
  const over = await tx(c.db, async () => {
    await c.db.prepare("UPDATE screenshots SET kind = 'auto', trig = ? WHERE id = ?").run(goals, id);
    await attachShot(c, d, id, goals);
    const autos = await c.db
      .prepare("SELECT id, blob_key, ui_key FROM screenshots WHERE user_id = ? AND game_id = ? AND kind = 'auto' ORDER BY seq ASC")
      .all(d.user_id, d.game_id) as { id: string; blob_key: string; ui_key: string }[];
    return autos.slice(0, Math.max(0, autos.length - c.cfg.shotMaxAuto));
  });
  await deleteShotRows(c, over);
}

/** Goal shots stored as manual by servers before `goalShot`: only an answer to one puts a "remote" shot on an event. */
export async function fixGoalShots(c: Ctx): Promise<number> {
  return (
    await c.db
      .prepare("UPDATE screenshots SET kind = 'auto' WHERE kind = 'manual' AND trig = 'remote' AND id IN (SELECT shot_id FROM events WHERE shot_id IS NOT NULL)")
      .run()
  ).changes;
}

/** The optional UI layer: a PNG the size of the base image, or null when absent. */
function uiLayer(c: Ctx, b: Record<string, unknown>, w: number, h: number): Buffer | null {
  if (b.ui_data === undefined || b.ui_data === null || b.ui_data === "") return null;
  if (typeof b.ui_data !== "string" || b.ui_mime !== "image/png") throw new HttpError(400, "bad_ui_layer");
  const buf = Buffer.from(b.ui_data, "base64");
  if (buf.length > c.cfg.shotMaxUiBytes) throw new HttpError(413, "too_large");
  const info = sniffImage(buf);
  if (!info || info.mime !== "image/png" || info.width !== w || info.height !== h) throw new HttpError(400, "bad_ui_layer");
  return buf;
}

export async function storeShot(c: Ctx, d: DeviceRow, b: Record<string, unknown>) {
  c.limiter.check(`shot:${d.id}`, c.cfg.shotRatePerMin);
  if (b.kind !== "auto" && b.kind !== "manual") throw new HttpError(400, "bad_kind");
  if (typeof b.data !== "string" || !b.data) throw new HttpError(400, "bad_request");
  const mime = b.mime;
  if (mime !== "image/jpeg" && mime !== "image/webp") throw new HttpError(400, "bad_mime");
  const w = Number(b.width);
  const h = Number(b.height);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new HttpError(400, "bad_dimensions");
  const buf = Buffer.from(b.data, "base64");
  if (buf.length > c.cfg.shotMaxBytes) throw new HttpError(413, "too_large");
  const info = sniffImage(buf);
  if (!info || info.mime !== mime) throw new HttpError(400, "bad_image");
  if (info.width > c.cfg.shotMaxDim || info.height > c.cfg.shotMaxDim) throw new HttpError(400, "bad_dimensions");
  if (info.width !== w || info.height !== h) throw new HttpError(400, "bad_dimensions");
  const ui = uiLayer(c, b, w, h);

  const trig = typeof b.trigger === "string" ? b.trigger.slice(0, 255) : "";
  const kind = b.kind === "manual" && trig === "remote" && (await answersGoals(c, d)) ? "auto" : b.kind;
  // What was captured, e.g. "full" or "no_ui" (a renderer can skip UI layers).
  const variant = typeof b.variant === "string" && /^[a-z0-9_.-]{1,32}$/.test(b.variant) ? b.variant : "";
  const caption = typeof b.caption === "string" ? b.caption.slice(0, 256) : "";
  const takenRaw = Number(b.taken_at);
  const taken = Number.isFinite(takenRaw) && takenRaw > 0 ? Math.floor(takenRaw) : nowS(c);

  const id = `s_${randomHex(8)}`;
  const ext = mime === "image/webp" ? "webp" : "jpg";
  const stem = `shots/${d.user_id}/${d.game_id}/${randomB64u(12)}`;
  const key = `${stem}.${ext}`;
  const uiKey = ui ? `${stem}.ui.png` : "";
  const size = (r: ShotRow): number => r.bytes + r.ui_bytes;

  // Decide evictions first so the DB stays within caps even if the upload fails.
  const evict: ShotRow[] = [];
  await tx(c.db, async () => {
    const cap = kind === "auto" ? c.cfg.shotMaxAuto : c.cfg.shotMaxManual;
    const same = await c.db
      .prepare("SELECT * FROM screenshots WHERE user_id = ? AND game_id = ? AND kind = ? ORDER BY seq ASC")
      .all(d.user_id, d.game_id, kind) as unknown as ShotRow[];
    const over = same.length + 1 - cap;
    for (const r of same.slice(0, Math.max(0, over))) evict.push(r);

    const gone = new Set(evict.map((r) => r.id));
    const all = await c.db
      .prepare("SELECT * FROM screenshots WHERE user_id = ? ORDER BY CASE kind WHEN 'auto' THEN 0 ELSE 1 END, seq ASC")
      .all(d.user_id) as unknown as ShotRow[];
    let total = buf.length + (ui?.length ?? 0) + all.filter((r) => !gone.has(r.id)).reduce((s, r) => s + size(r), 0);
    for (const r of all) {
      if (total <= c.cfg.shotUserBytes) break;
      if (gone.has(r.id)) continue;
      gone.add(r.id);
      evict.push(r);
      total -= size(r);
    }
    if (total > c.cfg.shotUserBytes) throw new HttpError(413, "quota_exceeded");
    for (const r of evict) await c.db.prepare("DELETE FROM screenshots WHERE id = ?").run(r.id);
  });

  try {
    await c.blobs.put(key, buf, mime);
    if (ui) await c.blobs.put(uiKey, ui, "image/png");
  } catch (e) {
    c.log("error", `blob put failed: ${(e as Error).message}`);
    await dropBlob(c, key);
    throw new HttpError(503, "storage_unavailable");
  }
  try {
    await tx(c.db, async () => {
    const seq = (await c.db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM screenshots").get() as { s: number }).s;
    await c.db
      .prepare(
        `INSERT INTO screenshots (id, user_id, game_id, device_id, kind, trig, variant, caption, taken_at, created_at, mime, width, height, bytes, blob_key, ui_key, ui_bytes, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, d.user_id, d.game_id, d.id, kind, trig, variant, caption, taken, nowS(c), mime, info.width, info.height, buf.length, key, uiKey, ui?.length ?? 0, seq);
    });
  } catch (e) {
    await dropBlob(c, key);
    if (uiKey) await dropBlob(c, uiKey);
    throw e;
  }
  if (kind === "auto") await attachShot(c, d, id, trig);
  for (const r of evict) {
    await dropBlob(c, r.blob_key);
    if (r.ui_key) await dropBlob(c, r.ui_key);
  }
  return { id, evicted: evict.map((r) => r.id) };
}

/** Removes blobs without a row and rows without a blob. */
export async function sweepOrphans(c: Ctx): Promise<{ blobs: number; rows: number }> {
  const keys = new Set(await c.blobs.list("shots/"));
  const rows = await c.db.prepare("SELECT id, blob_key, ui_key FROM screenshots").all() as { id: string; blob_key: string; ui_key: string }[];
  const known = new Set(rows.flatMap((r) => (r.ui_key ? [r.blob_key, r.ui_key] : [r.blob_key])));
  let blobs = 0;
  let missing = 0;
  for (const k of keys) {
    if (!known.has(k)) {
      await dropBlob(c, k);
      blobs++;
    }
  }
  for (const r of rows) {
    if (!keys.has(r.blob_key)) {
      await c.db.prepare("DELETE FROM screenshots WHERE id = ?").run(r.id);
      if (r.ui_key && keys.has(r.ui_key)) await dropBlob(c, r.ui_key);
      missing++;
    } else if (r.ui_key && !keys.has(r.ui_key)) {
      // The shot survives without its layer.
      await c.db.prepare("UPDATE screenshots SET ui_key = '', ui_bytes = 0 WHERE id = ?").run(r.id);
    }
  }
  return { blobs, rows: missing };
}
