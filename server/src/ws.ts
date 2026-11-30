import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { parseSigned } from "hono/utils/cookie";
import { WebSocket, WebSocketServer } from "ws";
import { type Ctx, SESSION_COOKIE, mergedState, userBySid } from "./ctx.js";
import { GAME_RE } from "./util.js";
import { locationMsg } from "./live.js";

const PATH_RE = /^\/api\/v1\/games\/([a-z0-9_-]{1,64})\/live$/;
const PING_MS = 25_000;
const MAX_PER_KEY = 8;

function reject(sock: Duplex, status: string): void {
  sock.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  sock.destroy();
}

/** Live location sockets: GET /api/v1/games/:id/live, cookie authenticated, server to browser only. */
export function attachLive(server: Server, c: Ctx, pingMs = PING_MS): { close: () => void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  const onUpgrade = async (req: IncomingMessage, sock: Duplex, head: Buffer): Promise<void> => {
    const m = PATH_RE.exec((req.url ?? "").split("?")[0]);
    if (!m || !GAME_RE.test(m[1])) return reject(sock, "404 Not Found");
    const origin = req.headers.origin;
    if (origin && origin !== new URL(c.cfg.publicUrl).origin) return reject(sock, "403 Forbidden");
    const cookies = Object.fromEntries((req.headers.cookie ?? "").split(";").map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
    let u;
    try {
      const raw = cookies[SESSION_COOKIE];
      u = userBySid(c, raw ? (await parseSigned(`${SESSION_COOKIE}=${raw}`, c.secret, SESSION_COOKIE))[SESSION_COOKIE] : undefined);
    } catch {
      u = undefined;
    }
    if (!u) return reject(sock, "401 Unauthorized");
    const gid = m[1];
    const known = c.db
      .prepare("SELECT 1 FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL UNION SELECT 1 FROM game_state WHERE user_id = ? AND game_id = ?")
      .get(u.id, gid, u.id, gid);
    if (!known) return reject(sock, "404 Not Found");
    const key = `${u.id}:${gid}`;
    if ((c.live.get(key)?.size ?? 0) >= MAX_PER_KEY) return reject(sock, "429 Too Many Requests");
    wss.handleUpgrade(req, sock, head, (ws) => {
      const send = (msg: string): void => {
        if (ws.readyState === WebSocket.OPEN) ws.send(msg);
      };
      let set = c.live.get(key);
      if (!set) c.live.set(key, (set = new Set()));
      set.add(send);
      let alive = true;
      const timer = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
      }, pingMs);
      timer.unref();
      ws.on("pong", () => (alive = true));
      ws.on("message", () => (alive = true));
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearInterval(timer);
        set.delete(send);
        if (!set.size) c.live.delete(key);
      });
      const loc = mergedState(c, u.id, gid).location;
      send(loc ? locationMsg(loc) : JSON.stringify({ type: "location", location: null }));
    });
  };

  const handler = (req: IncomingMessage, sock: Duplex, head: Buffer): void => {
    sock.on("error", () => sock.destroy());
    void onUpgrade(req, sock, head).catch(() => sock.destroy());
  };
  server.on("upgrade", handler);
  return {
    close: () => {
      server.off("upgrade", handler);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
