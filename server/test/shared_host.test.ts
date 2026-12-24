import { test } from "node:test";
import assert from "node:assert/strict";
import { mk, type T } from "./helpers.js";

const HOST = "https://c.example.com";

/** A browser's cookie jar, as far as names and paths go. */
class Jar {
  cookies: { name: string; value: string; path: string }[] = [];
  take(res: Response) {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      const path = attrs.map((a) => a.trim()).find((a) => a.startsWith("Path="))!.slice(5);
      this.cookies = this.cookies.filter((c) => c.name !== name || c.path !== path);
      if (value) this.cookies.push({ name, value, path });
    }
  }
  header(url: string) {
    return this.cookies
      .filter((c) => c.path === "/" || url === c.path || url.startsWith(`${c.path}/`) || url.startsWith(`${c.path}?`))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }
}

function app(game: string, client: string) {
  const redirects: string[] = [];
  const discord = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/oauth2/token")) {
      const body = init!.body as URLSearchParams;
      assert.equal(body.get("client_id"), client);
      redirects.push(body.get("redirect_uri")!);
      return Response.json({ access_token: "tok" });
    }
    return Response.json({ id: "123456789012345678", username: "kira" });
  }) as typeof fetch;
  const base = `/games/${game}`;
  const t = mk({ RCOMP_PUBLIC_URL: HOST + base, RCOMP_DISCORD_CLIENT_ID: client, RCOMP_DISCORD_CLIENT_SECRET: "sec" }, { fetch: discord });
  return { t, base, redirects };
}

async function go(t: T, jar: Jar, url: string, method = "GET") {
  const r = await t.call(method, url, { cookie: jar.header(url), headers: { origin: HOST } });
  jar.take(r.res);
  return r;
}

test("two apps on one host log in and out each on its own", async () => {
  const apps = [app("one", "client-one"), app("two", "client-two")];
  const jar = new Jar();
  // Left by an app that lived at the root of the host.
  jar.cookies.push({ name: "rcomp_sid", value: "stale.signature", path: "/" });

  // Both logins started before either comes back, so their states must not meet.
  const states: string[] = [];
  for (const { t, base } of apps) {
    const r = await go(t, jar, `${base}/auth/discord/login?next=${encodeURIComponent(`${base}/map`)}`);
    const to = new URL(r.res.headers.get("location")!);
    assert.equal(to.searchParams.get("redirect_uri"), `${HOST}${base}/auth/discord/callback`);
    states.push(to.searchParams.get("state")!);
  }
  for (const [i, { t, base, redirects }] of apps.entries()) {
    const r = await go(t, jar, `${base}/auth/discord/callback?code=x&state=${states[i]}`);
    assert.equal(r.status, 302);
    assert.equal(r.res.headers.get("location"), `${base}/map`);
    assert.deepEqual(redirects, [`${HOST}${base}/auth/discord/callback`]);
  }

  const [a, b] = apps;
  for (const { t, base } of apps) assert.equal((await go(t, jar, `${base}/api/v1/me`)).status, 200);
  await go(a.t, jar, `${a.base}/auth/logout`, "POST");
  assert.equal((await go(a.t, jar, `${a.base}/api/v1/me`)).status, 401);
  assert.equal((await go(b.t, jar, `${b.base}/api/v1/me`)).status, 200);
  await a.t.close();
  await b.t.close();
});

test("a login comes back to the app it started from, whichever way the page is named", async () => {
  const { t, base } = app("two", "client-two");
  const cases = [
    ["/", base], ["/?a=1", `${base}?a=1`], ["/pair?code=ABCD2345", `${base}/pair?code=ABCD2345`], ["/settings", `${base}/settings`],
    [base, base], [`${base}/pair?code=X`, `${base}/pair?code=X`], ["//evil.example", base], ["https://evil.example", base], ["/games/twofold", `${base}/games/twofold`],
  ];
  for (const [next, want] of cases) {
    const jar = new Jar();
    const r = await go(t, jar, `${base}/auth/discord/login?next=${encodeURIComponent(next)}`);
    const state = new URL(r.res.headers.get("location")!).searchParams.get("state")!;
    assert.equal((await go(t, jar, `${base}/auth/discord/callback?code=x&state=${state}`)).res.headers.get("location"), want, next);
  }
  await t.close();
});
