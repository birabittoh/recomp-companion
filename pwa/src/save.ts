export type SaveResult = "shared" | "downloaded" | "cancelled";

export const withDownload = (url: string) => url + (url.includes("?") ? "&" : "?") + "download=1";

export const albumFilename = (gameId: string, key: string): string => `${gameId}-album-${key.replace(/[^a-z0-9_.-]/g, "_")}.jpg`;

export function shotFilename(gameId: string, takenAt: number, kind: string, variant?: string | null): string {
  const d = new Date(takenAt * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  return `${gameId}-${stamp}-${kind}${variant && variant !== "full" ? `-${variant}` : ""}.jpg`;
}

interface Env {
  nav: Pick<Navigator, "canShare" | "share">;
  doc: Document;
  fetchFn: typeof fetch;
}

const defaultEnv = (): Env => ({ nav: navigator, doc: document, fetchFn: (...a) => fetch(...a) });

async function fetchBlob(url: string, fetchFn: typeof fetch): Promise<Blob> {
  const res = await fetchFn(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/**
 * The game image with its UI layer drawn over it, at the game image's size.
 * The layer is straight alpha, which is what drawImage expects.
 */
export async function compositeLayers(baseUrl: string, uiUrl: string, env: Env = defaultEnv()): Promise<Blob> {
  const [base, ui] = await Promise.all([fetchBlob(baseUrl, env.fetchFn), fetchBlob(uiUrl, env.fetchFn)]);
  const [b, u] = await Promise.all([createImageBitmap(base), createImageBitmap(ui)]);
  const canvas = env.doc.createElement("canvas");
  canvas.width = b.width;
  canvas.height = b.height;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no 2d context");
  g.drawImage(b, 0, 0);
  g.drawImage(u, 0, 0, b.width, b.height);
  return new Promise((resolve, reject) => canvas.toBlob((x) => (x ? resolve(x) : reject(new Error("encode failed"))), "image/jpeg", 0.92));
}

/** Like saveImage, for an image made here rather than fetched. */
export async function saveBlob(blob: Blob, filename: string, env: Env = defaultEnv()): Promise<SaveResult> {
  const file = new File([blob], filename, { type: blob.type || "image/jpeg" });
  if (env.nav.canShare?.({ files: [file] })) {
    try {
      await env.nav.share({ files: [file], title: filename });
      return "shared";
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") return "cancelled";
    }
  }
  const href = URL.createObjectURL(blob);
  const a = env.doc.createElement("a");
  a.href = href;
  a.download = filename;
  a.rel = "noopener";
  env.doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
  return "downloaded";
}

/**
 * Saves an image: the share sheet with the file where the platform can share
 * files (phones: "Save to gallery"), otherwise a plain download. Never blocks
 * the context menu, so long press keeps working too.
 */
export async function saveImage(url: string, filename: string, env: Env = defaultEnv()): Promise<SaveResult> {
  try {
    const res = await env.fetchFn(url, { credentials: "same-origin" });
    if (res.ok) {
      const blob = await res.blob();
      const file = new File([blob], filename, { type: blob.type || "image/jpeg" });
      if (env.nav.canShare?.({ files: [file] })) {
        try {
          await env.nav.share({ files: [file], title: filename });
          return "shared";
        } catch (e) {
          if ((e as DOMException)?.name === "AbortError") return "cancelled";
          // fall through to a download
        }
      }
    }
  } catch {
    /* cross-origin without CORS: download link below */
  }
  const a = env.doc.createElement("a");
  a.href = withDownload(url);
  a.download = filename;
  a.rel = "noopener";
  env.doc.body.appendChild(a);
  a.click();
  a.remove();
  return "downloaded";
}
