import { tx } from "./db.js";
import { type Ctx, type DeviceRow, mergedState, nowS } from "./ctx.js";
import { HttpError, ID_RE, randomB64u, randomHex } from "./util.js";
import { sniffImage } from "./imageinfo.js";
import type { AlbumEntry, PublicState } from "./state.js";

interface ImageRow {
  id: string;
  key: string;
  blob_key: string;
  seq: number;
}

/** Album pictures are small, so they have their own count cap and are not part of the screenshot byte budget. */
async function dropBlob(c: Ctx, key: string): Promise<void> {
  try {
    await c.blobs.delete(key);
  } catch (e) {
    c.log("warn", `blob delete failed for ${key}: ${(e as Error).message}`);
  }
}

/** Entries past the image cap never get a picture, so nobody asks for one. */
const wantedEntries = (c: Ctx, entries: AlbumEntry[]): AlbumEntry[] => entries.slice(0, c.cfg.albumMaxImages);

/** Keys of the first entries of the album that have no stored picture. */
export async function albumMissing(c: Ctx, userId: string, gameId: string, entries: AlbumEntry[] | undefined): Promise<string[]> {
  if (!entries?.length) return [];
  const have = new Set(
    (await c.db.prepare("SELECT key FROM album_images WHERE user_id = ? AND game_id = ?").all(userId, gameId) as { key: string }[]).map((r) => r.key),
  );
  return wantedEntries(c, entries).filter((e) => !have.has(e.key)).map((e) => e.key);
}

export async function storeAlbumImage(c: Ctx, d: DeviceRow, b: Record<string, unknown>): Promise<{ id: string; evicted: string[] }> {
  c.limiter.check(`album:${d.id}`, c.cfg.albumRatePerMin);
  if (typeof b.key !== "string" || !ID_RE.test(b.key)) throw new HttpError(400, "bad_id");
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

  const key = b.key;
  const id = `a_${randomHex(8)}`;
  const blobKey = `album/${d.user_id}/${d.game_id}/${randomB64u(12)}.${mime === "image/webp" ? "webp" : "jpg"}`;
  try {
    await c.blobs.put(blobKey, buf, mime);
  } catch (e) {
    c.log("error", `blob put failed: ${(e as Error).message}`);
    await dropBlob(c, blobKey);
    throw new HttpError(503, "storage_unavailable");
  }
  const wanted = new Set(wantedEntries(c, (await mergedState(c, d.user_id, d.game_id)).album?.entries ?? []).map((e) => e.key));
  wanted.add(key);
  const gone: ImageRow[] = [];
  try {
    await tx(c.db, async () => {
      const rows = await c.db.prepare("SELECT id, key, blob_key, seq FROM album_images WHERE user_id = ? AND game_id = ? ORDER BY seq ASC").all(d.user_id, d.game_id) as unknown as ImageRow[];
      const same = rows.filter((r) => r.key === key);
      const others = rows.filter((r) => r.key !== key);
      gone.push(...same);
      const over = others.length + 1 - c.cfg.albumMaxImages;
      if (over > 0) {
        // Pictures of photographs no longer in the album go first, then the oldest.
        const order = [...others.filter((r) => !wanted.has(r.key)), ...others.filter((r) => wanted.has(r.key))];
        gone.push(...order.slice(0, over));
      }
      for (const r of gone) await c.db.prepare("DELETE FROM album_images WHERE id = ?").run(r.id);
      const seq = (await c.db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM album_images").get() as { s: number }).s;
      await c.db
        .prepare("INSERT INTO album_images (id, user_id, game_id, key, mime, width, height, bytes, blob_key, created_at, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, d.user_id, d.game_id, key, mime, info.width, info.height, buf.length, blobKey, nowS(c), seq);
    });
  } catch (e) {
    await dropBlob(c, blobKey);
    throw e;
  }
  for (const r of gone) await dropBlob(c, r.blob_key);
  return { id, evicted: gone.filter((r) => r.key !== key).map((r) => r.key) };
}

export const albumImageUrl = (gameId: string, key: string, version: string): string =>
  `/api/v1/games/${gameId}/album/${encodeURIComponent(key)}/raw?v=${version}`;

/** The album for the PWA: every entry gains `image` when its picture is stored. */
export async function withAlbumImages(c: Ctx, userId: string, gameId: string, state: PublicState): Promise<PublicState> {
  if (!state.album) return state;
  const rows = await c.db.prepare("SELECT id, key FROM album_images WHERE user_id = ? AND game_id = ?").all(userId, gameId) as { id: string; key: string }[];
  const ver = new Map(rows.map((r) => [r.key, r.id]));
  return { ...state, album: state.album.map((e) => (ver.has(e.key) ? { ...e, image: albumImageUrl(gameId, e.key, ver.get(e.key)!) } : e)) };
}

export async function albumBlobKeys(c: Ctx, userId: string): Promise<string[]> {
  return (await c.db.prepare("SELECT blob_key FROM album_images WHERE user_id = ?").all(userId) as { blob_key: string }[]).map((r) => r.blob_key);
}

/** Removes album blobs without a row and rows without a blob. */
export async function sweepAlbumOrphans(c: Ctx): Promise<{ blobs: number; rows: number }> {
  const keys = new Set(await c.blobs.list("album/"));
  const rows = await c.db.prepare("SELECT id, blob_key FROM album_images").all() as { id: string; blob_key: string }[];
  const known = new Set(rows.map((r) => r.blob_key));
  let blobs = 0;
  let missing = 0;
  for (const k of keys)
    if (!known.has(k)) {
      await dropBlob(c, k);
      blobs++;
    }
  for (const r of rows)
    if (!keys.has(r.blob_key)) {
      await c.db.prepare("DELETE FROM album_images WHERE id = ?").run(r.id);
      missing++;
    }
  return { blobs, rows: missing };
}
