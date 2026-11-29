import { deflateSync } from "node:zlib";

export interface IconColors {
  bg: string;
  primary: string;
  accent: string;
}

function hex(c: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  const n = parseInt(m ? m[1] : "000000", 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng(size: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const smooth = (d: number, px: number) => Math.min(1, Math.max(0, 0.5 - d / px));

/**
 * Placeholder mark: a ring around a four point star. `maskable` fills the
 * whole canvas and shrinks the art into the 80% safe zone; otherwise the
 * canvas is a rounded square with transparent corners.
 */
export function renderIcon(size: number, colors: IconColors, maskable: boolean): Buffer {
  const bg = hex(colors.bg);
  const pri = hex(colors.primary);
  const acc = hex(colors.accent);
  const px = new Uint8Array(size * size * 4);
  const c = size / 2;
  const art = maskable ? 0.62 : 0.78;
  const R = (size / 2) * art;
  const aa = 1.2;
  const corner = size * 0.22;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c;
      const dy = y + 0.5 - c;
      let alpha = 1;
      if (!maskable) {
        const qx = Math.abs(dx) - (c - corner);
        const qy = Math.abs(dy) - (c - corner);
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - corner;
        alpha = smooth(d, aa);
      }
      let r = bg[0], g = bg[1], b = bg[2];
      const dist = Math.hypot(dx, dy);
      const mix = (col: number[], a: number) => {
        r += (col[0] - r) * a;
        g += (col[1] - g) * a;
        b += (col[2] - b) * a;
      };
      mix(pri, smooth(dist - R, aa));
      // ring: primary disc minus inner hole
      const hole = 1 - smooth(dist - R * 0.8, aa);
      mix(bg, hole);
      // star: |x|^0.6 + |y|^0.6 <= r^0.6 (astroid)
      const sr = R * 0.62;
      const ast = Math.pow(Math.abs(dx) / sr, 0.7) + Math.pow(Math.abs(dy) / sr, 0.7) - 1;
      mix(acc, smooth(ast * sr * 0.35, aa));
      const i = (y * size + x) * 4;
      px[i] = Math.round(r);
      px[i + 1] = Math.round(g);
      px[i + 2] = Math.round(b);
      px[i + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(size, px);
}
