import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { parseSigned } from "hono/utils/cookie";
import { WebSocket, WebSocketServer } from "ws";
import { type Ctx, SESSION_COOKIE, authFailure, cookieName, ipOf, mergedState, userBySid } from "./ctx.js";
import { GAME_RE, Gate, HttpError } from "./util.js";
import { locationMsg } from "./live.js";
import { stripBase } from "./base.js";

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
  const perIp = new Gate(c.cfg.wsPerIp);

  const onUpgrade = async (req: IncomingMessage, sock: Duplex, head: Buffer): Promise<void> => {
    const m = PATH_RE.exec(stripBase((req.url ?? "").split("?")[0], c.cfg.basePath));
    if (!m || !GAME_RE.test(m[1])) return reject(sock, "404 Not Found");
    const xff = req.headers["x-forwarded-for"];
    const ip = ipOf(c.cfg, Array.isArray(xff) ? xff.join(",") : xff, req.socket.remoteAddress);
    if (c.limiter.take(`ip:${ip}`, c.cfg.rateIpPerMin)) return reject(sock, "429 Too Many Requests");
    const origin = req.headers.origin;
    if (origin && origin !== new URL(c.cfg.publicUrl).origin) return reject(sock, "403 Forbidden");
    const cookies = Object.fromEntries((req.headers.cookie ?? "").split(";").map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
    let u;
    let sid: string | false | undefined;
    try {
      const name = cookieName(c, SESSION_COOKIE);
      const raw = cookies[name];
      sid = raw ? (await parseSigned(`${name}=${raw}`, c.secret, name))[name] : undefined;
      u = await userBySid(c, sid);
    } catch {
      sid = false;
    }
    if (!u) {
      const bad = sid === false && authFailure(c, ip, new HttpError(401, "unauthorized")).status === 429;
      return reject(sock, bad ? "429 Too Many Requests" : "401 Unauthorized");
    }
    const gid = m[1];
    const known = await c.db
      .prepare("SELECT 1 FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL UNION SELECT 1 FROM game_state WHERE user_id = ? AND game_id = ?")
      .get(u.id, gid, u.id, gid);
    if (!known) return reject(sock, "404 Not Found");
    const key = `${u.id}:${gid}`;
    if ((c.live.get(key)?.size ?? 0) >= MAX_PER_KEY) return reject(sock, "429 Too Many Requests");
    if (!perIp.enter(ip)) return reject(sock, "429 Too Many Requests");
    let held = true;
    const release = (): void => {
      if (held) perIp.leave(ip);
      held = false;
    };
    sock.once("close", release);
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
        release();
        clearInterval(timer);
        set.delete(send);
        if (!set.size) c.live.delete(key);
      });
      void mergedState(c, u.id, gid)
        .then(({ location: loc }) => send(loc ? locationMsg(loc) : JSON.stringify({ type: "location", location: null })))
        .catch(() => ws.terminate());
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
