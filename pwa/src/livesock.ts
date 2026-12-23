import { withBase } from "./base";
import type { BlobInfo, Location } from "./types";

/** Small blobs as they change, with their base64 bytes; null for one that is gone. */
export type PushedBlobs = Record<string, (BlobInfo & { data: string }) | null>;

export interface LiveOpts {
  onBlobs?: (b: PushedBlobs) => void;
  WS?: typeof WebSocket;
  doc?: Document;
  loc?: { protocol: string; host: string };
  /** Test hook: reconnect delay for attempt n (0 based), ms. */
  delay?: (attempt: number) => number;
}

const backoff = (n: number) => Math.min(30_000, 1000 * 2 ** n) * (0.75 + Math.random() * 0.5);

/**
 * Live location socket for a game while the page is visible. Reconnects with
 * backoff and closes while hidden. The REST poll keeps running as the fallback,
 * so a socket that cannot connect only costs the extra latency. Returns stop.
 */
export function openLive(gameId: string, onLocation: (l: Location) => void, o: LiveOpts = {}): () => void {
  const WS = o.WS ?? (typeof WebSocket === "undefined" ? undefined : WebSocket);
  const doc = o.doc ?? document;
  const where = o.loc ?? location;
  if (!WS) return () => {};
  const url = `${where.protocol === "https:" ? "wss:" : "ws:"}//${where.host}${withBase(`/api/v1/games/${encodeURIComponent(gameId)}/live`)}`;
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopped = false;
  const visible = () => doc.visibilityState === "visible";

  const close = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const w = ws;
    ws = null;
    if (w) {
      w.onclose = w.onmessage = w.onerror = null;
      try {
        w.close();
      } catch {
        /* already closed */
      }
    }
  };
  const retry = () => {
    if (stopped || !visible() || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      connect();
    }, (o.delay ?? backoff)(attempt++));
  };
  const connect = () => {
    if (stopped || !visible() || ws) return;
    let w: WebSocket;
    try {
      w = new WS(url);
    } catch {
      retry();
      return;
    }
    ws = w;
    w.onmessage = (e) => {
      attempt = 0;
      try {
        const m = JSON.parse(String(e.data));
        if (m && m.type === "location" && m.location && typeof m.location.x === "number") onLocation(m.location as Location);
        else if (m && m.type === "blobs" && m.blobs && typeof m.blobs === "object") o.onBlobs?.(m.blobs as PushedBlobs);
      } catch {
        /* ignore malformed frames */
      }
    };
    w.onclose = () => {
      if (ws === w) ws = null;
      retry();
    };
    w.onerror = () => {};
  };
  const onVis = () => {
    if (visible()) {
      attempt = 0;
      connect();
    } else close();
  };
  doc.addEventListener("visibilitychange", onVis);
  connect();
  return () => {
    stopped = true;
    close();
    doc.removeEventListener("visibilitychange", onVis);
  };
}
