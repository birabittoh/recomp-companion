import { options } from "preact";
import { brand } from "./brand";

/** Where a scoped app is mounted ("/games/<default game>"), so several can share one host; "" at the root. */
export const BASE = brand.scoped && brand.default_game_id ? `/games/${encodeURIComponent(brand.default_game_id)}` : "";

export const inBase = (path: string, base = BASE): boolean => !base || path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`);

/** A root relative address of this app as the browser must ask for it; anything else is returned as is. */
export function withBase(path: string, base = BASE): string {
  if (!base || !path.startsWith("/") || path.startsWith("//") || inBase(path, base)) return path;
  return path === "/" || path.startsWith("/?") ? base + path.slice(1) : base + path;
}

// Links and pictures are written from the app's root: mount them as they are created.
if (BASE) {
  const next = options.vnode;
  options.vnode = (v) => {
    const p = v.props as { href?: unknown; src?: unknown };
    if (v.type === "a" && typeof p.href === "string") p.href = withBase(p.href);
    if (v.type === "img" && typeof p.src === "string") p.src = withBase(p.src);
    next?.(v);
  };
}
