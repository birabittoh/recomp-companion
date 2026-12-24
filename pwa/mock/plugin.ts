import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { creationsMock } from "./creations.ts";
import { AREAS, GAME_ID, SHOT_MAX, catalogue, frameLightSvg, homeBgSvg, iconSvg, iconSvg2, logoSvg, initialShots, initialState, mapMarkers, mapSvg, pack, shotSvg, stringsIt } from "./fixtures.ts";

// In-memory stand-in for the real server: enough surface for UI work.
export function mockPlugin(): Plugin {
  let loggedIn = false;
  let spoilers = false;
  let shareStats = true;
  let userName = "Mock Player";
  let state = initialState();
  let shots = initialShots();
  let seen: { base: Record<string, number>; places: Record<string, Record<string, number>>; entries?: Record<string, Record<string, number>> } | null = null;
  let devices = [
    { id: "d1", name: "DESKTOP-ABC", game_id: GAME_ID, game_title: pack.title, platform: "win-amd64", game_version: "1.2.0", created_at: 1764000000, last_seen: Math.floor(Date.now() / 1000) },
    { id: "d2", name: "Pixel 8", game_id: GAME_ID, game_title: pack.title, platform: "android-arm64", game_version: "1.1.0", created_at: 1764100000, last_seen: 1764300000 },
  ];
  const creations = creationsMock({ gameId: GAME_ID, pack, shots: () => shots, loggedIn: () => loggedIn, name: () => userName });
  const started = Date.now();
  // Fake game: online for a few minutes after the dev server starts, then "last seen".
  const presence = () => ({ online: true, playing: true, last_seen: Math.floor(Date.now() / 1000) });
  const reqs = new Map<string, { type: string; params: any; at: number }>();
  let nextShot = 11;
  const answer = (r: { type: string; params: any }) => {
    if (r.type === "location") {
      state.location = { map_id: "world", x: 300 + Math.floor(Math.random() * 1400), y: 300 + Math.floor(Math.random() * 1400), label: "Glass Fields" };
      return { ok: true, data: state.location };
    }
    if (r.type === "crew")
      return { ok: true, data: { members: [
        { id: "aria", name: "Aria", level: 18, hp: 212, hp_max: 260, exp: 5400 },
        { id: "bram", name: "Bram", level: 17, hp: 140, hp_max: 301, exp: 4700 },
        { id: "fen", name: "Fen", level: 16, hp: 99, hp_max: 99, exp: 4100 },
      ] } };
    if (r.type === "screenshot") {
      const id = `s${nextShot++}`;
      shots = [{ id, kind: "manual", variant: r.params?.variant === "no_ui" ? "no_ui" : "full", caption: "Requested from the PWA", trigger: null, taken_at: Math.floor(Date.now() / 1000), width: 960, height: 540, bytes: 70000, url: `/api/v1/screenshots/${id}/raw` }, ...shots];
      return { ok: true, data: { id } };
    }
    return { ok: false, data: null };
  };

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
    max_auto: SHOT_MAX,
    max_manual: SHOT_MAX,
    auto_used: shots.filter((s) => s.kind === "auto").length,
    manual_used: shots.filter((s) => s.kind === "manual").length,
    user_bytes: shots.reduce((n, s) => n + s.bytes, 0),
    user_bytes_max: 8 * 1024 * 1024,
  });

  const summary = () => {
    const done = catalogue.milestones.filter((m) => state.milestones?.[m.id]?.done).length;
    const ach = Object.values(state.achievements ?? {}).filter((a) => a.unlocked).length;
    return {
      game_id: GAME_ID, online: true, playing: true, title: pack.title, icon: pack.icon, last_seen: Math.floor(Date.now() / 1000),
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
        if (p === "/api/v1/config") return send(res, 200, { ok: true, discord_enabled: true, dev_login: true, public_url: "http://localhost:5173", build: { app: "0123abc", module: "4567def" } });

        if (p === `/api/v1/packs/${GAME_ID}/strings/it`) return send(res, 200, stringsIt);
        if (p.startsWith("/packs/")) {
          const rest = p.split("/").slice(3).join("/");
          if (rest === "pack.json") return send(res, 200, pack);
          if (rest === "icon.svg") return send(res, 200, iconSvg, "image/svg+xml");
          if (rest === "assets/home_bg.svg") return send(res, 200, homeBgSvg(), "image/svg+xml");
          if (rest === "assets/logo.svg") return send(res, 200, logoSvg, "image/svg+xml");
          if (rest === "assets/frame_light.svg") return send(res, 200, frameLightSvg, "image/svg+xml");
          const ic = /^assets\/icons\/(\w+)\.svg$/.exec(rest);
          if (ic) return send(res, 200, iconSvg2(ic[1]), "image/svg+xml");
          const mj = /^maps\/(\w+)\.json$/.exec(rest);
          if (mj && mapMarkers[mj[1]]) return send(res, 200, mapMarkers[mj[1]]);
          const mm = /^maps\/(\w+)\.svg$/.exec(rest);
          if (mm) return send(res, 200, mapSvg(mm[1]), "image/svg+xml");
          return err(res, 404, "not_found");
        }

        // Album pictures: same placeholder art, public like the screenshots.
        const alb = /^\/api\/v1\/games\/\w+\/album\/([\w.:-]+)\/raw$/.exec(p);
        if (alb) return send(res, 200, shotSvg(alb[1], 640, 480), "image/svg+xml");

        // Screenshot bytes stay public so plain <img> works, like a presigned URL.
        const raw = /^\/api\/v1\/screenshots\/(\w+)\/raw$/.exec(p);
        if (raw) {
          if (url.searchParams.get("download") === "1") res.setHeader("Content-Disposition", `attachment; filename="${GAME_ID}-20261124-120000-auto.svg"`);
          return send(res, 200, shotSvg(raw[1]), "image/svg+xml");
        }

        // Creations and the Showcase: public reads first (guests too), then the owner routes.
        const cr = await creations.route(m, p, url.searchParams, () => readBody(req));
        if (cr) return cr.type ? send(res, cr.status, cr.body, cr.type) : send(res, cr.status, cr.body);

        if (!loggedIn) return err(res, 401, "unauthorized");

        if (p === "/api/v1/me" && m === "GET")
          return send(res, 200, { ok: true, user: { id: "u1", name: userName, avatar_url: null }, settings: { spoilers, share_stats: shareStats } });
        if (p === "/api/v1/me" && m === "PATCH") {
          const b = await readBody(req);
          if (typeof b.settings?.spoilers === "boolean") spoilers = b.settings.spoilers;
          if (typeof b.settings?.share_stats === "boolean") shareStats = b.settings.share_stats;
          return send(res, 200, { ok: true, settings: { spoilers, share_stats: shareStats } });
        }
        if (p === "/api/v1/me" && m === "DELETE") { loggedIn = false; return send(res, 200, { ok: true }); }
        if (p === "/api/v1/games") return send(res, 200, [summary()]);
        if (p === `/api/v1/games/${GAME_ID}`) {
          state.stats!.play_time = 41 * 3600 + 12 * 60 + 9 + Math.floor((Date.now() - started) / 1000);
          // The player walks a circle in Harbor Town (30 s a lap), heading along the path.
          if (state.location?.map_id === "harbor") {
            const a = ((Date.now() - started) / 30000) * 2 * Math.PI;
            // Two enemies patrol on their own circles; ids 41 and 42 match the pack's start markers.
            const e = (id: number, cx: number, cz: number, r: number, k: number) => ({
              id: String(id), kind: "enemy", x: Math.round(cx + r * Math.cos(k * a)), y: Math.round(cz + r * Math.sin(k * a)), heading: -k * a + Math.PI / 2,
            });
            state.location = { ...state.location, x: Math.round(150 * Math.cos(a)), y: Math.round(150 * Math.sin(a)), heading: -a, actors: [e(41, 100, -120, 60, 2), e(43, -120, 80, 40, -1.5), { id: "91", kind: "npc", x: 40, y: 60, heading: 1 }] };
          }
          // Photo 3 fades in over two minutes, so the view can be watched changing.
          const dev = state.album?.find((e) => e.key === "photo_3");
          if (dev) dev.fields.haze = Math.max(0, 0.6 - ((Date.now() - started) / 120000) * 0.6);
          return send(res, 200, { ok: true, pack, catalogue: { ...redact(url.searchParams.get("spoilers") === "1" || spoilers), labels: { areas: AREAS } }, state, presence: presence(), summary: summary() });
        }
        if (p === `/api/v1/games/${GAME_ID}/screenshots`) return send(res, 200, { ok: true, screenshots: shots, quota: quota() });
        const del = /^\/api\/v1\/screenshots\/(\w+)$/.exec(p);
        if (del && m === "DELETE") { shots = shots.filter((s) => s.id !== del[1]); return send(res, 200, { ok: true }); }
        const rq = /^\/api\/v1\/games\/(\w+)\/requests(?:\/(\w+))?$/.exec(p);
        if (rq && m === "POST") {
          const b = await readBody(req);
          const id = `r_${reqs.size + 1}`;
          reqs.set(id, { type: b.type, params: b.params, at: Date.now() });
          return send(res, 200, { ok: true, id, expires_in: 60 });
        }
        if (rq && m === "GET" && rq[2]) {
          const r = reqs.get(rq[2]);
          if (!r) return err(res, 404, "not_found");
          if (Date.now() - r.at < 1500) return send(res, 200, { ok: true, status: "sent", type: r.type });
          return send(res, 200, { status: "done", type: r.type, ...answer(r) });
        }
        if (p === `/api/v1/games/${GAME_ID}/seen`) {
          // Kept for the dev server's life; merged as the server does.
          if (m === "PATCH") {
            const b = await readBody(req);
            seen ??= { base: {}, places: {} };
            for (const [id, v] of Object.entries((b.base ?? {}) as Record<string, number>)) if (seen.base[id] === undefined || v < seen.base[id]) seen.base[id] = v;
            for (const [pl, lv] of Object.entries((b.places ?? {}) as Record<string, Record<string, number>>)) Object.assign((seen.places[pl] ??= {}), lv);
            for (const [pl, lv] of Object.entries((b.entries ?? {}) as Record<string, Record<string, number>>)) (seen.entries ??= {})[pl] = lv;
          }
          return send(res, 200, { ok: true, seen });
        }
        if (p === `/api/v1/games/${GAME_ID}/aggregate`) {
          // ?empty=1 (or the "Mock Empty" user) exercises the not-enough-players state
          if (url.searchParams.get("empty") === "1" || userName === "empty") return send(res, 200, { ok: true, available: false, min_players: 5 });
          return send(res, 200, aggregate());
        }
        if (p === `/api/v1/games/${GAME_ID}/days`) return send(res, 200, { ok: true, days: dayList().map((d, i) => ({ date: d, events: 3 + (i % 2), play_seconds: 3900 - i * 600 })) });
        if (p === `/api/v1/games/${GAME_ID}/timeline`) return send(res, 200, timeline(url.searchParams.get("date") ?? dayList()[0]));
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

  function dayList() {
    return Array.from({ length: 5 }, (_, i) => new Date(Date.now() - i * 86400000 - 3600000).toISOString().slice(0, 10));
  }

  function timeline(date: string) {
    const base = Math.floor(Date.parse(`${date}T12:00:00Z`) / 1000);
    const ev = [
      { kind: "achievement", id: "3", title: "Collector", description: "Find 24 shards.", at: base + 3 * 3600, shot: 3 },
      { kind: "milestone", id: "dungeon_2", title: "Clear Tidewater Keep", description: "", at: base + 1.5 * 3600, shot: 5 },
      { kind: "milestone", id: "story_3", title: "Harbour of Echoes", description: "Chapter 3 of the main story.", at: base - 2 * 3600 },
    ].map((e) => ({
      at: e.at, kind: e.kind, id: e.id, title: e.title, description: e.description,
      ...(e.shot ? { shot: { id: `s${e.shot}`, url: `/api/v1/screenshots/s${e.shot}/raw`, width: 960, height: 540, variant: "full" } } : {}),
    }));
    const rows = [
      ["first/glass", 1200], ["first/harbour", 720], ["first/hearth", 360], ["first/moss", 360], ["first/tide", 300], ["first/clock", 240], ["first/ember", 120],
      ["replay/hearth", 600], ["replay/glass", 180],
    ].map(([k, d]) => {
      const [group, key] = String(k).split("/");
      return { key, group, label: AREAS[key] ?? key, delta: d as number, value: (d as number) * 6 };
    });
    return {
      ok: true, date, updated_at: base + 4 * 3600, events: ev,
      stats: [
        { id: "play_time", title: "Total play time", unit: "seconds", value: 148000, delta: 3900, tier: { prev: 144000, next: 154900, value: 148000 } },
        { id: "area_time", title: "Time in each area", unit: "seconds", value: 55000, delta: rows.reduce((a, r) => a + r.delta, 0), breakdown: rows },
        { id: "battles", title: "Battles won", unit: "count", value: 312, delta: 55, tier: { prev: 250, next: 500, value: 312 } },
        { id: "gold", title: "Gold", unit: "currency", value: 128450, delta: 4200 },
        { id: "steps", title: "Distance travelled", unit: "distance", value: 482130, delta: 5400 },
      ],
    };
  }

  function aggregate() {
    const milestones: Record<string, number> = {};
    catalogue.milestones.forEach((x, i) => { milestones[x.id] = Math.max(1, Math.round(95 - i * 3.1)); });
    const achievements: Record<string, number> = { "1": 88, "2": 61, "3": 37, "4": 22, "5": 9.4, "6": 3.2, "m1": 1.1 };
    return {
      ok: true, available: true, players: 128, computed_at: Math.floor(Date.now() / 1000), milestones, achievements,
      stats: {
        play_time: { p25: 28 * 3600, median: 40 * 3600, p75: 55 * 3600, mean: 43 * 3600, sum: 128 * 43 * 3600, n: 128 },
        gold: { p25: 40000, median: 90000, p75: 200000, mean: 130000, sum: 128 * 130000, n: 128 },
        steps: { p25: 200000, median: 380000, p75: 600000, mean: 420000, sum: 128 * 420000, n: 128 },
        battles: { p25: 150, median: 260, p75: 410, mean: 290, sum: 128 * 290, n: 128 },
        accuracy: { p25: 78, median: 84, p75: 90, mean: 83, sum: 128 * 83, n: 128 },
      },
    };
  }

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
