import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { mk } from "./helpers.js";

test("dev login sets a hardened session cookie; logout clears it", async () => {
  const t = mk();
  assert.equal((await t.call("GET", "/api/v1/me")).status, 401);
  const r = await t.call("GET", "/auth/dev/login?name=bob&next=/games");
  assert.equal(r.status, 302);
  assert.equal(r.res.headers.get("location"), "/games");
  const sc = r.res.headers.getSetCookie()[0];
  assert.match(sc, /^rcomp_sid=/);
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Lax/i);
  assert.doesNotMatch(sc, /Secure/);
  const cookie = sc.split(";")[0];
  const me = await t.call("GET", "/api/v1/me", { cookie });
  assert.equal(me.json.user.name, "bob");
  assert.match(me.json.user.avatar_url, /^https:\/\/cdn\.discordapp\.com\//);
  assert.equal((await t.call("GET", "/api/v1/me", { cookie: cookie.slice(0, -3) + "xxx" })).status, 401);
  // open redirect attempts fall back to /
  const evil = await t.call("GET", "/auth/dev/login?name=bob&next=//evil.example");
  assert.equal(evil.res.headers.get("location"), "/");
  await t.call("POST", "/auth/logout", { cookie });
  assert.equal((await t.call("GET", "/api/v1/me", { cookie })).status, 401);
  await t.close();
});

test("dev login is disabled by default; Secure cookie under https", async () => {
  const off = mk({ RCOMP_DEV_LOGIN: "0" });
  assert.equal((await off.call("GET", "/auth/dev/login")).status, 404);
  assert.equal((await off.call("GET", "/api/v1/config")).json.dev_login, false);
  await off.close();
  const https = mk({ RCOMP_PUBLIC_URL: "https://c.example.com" });
  const r = await https.call("GET", "/auth/dev/login");
  assert.match(r.res.headers.getSetCookie()[0], /Secure/);
  assert.ok(r.res.headers.get("strict-transport-security"));
  await https.close();
});

test("cross-origin form posts are rejected on cookie routes", async () => {
  const t = mk();
  const cookie = await t.login();
  const r = await t.app.request("/api/v1/pair/claim", {
    method: "POST",
    headers: { cookie, origin: "https://evil.example", "content-type": "text/plain" },
    body: "{}",
  });
  assert.equal(r.status, 403);
  await t.close();
});

test("discord oauth flow with state check and mocked Discord", async () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "tok" });
    return Response.json({ id: "123456789012345678", username: "kira", global_name: "Kira", avatar: "abc123" });
  }) as typeof fetch;
  const t = mk({ RCOMP_DISCORD_CLIENT_ID: "cid", RCOMP_DISCORD_CLIENT_SECRET: "sec" }, { fetch: fakeFetch });
  assert.equal((await t.call("GET", "/api/v1/config")).json.discord_enabled, true);
  const login = await t.call("GET", "/auth/discord/login?next=/pair%3Fcode%3DABCD");
  assert.equal(login.status, 302);
  const loc = new URL(login.res.headers.get("location")!);
  assert.equal(loc.origin + loc.pathname, "https://discord.com/oauth2/authorize");
  assert.equal(loc.searchParams.get("scope"), "identify");
  assert.equal(loc.searchParams.get("redirect_uri"), "http://localhost:8787/auth/discord/callback");
  const state = loc.searchParams.get("state")!;
  const cks = login.res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  assert.equal((await t.call("GET", `/auth/discord/callback?code=x&state=wrong`, { cookie: cks })).status, 400);
  assert.equal((await t.call("GET", `/auth/discord/callback?code=x&state=${state}`)).status, 400);
  const cb = await t.call("GET", `/auth/discord/callback?code=x&state=${state}`, { cookie: cks });
  assert.equal(cb.status, 302);
  assert.equal(cb.res.headers.get("location"), "/pair?code=ABCD");
  const sid = cb.res.headers.getSetCookie().find((c) => c.startsWith("rcomp_sid="))!.split(";")[0];
  const me = (await t.call("GET", "/api/v1/me", { cookie: sid })).json.user;
  assert.equal(me.name, "Kira");
  assert.equal(me.avatar_url, "https://cdn.discordapp.com/avatars/123456789012345678/abc123.png?size=128");
  await t.close();
});

