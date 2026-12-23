import type { Context, Hono } from "hono";
import { tx } from "./db.js";
import {
  type Ctx, type DeviceRow, SESSION_COOKIE, authFailure, clearCookie, clientIp, heavy, defsFor, endSession, mergedState, nowS,
  publicUser, readJson, readTempCookie, removeDevice, requireUser, setTempCookie, startSession, userByDiscord,
} from "./ctx.js";
import { GAME_RE, HttpError, normalizePairCode, randomB64u, randomHex, sha256Hex } from "./util.js";
import { dropRelay, publicRelay, relayDoc } from "./relay.js";
import { effectiveVariant, emptyDefs, emptyState, forVariant, mapsForVariant, matchesVariant, mergeCatalogue, overviewForVariant, publicState, redact, summarize, usedLabels, withNow } from "./state.js";
import { deleteShotRows } from "./shots.js";
import { presence } from "./live.js";
import { aggregateFor, parseSettings } from "./aggregate.js";
import { type Pack, packVariants, projectHome } from "./packs.js";
import { pagesForVariant } from "./pages.js";
import { collected } from "./collected.js";
import { albumBlobKeys, withAlbumImages } from "./album.js";
import { isLang } from "./strings.js";
import { patchSeen, readSeen } from "./seen.js";

/** The home tiles meant for the effective variant only; a tile may open one of the variant's pages. */
function projectHomeFor(raw: unknown, gid: string, variant: string | undefined, pages: string[]) {
  const h = projectHome(gid, raw, pages);
  if (h?.tiles) h.tiles = h.tiles.filter((t) => matchesVariant(t.variants, variant));
  return h;
}

const safeNext = (n: unknown, home: string): string => (typeof n === "string" && /^\/(?![/\\])/.test(n) && n.length < 512 ? n : home);

function discordAvatar(id: string, hash: string | null | undefined): string {
  if (hash) return `https://cdn.discordapp.com/avatars/${id}/${hash}.${hash.startsWith("a_") ? "gif" : "png"}?size=128`;
  return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;
}

