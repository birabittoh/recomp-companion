// Creations and the Showcase, the client side of the rules in spec 3.6: pure helpers, no Preact.

/** Most tags one published entry carries (the server refuses more). */
export const MAX_TAGS = 3;

/** The shape of a tag id in a pack (the server checks the same). */
export const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** A picture as the API takes it: base64 bytes and their mime type; null asks for none (a PATCH removes it). */
export type ImageArg = { mime: string; data: string } | null;

const DATA_URL = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Splits a `data:image/…;base64,…` URL (what canvas.toDataURL gives) into the API's picture argument. Anything
 * else, including an empty string or another mime type, is null: the server takes only webp, jpeg and png.
 */
export function dataUrlToImage(url: string | null | undefined): { mime: string; data: string } | null {
  const m = DATA_URL.exec(url ?? "");
  return m ? { mime: m[1], data: m[2] } : null;
}