test("discord login is 503 when not configured", async () => {
  const t = mk();
  assert.equal((await t.call("GET", "/auth/discord/login")).status, 503);
  await t.close();
});

test("security headers and healthz", async () => {
  const t = mk();
  const r = await t.call("GET", "/healthz");
  assert.equal(r.json.ok, true);
  const csp = r.res.headers.get("content-security-policy")!;
  assert.match(csp, /img-src [^;]*https:\/\/cdn\.discordapp\.com/);
  assert.equal(r.res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.res.headers.get("access-control-allow-origin"), null);
  const nf = await t.call("GET", "/api/v1/nope");
  assert.equal(nf.status, 404);
  assert.equal(nf.json.ok, false);
  await t.close();
});

test("S3 image origin is added to the CSP", async () => {
  const t = mk({ RCOMP_S3_PROXY: "0", RCOMP_S3_BUCKET: "b", RCOMP_S3_ENDPOINT: "https://s3.example.com", RCOMP_S3_REGION: "auto", RCOMP_S3_ACCESS_KEY: "k", RCOMP_S3_SECRET_KEY: "s" });
  const csp = (await t.call("GET", "/healthz")).res.headers.get("content-security-policy")!;
  assert.match(csp, /https:\/\/s3\.example\.com/);
  assert.match(csp, /https:\/\/b\.s3\.example\.com/);
  await t.close();
});

test("packs: pack.json served, traversal blocked, invalid packs rejected", async () => {
  const t = mk();
  const pj = await t.call("GET", "/packs/example/pack.json");
  assert.equal(pj.status, 200);
  assert.equal(pj.json.id, "example");
  assert.equal(pj.res.headers.get("cache-control"), "no-cache");
  const svg = await t.call("GET", "/packs/example/maps/world.svg");
  assert.equal(svg.status, 200);
  assert.match(svg.res.headers.get("content-security-policy")!, /sandbox/);
  assert.match((await t.call("GET", "/packs/example/icon-512.png")).res.headers.get("cache-control")!, /max-age/);
  for (const p of [
    "/packs/../package.json", "/packs/example/../../package.json", "/packs/%2e%2e/package.json", "/packs/example/%2e%2e/%2e%2e/package.json",
    "/packs/example/..%2f..%2fpackage.json", "/packs/example/..%5c..%5cpackage.json", "/packs/example%00/pack.json", "/packs//etc/passwd", "/packs/.git/config",
  ]) {
    const r = await t.call("GET", p);
    assert.notEqual(r.status, 200, p);
    assert.ok(!(await r.res.clone().text()).includes("recomp-companion-server"), p);
  }
  await t.close();

  const dir = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "rcomp-packs-"));
  fs.mkdirSync(path.join(dir, "bad"));
  fs.writeFileSync(path.join(dir, "bad", "pack.json"), JSON.stringify({ schema: 1, id: "other", title: "x" }));
  fs.mkdirSync(path.join(dir, "good"));
  fs.writeFileSync(path.join(dir, "good", "pack.json"), JSON.stringify({ schema: 1, id: "good", title: "Good" }));
  const t2 = mk({ RCOMP_PACKS_DIR: dir });
  assert.deepEqual(t2.ctx.packs.ids(), ["good"]);
  fs.writeFileSync(path.join(dir, "good", "pack.json"), JSON.stringify({ schema: 1, id: "good", title: "Renamed" }));
  t2.ctx.packs.load();
  assert.equal(t2.ctx.packs.get("good")?.title, "Renamed");
  await t2.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("PWA static files with SPA fallback", async () => {
  const pwa = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "rcomp-pwa-"));
  fs.mkdirSync(path.join(pwa, "assets"));
  fs.writeFileSync(path.join(pwa, "index.html"), "<!doctype html><title>PWA</title>");
  fs.writeFileSync(path.join(pwa, "assets", "app-abc.js"), "console.log(1)");
  const t = mk({ RCOMP_PWA_DIR: pwa });
  const root = await t.call("GET", "/");
  assert.match(await root.res.text(), /PWA/);
  assert.equal(root.res.headers.get("cache-control"), "no-cache");
  const spa = await t.call("GET", "/pair?code=ABCD1234");
  assert.match(await spa.res.text(), /PWA/);
  assert.match((await t.call("GET", "/game/example")).res.headers.get("content-type")!, /html/);
  const js = await t.call("GET", "/assets/app-abc.js");
  assert.match(js.res.headers.get("cache-control")!, /immutable/);
  assert.equal((await t.call("GET", "/assets/missing.js")).status, 404);
  const api = await t.call("GET", "/api/v1/unknown");
  assert.equal(api.json.ok, false);
  assert.equal((await t.call("GET", "/packs/example/nothing")).json?.ok, false);
  await t.close();
  fs.rmSync(pwa, { recursive: true, force: true });
});

