import { promisify } from "node:util";
import { crc32, deflate, inflateRaw } from "node:zlib";

/** Where a save keeps the picture its game shows for it (the pack's `cloud_save.preview`, spec 4.6). */
export interface SavePreview {
  /** The file of the zip the save is; without it the save itself. */
  file?: string;
  offset: number;
  width: number;
  height: number;
  /** Bytes of a pixel, in order; alpha is ignored. */
  format: "argb" | "rgba" | "bgra" | "rgb";
}

const CHANNELS: Record<SavePreview["format"], [size: number, r: number, g: number, b: number]> = {
  argb: [4, 1, 2, 3], rgba: [4, 0, 1, 2], bgra: [4, 2, 1, 0], rgb: [3, 0, 1, 2],
};
/** What a file of a save may unpack to. */
const MAX_FILE = 16 * 1024 * 1024;
const MAX_SIDE = 1024;

export function badPreview(v: unknown): boolean {
  const p = v as Record<string, unknown> | null;
  const int = (x: unknown, min: number, max: number) => typeof x === "number" && Number.isInteger(x) && x >= min && x <= max;
  return !p || typeof p !== "object" || Array.isArray(p) || (p.file !== undefined && (typeof p.file !== "string" || !p.file)) ||
    !int(p.offset, 0, MAX_FILE) || !int(p.width, 1, MAX_SIDE) || !int(p.height, 1, MAX_SIDE) || typeof p.format !== "string" || !Object.hasOwn(CHANNELS, p.format);
}

const inflate = promisify(inflateRaw) as (b: Buffer, o: object) => Promise<Buffer>;
const pack = promisify(deflate) as (b: Buffer, o: object) => Promise<Buffer>;

/** One file of a zip, or null. Reads past the end throw. */
async function unzip(zip: Buffer, name: string): Promise<Buffer | null> {
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) return null;
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLen = zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 46, at + 46 + nameLen) === name) {
      const method = zip.readUInt16LE(at + 10);
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return method === 0 ? data : method === 8 ? inflate(data, { maxOutputLength: MAX_FILE }) : null;
    }
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return null;
}

function chunk(type: string, data: Buffer): Buffer {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, "latin1");
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
}

/** The picture of a save as a PNG, or null when the save holds none where the pack says. */
export async function savePreview(save: Uint8Array, p: SavePreview): Promise<Buffer | null> {
  let src: Buffer | null = Buffer.from(save.buffer, save.byteOffset, save.byteLength);
  try {
    if (p.file) src = await unzip(src, p.file);
  } catch {
    return null;
  }
  const [size, r, g, b] = CHANNELS[p.format];
  if (!src || src.length < p.offset + p.width * p.height * size) return null;
  // Rows of RGB, each stored as its difference from the pixel before (PNG filter 1).
  const raw = Buffer.alloc((p.width * 3 + 1) * p.height);
  let to = 0;
  let from = p.offset;
  for (let y = 0; y < p.height; y++) {
    raw[to++] = 1;
    let pr = 0, pg = 0, pb = 0;
    for (let x = 0; x < p.width; x++, from += size) {
      raw[to++] = src[from + r] - pr;
      raw[to++] = src[from + g] - pg;
      raw[to++] = src[from + b] - pb;
      pr = src[from + r]; pg = src[from + g]; pb = src[from + b];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(p.width, 0);
  head.writeUInt32BE(p.height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", await pack(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}
