export type SaveResult = "shared" | "downloaded" | "cancelled";

export const withDownload = (url: string) => url + (url.includes("?") ? "&" : "?") + "download=1";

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

/**
 * Saves an image: the share sheet with the file where the platform can share
 * files (phones: "Save to gallery"), otherwise a plain download. Never blocks
 * the context menu, so long press keeps working too.
 */
export async function saveImage(
  url: string,
  filename: string,
  env: Env = { nav: navigator, doc: document, fetchFn: (...a) => fetch(...a) },
): Promise<SaveResult> {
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