test("browse: guests read a pack with no account and no progress", async () => {
  const t = mk();
  const list = await t.call("GET", "/api/v1/browse");
  assert.equal(list.status, 200);
  assert.ok(list.json.games.some((g: { game_id: string }) => g.game_id === "example"));
  const g = await t.call("GET", "/api/v1/browse/example");
  assert.equal(g.status, 200);
  assert.equal(g.json.guest, true);
  assert.equal(g.json.presence, null);
  assert.deepEqual(g.json.state.milestones, {});
  assert.ok(g.json.pack.title);
  const secret = (c: { milestones: { secret?: boolean; title: string }[] }) => c.milestones.filter((m) => m.secret);
  if (secret(g.json.catalogue).length) {
    assert.ok(secret(g.json.catalogue).every((m) => m.title === "Secret"));
    const s = await t.call("GET", "/api/v1/browse/example?spoilers=1");
    assert.ok(secret(s.json.catalogue).some((m) => m.title !== "Secret"));
  }
  assert.equal((await t.call("GET", "/api/v1/browse/nope")).status, 404);
  assert.equal((await t.call("GET", "/api/v1/browse/Bad!")).status, 400);
  await t.close();
});

test("signed in with no game paired: the pack, the sandbox pool and the Showcase work", async () => {
  const t = mk();
  const alice = await t.login("alice");
  const g = await t.call("GET", "/api/v1/games/example", { cookie: alice });
  assert.equal(g.status, 200);
  assert.equal(g.json.guest, true);
  assert.equal(g.json.presence, null);
  assert.deepEqual(g.json.state.milestones, {});
  assert.ok(g.json.pack.title);
  const secret = (c: { milestones: { secret?: boolean; title: string }[] }) => c.milestones.filter((m) => m.secret);
  assert.ok(secret(g.json.catalogue).every((m) => m.title === "Secret"));
  // Their own spoiler setting applies.
  await t.call("PATCH", "/api/v1/me", { cookie: alice, body: { settings: { spoilers: true } } });
  const spoil = await t.call("GET", "/api/v1/games/example", { cookie: alice });
  assert.ok(secret(spoil.json.catalogue).some((m) => m.title !== "Secret"));
  // No pack: 404; no session: 401.
  assert.equal((await t.call("GET", "/api/v1/games/nope", { cookie: alice })).status, 404);
  assert.equal((await t.call("GET", "/api/v1/games/example")).status, 401);
  // A look made in the Sandbox is saved and published without ever pairing a game.
  const c = await t.call("POST", "/api/v1/games/example/creations", { cookie: alice, body: { kind: "look", data: { v: 1, look: {} } } });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const p = await t.call("POST", `/api/v1/games/example/creations/${c.json.item.id}/publish`, { cookie: alice, body: { tags: ["a"] } });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  const bob = await t.login("bob");
  const list = await t.call("GET", "/api/v1/games/example/showcase", { cookie: bob });
  assert.ok(list.json.items.some((x: { id: string }) => x.id === c.json.item.id));
  assert.equal((await t.call("POST", `/api/v1/games/example/showcase/${c.json.item.id}/vote`, { cookie: bob, body: { value: 1 } })).status, 200);
  await t.close();
});
