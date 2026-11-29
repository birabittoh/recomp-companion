import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { GAME_ID, SHOT_MAX, catalogue, iconSvg, initialShots, initialState, mapSvg, pack, shotSvg } from "./fixtures.ts";

// In-memory stand-in for the real server: enough surface for UI work.
export function mockPlugin(): Plugin {
  let loggedIn = false;
  let spoilers = false;
  let userName = "Mock Player";
  let state = initialState();
  let shots = initialShots();
  let devices = [
    { id: "d1", name: "DESKTOP-ABC", game_id: GAME_ID, game_title: pack.title, platform: "win-amd64", created_at: 1764000000, last_seen: Math.floor(Date.now() / 1000) },
    { id: "d2", name: "Pixel 8", game_id: GAME_ID, game_title: pack.title, platform: "android-arm64", created_at: 1764100000, last_seen: 1764300000 },
  ];
  const started = Date.now();

  const send = (res: ServerResponse, status: number, body: unknown, type = "application/json") => {
    res.statusCode = status;
    res.setHeader("Content-Type", type);
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const err = (res: ServerResponse, status: number, error: string) => send(res, status, { ok: false, error });
  const readBody = (req: IncomingMessage) =>
    new Promise<any>((ok) => {
      let s = "";
      req.on("data", (c) => (s += c));
      req.on("end", () => {
        try { ok(JSON.parse(s || "{}")); } catch { ok({}); }
      });
    });

  const redirect = (res: ServerResponse, to: string) => {
    res.statusCode = 302;
    res.setHeader("Location", to);
    res.end();
  };

  const quota = () => ({
    auto_left: Math.max(0, SHOT_MAX - shots.filter((s) => s.kind === "auto").length),
    manual_left: Math.max(0, SHOT_MAX - shots.filter((s) => s.kind === "manual").length),
    auto_max: SHOT_MAX,
    manual_max: SHOT_MAX,
  });

  const summary = () => {
    const done = catalogue.milestones.filter((m) => state.milestones?.[m.id]?.done).length;
    const ach = Object.values(state.achievements ?? {}).filter((a) => a.unlocked).length;
    return {
      game_id: GAME_ID, title: pack.title, icon: pack.icon, last_seen: Math.floor(Date.now() / 1000),
      percent: Math.floor((done / catalogue.milestones.length) * 100),
      milestones_done: done, milestones_total: catalogue.milestones.length,
      achievements_done: ach, achievements_total: catalogue.achievements.length,
    };
  };

  return {
    name: "rcomp-mock",
    configureServer(server) {
      console.log("[mock] serving fixture game", GAME_ID, "(pair code ABCD-2345 is valid)");
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://x");
        const p = url.pathname;
        const m = req.method ?? "GET";
        if (!p.startsWith("/api/") && !p.startsWith("/auth/") && !p.startsWith("/packs/")) return next();

        if (p === "/auth/dev/login" || p === "/auth/discord/login") {
          loggedIn = true;
          userName = url.searchParams.get("name") || userName;
          return redirect(res, url.searchParams.get("next") || "/");
        }
        if (p === "/auth/logout") { loggedIn = false; return send(res, 200, { ok: true }); }
        if (p === "/api/v1/config") return send(res, 200, { ok: true, discord_enabled: true, dev_login: true, public_url: "http://localhost:5173" });

        if (p.startsWith("/packs/")) {
          const rest = p.split("/").slice(3).join("/");
          if (rest === "pack.json") return send(res, 200, pack);
          if (rest === "icon.svg") return send(res, 200, iconSvg, "image/svg+xml");
          const mm = /^maps\/(\w+)\.svg$/.exec(rest);
          if (mm) return send(res, 200, mapSvg(mm[1]), "image/svg+xml");
          return err(res, 404, "not_found");
        }

        // Screenshot bytes stay public so plain <img> works, like a presigned URL.
        const raw = /^\/api\/v1\/screenshots\/(\w+)\/raw$/.exec(p);
        if (raw) return send(res, 200, shotSvg(raw[1]), "image/svg+xml");

        if (!loggedIn) return err(res, 401, "unauthorized");

        if (p === "/api/v1/me" && m === "GET")
          return send(res, 200, { ok: true, user: { id: "u1", name: userName, avatar_url: null }, settings: { spoilers } });
        if (p === "/api/v1/me" && m === "PATCH") {
          const b = await readBody(req);
          if (typeof b.settings?.spoilers === "boolean") spoilers = b.settings.spoilers;
          return send(res, 200, { ok: true, settings: { spoilers } });
        }
        if (p === "/api/v1/me" && m === "DELETE") { loggedIn = false; return send(res, 200, { ok: true }); }
        if (p === "/api/v1/games") return send(res, 200, [summary()]);
        if (p === `/api/v1/games/${GAME_ID}`) {
          state.stats!.play_time = 41 * 3600 + 12 * 60 + 9 + Math.floor((Date.now() - started) / 1000);
          return send(res, 200, { ok: true, pack, catalogue: redact(url.searchParams.get("spoilers") === "1" || spoilers), state, summary: summary() });
        }
        if (p === `/api/v1/games/${GAME_ID}/screenshots`) return send(res, 200, { ok: true, screenshots: shots, quota: quota() });
        const del = /^\/api\/v1\/screenshots\/(\w+)$/.exec(p);
        if (del && m === "DELETE") { shots = shots.filter((s) => s.id !== del[1]); return send(res, 200, { ok: true }); }
        if (p === "/api/v1/devices") return send(res, 200, devices);
        const dd = /^\/api\/v1\/devices\/(\w+)$/.exec(p);
        if (dd && m === "DELETE") { devices = devices.filter((d) => d.id !== dd[1]); return send(res, 200, { ok: true }); }
        if (p === "/api/v1/pair/claim" && m === "POST") {
          const b = await readBody(req);
          return b.pair_code === "ABCD2345" ? send(res, 200, { ok: true }) : err(res, 404, "not_found");
        }
        const pi = /^\/api\/v1\/pair\/(\w+)$/.exec(p);
        if (pi) {
          return pi[1] === "ABCD2345"
            ? send(res, 200, { ok: true, device_name: "DESKTOP-ABC", game_title: pack.title, game_id: GAME_ID, platform: "win-amd64" })
            : err(res, 404, "not_found");
        }
        return err(res, 404, "not_found");
      });
    },
  };

  function redact(show: boolean) {
    if (show) return catalogue;
    return {
      ...catalogue,
      milestones: catalogue.milestones.map((x) =>
        x.secret && !state.milestones?.[x.id]?.done ? { id: x.id, category: x.category, order: x.order, secret: true, total: x.total } : x,
      ),
    };
  }
}
