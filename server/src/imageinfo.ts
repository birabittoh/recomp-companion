export interface ImageInfo {
  mime: "image/jpeg" | "image/webp" | "image/png";
  width: number;
  height: number;
}

function jpeg(b: Buffer): ImageInfo | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    let m = b[i + 1];
    while (m === 0xff && i + 2 < b.length) {
      i++;
      m = b[i + 1];
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) return null;
    const len = b.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (i + 9 > b.length) return null;
      const height = b.readUInt16BE(i + 5);
      const width = b.readUInt16BE(i + 7);
      return width && height ? { mime: "image/jpeg", width, height } : null;
    }
    i += 2 + len;
  }
  return null;
}

function webp(b: Buffer): ImageInfo | null {
  if (b.length < 30 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") return null;
  const tag = b.toString("latin1", 12, 16);
  let width = 0;
  let height = 0;
  if (tag === "VP8 ") {
    // 3 byte frame tag, then the start code 9d 01 2a, then 14 bit sizes.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    width = b.readUInt16LE(26) & 0x3fff;
    height = b.readUInt16LE(28) & 0x3fff;
  } else if (tag === "VP8L") {
    if (b[20] !== 0x2f) return null;
    const v = b.readUInt32LE(21);
    width = (v & 0x3fff) + 1;
    height = ((v >> 14) & 0x3fff) + 1;
  } else if (tag === "VP8X") {
    width = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1;
    height = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1;
  } else return null;
  return width && height ? { mime: "image/webp", width, height } : null;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function png(b: Buffer): ImageInfo | null {
  if (b.length < 24 || !b.subarray(0, 8).equals(PNG_MAGIC) || b.toString("latin1", 12, 16) !== "IHDR") return null;
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  return width && height ? { mime: "image/png", width, height } : null;
}

/** Sniffs the real format and dimensions from the header; null if unsupported. */
export function sniffImage(b: Buffer): ImageInfo | null {
  return jpeg(b) ?? webp(b) ?? png(b);
}