export function registerWeb(app: Hono, c: Ctx): void {
  const redirectUri = `${c.cfg.publicUrl}${c.cfg.discordCallback}`;
  const discordOn = !!(c.cfg.discordClientId && c.cfg.discordClientSecret);
  const user = (h: Context) => requireUser(c, h);
  const home = c.cfg.basePath || "/";

  app.get("/api/v1/config", (h) =>
    h.json({ ok: true, discord_enabled: discordOn, dev_login: c.cfg.devLogin, public_url: c.cfg.publicUrl }),
  );

  app.get("/auth/discord/login", async (h) => {
    if (!discordOn) throw new HttpError(503, "discord_disabled");
    const state = randomB64u(24);
    const u = new URL("https://discord.com/oauth2/authorize");
    u.search = new URLSearchParams({
      client_id: c.cfg.discordClientId,
      response_type: "code",
      scope: "identify",
      redirect_uri: redirectUri,
      state,
      prompt: "none",
    }).toString();
    await setTempCookie(c, h, "rcomp_state", state);
    await setTempCookie(c, h, "rcomp_next", safeNext(h.req.query("next"), home));
    return h.redirect(u.toString(), 302);
  });

  app.get(c.cfg.discordCallback, async (h) => {
    if (!discordOn) throw new HttpError(503, "discord_disabled");
    const state = await readTempCookie(c, h, "rcomp_state");
    const next = safeNext(await readTempCookie(c, h, "rcomp_next"), home);
    const qs = h.req.query("state");
    if (!qs || !state || qs !== state) throw new HttpError(400, "bad_state");
    clearCookie(c, h, "rcomp_state");
    clearCookie(c, h, "rcomp_next");
    const code = h.req.query("code");
    if (h.req.query("error") || !code) return h.redirect(`${next}${next.includes("?") ? "&" : "?"}login=denied`, 302);
    let me: { id: string; username: string; global_name?: string | null; avatar?: string | null };
    try {
      const tok = await c.fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: c.cfg.discordClientId,
          client_secret: c.cfg.discordClientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
        }),
      });
      if (!tok.ok) throw new Error(`token ${tok.status}`);
      const { access_token } = (await tok.json()) as { access_token: string };
      const r = await c.fetch("https://discord.com/api/users/@me", { headers: { authorization: `Bearer ${access_token}` } });
      if (!r.ok) throw new Error(`users/@me ${r.status}`);
      me = (await r.json()) as typeof me;
      if (!me?.id || !/^\d+$/.test(me.id)) throw new Error("bad profile");
    } catch (e) {
      c.log("warn", `discord login failed: ${(e as Error).message}`);
      throw new HttpError(502, "discord_failed");
    }
    const u = await userByDiscord(c, me.id, (me.global_name || me.username || "player").slice(0, 64), discordAvatar(me.id, me.avatar));
    await startSession(c, h, u.id);
    return h.redirect(next, 302);
  });

  app.get("/auth/dev/login", async (h) => {
    if (!c.cfg.devLogin) throw new HttpError(404, "not_found");
    const name = (h.req.query("name")?.trim() || "dev").slice(0, 32);
    const u = await userByDiscord(c, `dev:${name}`, name, discordAvatar("0", null));
    await startSession(c, h, u.id);
    return h.redirect(safeNext(h.req.query("next"), home), 302);
  });

  app.post("/auth/logout", async (h) => {
    await endSession(c, h);
    return h.json({ ok: true });
  });

  const settingsOf = async (userId: string): Promise<{ spoilers: boolean; share_stats: boolean }> => {
    const r = await c.db.prepare("SELECT settings FROM users WHERE id = ?").get(userId) as { settings: string } | undefined;
    return parseSettings(c, r?.settings);
  };

  app.get("/api/v1/me", async (h) => {
    const u = await user(h);
    return h.json({ ok: true, user: publicUser(u), settings: await settingsOf(u.id) });
  });

  app.patch("/api/v1/me", async (h) => {
    const u = await user(h);
    const b = await readJson(h);
    const s = b.settings;
    if (typeof s !== "object" || s === null || Array.isArray(s)) throw new HttpError(400, "bad_request");
    const next = { ...(await settingsOf(u.id)) };
    for (const k of ["spoilers", "share_stats"] as const) {
      if (!(k in s)) continue;
      const v = (s as Record<string, unknown>)[k];
      if (typeof v !== "boolean") throw new HttpError(400, "bad_request");
      next[k] = v;
    }
    await c.db.prepare("UPDATE users SET settings = ? WHERE id = ?").run(JSON.stringify(next), u.id);
    return h.json({ ok: true, user: publicUser(u), settings: next });
  });

  app.delete("/api/v1/me", async (h) => {
    const u = await user(h);
    const keys = new Set<string>(
      (await c.db.prepare("SELECT blob_key, ui_key FROM screenshots WHERE user_id = ?").all(u.id) as { blob_key: string; ui_key: string }[]).flatMap((r) =>
        r.ui_key ? [r.blob_key, r.ui_key] : [r.blob_key],
      ),
    );
    try {
      for (const k of await c.blobs.list(`shots/${u.id}/`)) keys.add(k);
      for (const k of await c.blobs.list(`album/${u.id}/`)) keys.add(k);
      for (const k of await c.blobs.list(`showcase/${u.id}/`)) keys.add(k);
    } catch (e) {
      c.log("warn", `blob list failed during account delete: ${(e as Error).message}`);
    }
    for (const k of await albumBlobKeys(c, u.id)) keys.add(k);
    for (const k of keys) {
      try {
        await c.blobs.delete(k);
      } catch (e) {
        c.log("warn", `blob delete failed: ${(e as Error).message}`);
      }
    }
    await tx(c.db, async () => {
      await c.db.prepare("DELETE FROM pairs WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)").run(u.id);
      await c.db.prepare("DELETE FROM users WHERE id = ?").run(u.id);
    });
    dropRelay(c, u.id);
    clearCookie(c, h, SESSION_COOKIE);
    return h.json({ ok: true });
  });

  // Erases the account's stored progress across its games (spec 3.6): the merged base states
  // (keeping runtime definitions), device copies, history, seen markers and aggregate caches.
  // Pairing, cloud saves, screenshots, album pictures, creations and votes stay; the next time
  // a game opens it sends a full sync that rebuilds the progress from the save.
  app.delete("/api/v1/me/progress", async (h) => {
    const u = await user(h);
    heavy(c, u);
    await tx(c.db, async () => {
      const games = await c.db
        .prepare("SELECT game_id FROM devices WHERE user_id = ? UNION SELECT game_id FROM game_state WHERE user_id = ?")
        .all(u.id, u.id) as { game_id: string }[];
      await c.db.prepare("UPDATE game_state SET state = ? WHERE user_id = ?").run(JSON.stringify(emptyState()), u.id);
      await c.db.prepare("UPDATE devices SET state = '{}' WHERE user_id = ?").run(u.id);
      await c.db.prepare("DELETE FROM events WHERE user_id = ?").run(u.id);
      await c.db.prepare("DELETE FROM days WHERE user_id = ?").run(u.id);
      await c.db.prepare("DELETE FROM seen WHERE user_id = ?").run(u.id);
      for (const g of games) await c.db.prepare("DELETE FROM aggregates WHERE game_id = ?").run(g.game_id);
    });
    return h.json({ ok: true });
  });

  const pairRow = async (h: Context, raw: unknown) => {
    const ip = clientIp(c, h);
    c.limiter.check(`pairlookup:${ip}`, 30);
    const code = normalizePairCode(raw);
    if (!code) throw new HttpError(400, "bad_code");
    const p = await c.db.prepare("SELECT * FROM pairs WHERE code = ?").get(code) as
      | { code: string; game_id: string; game_version: string; platform: string; device_name: string; expires_at: number; device_id: string | null }
      | undefined;
    if (!p) throw authFailure(c, ip, new HttpError(404, "expired"));
    if (p.expires_at < nowS(c)) throw new HttpError(404, "expired");
    return p;
  };

  app.get("/api/v1/pair/:code", async (h) => {
    await user(h);
    const p = await pairRow(h, h.req.param("code"));
    return h.json({
      ok: true,
      device_name: p.device_name,
      platform: p.platform,
      game_id: p.game_id,
      game_title: c.packs.get(p.game_id)?.title ?? p.game_id,
      game_version: p.game_version,
      expires_in: Math.max(0, p.expires_at - nowS(c)),
      claimed: !!p.device_id,
    });
  });

  app.post("/api/v1/pair/claim", async (h) => {
    const u = await user(h);
    const p = await pairRow(h, (await readJson(h)).pair_code);
    const id = `d_${randomHex(8)}`;
    await tx(c.db, async () => {
      const r = await c.db.prepare("UPDATE pairs SET device_id = ? WHERE code = ? AND device_id IS NULL").run(id, p.code);
      if (r.changes !== 1) throw new HttpError(409, "already_claimed");
      await c.db
        .prepare("INSERT INTO devices (id, user_id, game_id, game_version, platform, name, pair_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, u.id, p.game_id, p.game_version, p.platform, p.device_name, p.code, nowS(c));
    });
    return h.json({ ok: true, device: { id, name: p.device_name, game_id: p.game_id, platform: p.platform } });
  });

  const gameTitle = (id: string): string => c.packs.get(id)?.title ?? id;
  const packIcon = (id: string): string | null => {
    const i = c.packs.get(id)?.icon;
    return i ? `/packs/${id}/${i}` : null;
  };
  const gameView = async (userId: string, gameId: string) => {
    const pack = c.packs.get(gameId);
    const state = await mergedState(c, userId, gameId);
    const variant = effectiveVariant(pack, state.session?.variant);
    const cat = forVariant(mergeCatalogue(pack, await defsFor(c, userId, gameId)), variant);
    return { pack, state, cat, summary: summarize(cat, state, collected(pagesForVariant(pack?.pages, variant), state)) };
  };

  app.get("/api/v1/games", async (h) => {
    const u = await user(h);
    heavy(c, u);
    const rows = await c.db
      .prepare(
        `SELECT game_id, MAX(last_seen) AS last_seen FROM devices WHERE user_id = ? AND token_hash IS NOT NULL GROUP BY game_id
         UNION SELECT game_id, 0 FROM game_state WHERE user_id = ? AND game_id NOT IN (SELECT game_id FROM devices WHERE user_id = ? AND token_hash IS NOT NULL)`,
      )
      .all(u.id, u.id, u.id) as { game_id: string; last_seen: number }[];
    const games = [];
    for (const r of rows) {
      const p = await presence(c, u.id, r.game_id);
      games.push({
        game_id: r.game_id, title: gameTitle(r.game_id), icon: packIcon(r.game_id), last_seen: r.last_seen, ...(await gameView(u.id, r.game_id)).summary,
        online: p.online, playing: p.playing,
      });
    }
    games.sort((a, b) => b.last_seen - a.last_seen);
    return h.json({ ok: true, games });
  });

  /** Language to versioned URL of the pack's string files (spec 4.2). */
  const stringsInfo = (gid: string): Record<string, string> =>
    Object.fromEntries([...(c.packs.stringsFor(gid) ?? [])].map(([lang, s]) => [lang, `/api/v1/packs/${gid}/strings/${lang}?v=${s.hash}`]));

  // Public like the pack files. The hash in the listed URL makes a response immutable; any other
  // request revalidates through the ETag, so edits show up despite the one hour cache of pack files.
  app.get("/api/v1/packs/:game_id/strings/:lang", (h) => {
    const lang = h.req.param("lang");
    const s = isLang(lang) ? c.packs.stringsFor(h.req.param("game_id"))?.get(lang) : undefined;
    if (!s) throw new HttpError(404, "not_found");
    const tag = `"${s.hash}"`;
    const headers = {
      etag: tag,
      "content-type": "application/json; charset=utf-8",
      "cache-control": h.req.query("v") === s.hash ? "public, max-age=31536000, immutable" : "no-cache",
    };
    if (h.req.header("if-none-match") === tag) return new Response(null, { status: 304, headers });
    return new Response(s.body, { headers });
  });

  /** What the PWA gets of a pack: display fields, and maps, overview, home and pages for one variant. */
  const packOut = (gid: string, pack: Pack, variant: string | undefined) => {
    const pages = pagesForVariant(pack.pages, variant);
    return {
      id: pack.id, title: pack.title, short_title: pack.short_title ?? pack.title, icon: pack.icon ? `/packs/${gid}/${pack.icon}` : null, base_url: `/packs/${gid}/`,
      theme: pack.theme ?? {}, default_variant: pack.default_variant ?? null, ...(pack.community === false ? { community: false } : {}),
      ...(pack.goals_recent ? { goals_recent: true } : {}),
      ...(pack.play_time_stat ? { play_time_stat: pack.play_time_stat } : {}), ...(pack.marker_kinds ? { marker_kinds: pack.marker_kinds } : {}), ...(pack.flags_read ? { flags_read: pack.flags_read } : {}),
      ...(pack.timeline ? { timeline: pack.timeline } : {}),
      ...(pack.showcase ? { showcase: pack.showcase } : {}),
      maps: mapsForVariant(pack.maps, variant), overview: overviewForVariant(pack.overview, variant),
      home: projectHomeFor(pack.home, gid, variant, pages.map((p) => p.id)), pages,
      screenshot_variants: (pack.screenshot_variants ?? []).filter((v) => /^[a-z0-9_-]{1,16}$/.test(typeof v === "string" ? v : String(v?.id))), strings: stringsInfo(gid),
    };
  };

  // Guest browsing, and a signed-in player with no device and no stored state for the game:
  // the pack as a wiki, no progress. One reply per pack, variant and spoiler setting, so it is
  // built once and kept until the registry reloads the pack.
  const browseCache = new WeakMap<Pack, Map<string, string>>();
  const browseBudget = (h: Context) => c.limiter.budget(`browse:${clientIp(c, h)}`, c.cfg.rateUserHeavyPerMin);
  const browseJson = (gid: string, pack: Pack, variant: string | undefined, spoilers: boolean): string => {
    const key = `${variant ?? ""}:${spoilers ? 1 : 0}`;
    let per = browseCache.get(pack);
    if (!per) browseCache.set(pack, (per = new Map()));
    let body = per.get(key);
    if (!body) {
      const state = emptyState();
      const cat = forVariant(mergeCatalogue(pack, emptyDefs()), variant);
      body = JSON.stringify({
        ok: true,
        guest: true,
        pack: { ...packOut(gid, pack, variant), variants: packVariants(pack) },
        catalogue: { ...(spoilers ? cat : redact(cat, state)), labels: usedLabels(pack, state) },
        state: publicState(state),
        summary: summarize(cat, state),
        variant: variant ?? null,
        presence: null,
      });
      per.set(key, body);
    }
    return body;
  };

  app.get("/api/v1/browse", (h) => {
    browseBudget(h);
    const games = c.packs.ids().map((gid) => {
      const pack = c.packs.get(gid)!;
      return { game_id: gid, title: pack.title, icon: packIcon(gid), default_variant: pack.default_variant ?? null, variants: packVariants(pack) };
    });
    return h.json({ ok: true, games });
  });

  app.get("/api/v1/browse/:game_id", (h) => {
    browseBudget(h);
    const gid = h.req.param("game_id");
    if (!GAME_RE.test(gid)) throw new HttpError(400, "bad_game_id");
    const pack = c.packs.get(gid);
    if (!pack) throw new HttpError(404, "not_found");
    const q = h.req.query("variant");
    const variant = q && packVariants(pack).some((v) => v.id === q) ? q : pack.default_variant;
    const body = browseJson(gid, pack, variant, h.req.query("spoilers") === "1");
    return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
  });

  app.get("/api/v1/games/:game_id", async (h) => {
    const u = await user(h);
    heavy(c, u);
    const gid = h.req.param("game_id");
    if (!GAME_RE.test(gid)) throw new HttpError(400, "bad_game_id");
    const q = h.req.query("spoilers");
    const spoilers = q === undefined ? (await settingsOf(u.id)).spoilers : q === "1" || q === "true";
    const known = await c.db
      .prepare("SELECT 1 FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL UNION SELECT 1 FROM game_state WHERE user_id = ? AND game_id = ?")
      .get(u.id, gid, u.id, gid);
    if (!known) {
      // No device and no progress yet: the player still reads the pack (creations, votes and a
      // sandbox pool need only a session). Same reply as a guest's, with their spoiler setting.
      const pack = c.packs.get(gid);
      if (!pack) throw new HttpError(404, "not_found");
      const body = browseJson(gid, pack, pack.default_variant, spoilers);
      return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, max-age=30" } });
    }
    c.watch.set(`${u.id}:${gid}`, c.now());
    const { pack, state, cat, summary } = await gameView(u.id, gid);
    return h.json({
      ok: true,
      pack: pack ? packOut(gid, pack, effectiveVariant(pack, state.session?.variant)) : null,
      catalogue: { ...(spoilers ? cat : redact(cat, state)), labels: usedLabels(pack, state) },
      state: { ...(await withAlbumImages(c, u.id, gid, publicState(state))), milestones: withNow(state.milestones, state.blobs, pack), ...publicRelay(c, u.id, gid) },
      summary,
      variant: state.session?.variant ?? null,
      presence: await presence(c, u.id, gid),
    });
  });

  // The progress the player has seen, shared by all their browsers (spec 4, milestone `pages`).
  app.get("/api/v1/games/:game_id/seen", async (h) => {
    const u = await user(h);
    const gid = h.req.param("game_id");
    if (!GAME_RE.test(gid)) throw new HttpError(400, "bad_game_id");
    return h.json({ ok: true, seen: await readSeen(c.db, u.id, gid) });
  });

  app.patch("/api/v1/games/:game_id/seen", async (h) => {
    const u = await user(h);
    const gid = h.req.param("game_id");
    if (!GAME_RE.test(gid) || !c.packs.get(gid)) throw new HttpError(400, "bad_game_id");
    return h.json({ ok: true, seen: await patchSeen(c.db, u.id, gid, await readJson(h), c.now()) });
  });

  app.get("/api/v1/games/:game_id/aggregate", async (h) => {
    const u = await user(h);
    heavy(c, u);
    const gid = h.req.param("game_id");
    if (!GAME_RE.test(gid)) throw new HttpError(400, "bad_game_id");
    const known = await c.db.prepare("SELECT 1 FROM devices WHERE user_id = ? AND game_id = ? AND token_hash IS NOT NULL").get(u.id, gid);
    if (!known) throw new HttpError(404, "not_found");
    const q = h.req.query("spoilers");
    const spoilers = q === undefined ? (await settingsOf(u.id)).spoilers : q === "1" || q === "true";
    if (c.packs.get(gid)?.community === false) return h.json({ ok: true, available: false, disabled: true });
    const agg = await aggregateFor(c, gid);
    const mine = await mergedState(c, u.id, gid);
    const cat = mergeCatalogue(c.packs.get(gid), await defsFor(c, u.id, gid));
    // Never leak the existence of a secret the viewer has not found.
    const hidden = new Set<string>();
    if (!spoilers) {
      for (const m of cat.milestones) if (m.secret && !mine.milestones[m.id]?.done) hidden.add(`m:${m.id}`);
      for (const a of cat.achievements) if (a.secret && !mine.achievements[a.id]?.unlocked) hidden.add(`a:${a.id}`);
    }
    const pick = (o: Record<string, unknown>, p: string) => Object.fromEntries(Object.entries(o).filter(([k]) => !hidden.has(`${p}:${k}`)));
    h.header("cache-control", "private, max-age=300");
    if (!agg.available) return h.json({ ok: true, available: false, min_players: c.cfg.aggMinPlayers });
    return h.json({
      ok: true, available: true, players: agg.players, computed_at: agg.computed_at,
      milestones: pick(agg.milestones, "m"), achievements: pick(agg.achievements, "a"), stats: agg.stats,
    });
  });

  app.get("/api/v1/games/:game_id/screenshots", async (h) => {
    const u = await user(h);
    heavy(c, u);
    const rows = await c.db
      .prepare("SELECT * FROM screenshots WHERE user_id = ? AND game_id = ? ORDER BY taken_at DESC, seq DESC")
      .all(u.id, h.req.param("game_id")) as unknown as {
      id: string; kind: string; caption: string; trig: string; variant: string; taken_at: number; width: number; height: number; bytes: number; blob_key: string;
      ui_key: string; ui_bytes: number;
    }[];
    const screenshots: {
      id: string; kind: string; caption: string; trigger: string; variant: string; taken_at: number; width: number; height: number; bytes: number; url: string;
      has_ui: boolean; ui_url?: string;
    }[] = [];
    for (const r of rows) {
      const url = (await c.blobs.signedGetUrl(r.blob_key)) ?? `/api/v1/screenshots/${r.id}/raw`;
      const uiUrl = r.ui_key ? ((await c.blobs.signedGetUrl(r.ui_key)) ?? `/api/v1/screenshots/${r.id}/raw?layer=ui`) : undefined;
      screenshots.push({
        id: r.id, kind: r.kind, caption: r.caption, trigger: r.trig, variant: r.variant, taken_at: r.taken_at, width: r.width, height: r.height,
        bytes: r.bytes + r.ui_bytes, url, has_ui: !!r.ui_key, ...(uiUrl && { ui_url: uiUrl }),
      });
    }
    const n = (kind: string): number => screenshots.filter((s) => s.kind === kind).length;
    const bytes = (await c.db.prepare("SELECT COALESCE(SUM(bytes + ui_bytes), 0) AS n FROM screenshots WHERE user_id = ?").get(u.id) as { n: number }).n;
    return h.json({
      ok: true,
      screenshots,
      quota: {
        max_auto: c.cfg.shotMaxAuto, max_manual: c.cfg.shotMaxManual, auto_used: n("auto"), manual_used: n("manual"),
        user_bytes: bytes, user_bytes_max: c.cfg.shotUserBytes,
      },
    });
  });

  app.get("/api/v1/screenshots/:id/raw", async (h) => {
    const u = await user(h);
    const r = await c.db.prepare("SELECT blob_key, ui_key, mime, game_id, kind, taken_at FROM screenshots WHERE id = ? AND user_id = ?").get(h.req.param("id"), u.id) as
      | { blob_key: string; ui_key: string; mime: string; game_id: string; kind: string; taken_at: number }
      | undefined;
    const layer = h.req.query("layer");
    if (layer !== undefined && layer !== "ui" && layer !== "base") throw new HttpError(400, "bad_request");
    const ui = layer === "ui";
    const key = r ? (ui ? r.ui_key : r.blob_key) : "";
    const buf = key ? await c.blobs.get(key) : null;
    if (!r || !buf) throw new HttpError(404, "not_found");
    // Keys are random and immutable, so the key doubles as a stable validator.
    const tag = `"${sha256Hex(key).slice(0, 32)}"`;
    const headers = { etag: tag, "cache-control": "private, max-age=86400" };
    if (h.req.header("if-none-match") === tag) return h.body(null, 304, headers);
    const mime = ui ? "image/png" : r.mime;
    const out: Record<string, string> = { ...headers, "content-type": mime };
    if (h.req.query("download") === "1") {
      const stamp = new Date(r.taken_at * 1000).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
      const ext = ui ? "ui.png" : r.mime === "image/webp" ? "webp" : "jpg";
      out["content-disposition"] = `attachment; filename="${r.game_id}-${stamp}-${r.kind}.${ext}"`;
    }
    return h.body(new Uint8Array(buf), 200, out);
  });

  // The version in ?v= is the stored picture's id, so a re-uploaded key gets a new URL and the old one stays immutable.
  app.get("/api/v1/games/:game_id/album/:key/raw", async (h) => {
    const u = await user(h);
    const gid = h.req.param("game_id");
    const r = await c.db.prepare("SELECT id, mime, blob_key, created_at FROM album_images WHERE user_id = ? AND game_id = ? AND key = ?").get(u.id, gid, h.req.param("key")) as
      | { id: string; mime: string; blob_key: string; created_at: number }
      | undefined;
    const buf = r ? await c.blobs.get(r.blob_key) : null;
    if (!r || !buf) throw new HttpError(404, "not_found");
    const tag = `"${r.id}"`;
    const headers = { etag: tag, "cache-control": h.req.query("v") === r.id ? "private, max-age=31536000, immutable" : "private, no-cache" };
    if (h.req.header("if-none-match") === tag) return h.body(null, 304, headers);
    const out: Record<string, string> = { ...headers, "content-type": r.mime };
    if (h.req.query("download") === "1") out["content-disposition"] = `attachment; filename="${gid}-album-${h.req.param("key").replace(/[^a-z0-9_.-]/g, "_")}.${r.mime === "image/webp" ? "webp" : "jpg"}"`;
    return h.body(new Uint8Array(buf), 200, out);
  });

  app.get("/api/v1/games/:game_id/blobs/:name", async (h) => {
    const u = await user(h);
    const b = (await mergedState(c, u.id, h.req.param("game_id"))).blobs;
    const name = h.req.param("name");
    const hit = b && Object.prototype.hasOwnProperty.call(b, name) ? b[name] : undefined;
    if (!hit) throw new HttpError(404, "not_found");
    const tag = `"${hit.h}"`;
    const headers = { etag: tag, "cache-control": h.req.query("v") === hit.h ? "private, max-age=86400, immutable" : "private, no-cache" };
    if (h.req.header("if-none-match") === tag) return h.body(null, 304, headers);
    return h.body(new Uint8Array(Buffer.from(hit.data, "base64")), 200, { ...headers, "content-type": "application/octet-stream" });
  });

  // What the player's running game passes on (relay.ts); the app keeps its own copy.
  app.get("/api/v1/games/:game_id/relay/:name", async (h) => {
    const u = await user(h);
    const data = relayDoc(c, u.id, h.req.param("game_id"), h.req.param("name"));
    if (!data) throw new HttpError(404, "not_found");
    return h.body(new Uint8Array(data), 200, { "content-type": "application/octet-stream", "cache-control": "private, no-store" });
  });

  app.delete("/api/v1/screenshots/:id", async (h) => {
    const u = await user(h);
    const r = await c.db.prepare("SELECT id, blob_key, ui_key FROM screenshots WHERE id = ? AND user_id = ?").get(h.req.param("id"), u.id) as
      | { id: string; blob_key: string; ui_key: string }
      | undefined;
    if (!r) throw new HttpError(404, "not_found");
    await deleteShotRows(c, [r]);
    return h.json({ ok: true });
  });

  app.get("/api/v1/devices", async (h) => {
    const u = await user(h);
    const rows = await c.db
      .prepare("SELECT id, name, game_id, platform, game_version, created_at, last_seen FROM devices WHERE user_id = ? AND token_hash IS NOT NULL ORDER BY last_seen DESC")
      .all(u.id) as { game_id: string }[];
    return h.json({ ok: true, devices: rows.map((d) => ({ ...d, game_title: gameTitle(d.game_id) })) });
  });

  // The player's own name for a device; cloud saves show it too.
  app.patch("/api/v1/devices/:id", async (h) => {
    const u = await user(h);
    const b = await readJson(h);
    const name = typeof b.name === "string" ? b.name.trim().slice(0, 64) : "";
    if (!name) throw new HttpError(400, "bad_name");
    const id = h.req.param("id");
    const r = await c.db.prepare("UPDATE devices SET name = ? WHERE id = ? AND user_id = ? AND token_hash IS NOT NULL").run(name, id, u.id);
    if (!r.changes) throw new HttpError(404, "not_found");
    await c.db.prepare("UPDATE saves SET device_name = ? WHERE device_id = ? AND user_id = ?").run(name, id, u.id);
    await c.db.prepare("UPDATE save_heads SET holder_name = ? WHERE holder = ? AND user_id = ?").run(name, id, u.id);
    return h.json({ ok: true, name });
  });

  app.delete("/api/v1/devices/:id", async (h) => {
    const u = await user(h);
    const d = await c.db.prepare("SELECT * FROM devices WHERE id = ? AND user_id = ?").get(h.req.param("id"), u.id) as DeviceRow | undefined;
    if (!d) throw new HttpError(404, "not_found");
    await removeDevice(c, d);
    return h.json({ ok: true });
  });
}
