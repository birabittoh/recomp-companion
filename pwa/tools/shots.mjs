// Screenshots every view at phone sizes. Runs inside the Playwright image (see shots.sh).
// env: BASE (server url), OUT (dir), GAME (game id), USER (dev login name), CODE (pair code to show)
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:8787";
const OUT = process.env.OUT ?? "/shots";
const GAME = process.env.GAME ?? "example";
const USER = process.env.USER_NAME ?? "tester";
const CODE = process.env.CODE ?? "ABCD2345";
const SIZES = [
  { name: "360", viewport: { width: 360, height: 780 }, deviceScaleFactor: 3 },
  { name: "412", viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625 },
];
const g = `/games/${GAME}`;
const LOGGED_IN = [
  ["games", "/"], ["home", g], ["overview", `${g}/overview`], ["timeline", `${g}/timeline`], ["timeline-data", `${g}/timeline?tab=data`], ["goals", `${g}/goals`],
  ["goals-category", `${g}/goals?category=${process.env.CATEGORY ?? "story"}`], ["stats", `${g}/stats`],
  ["trophies", `${g}/trophies`], ["photos", `${g}/photos`], ["map", `${g}/map`], ["community", `${g}/community`],
  ["party", `${g}/party`], ["settings", "/settings"], ["pair", `/pair?code=${CODE}`],
];

const browser = await chromium.launch();
for (const size of SIZES) {
  const opts = { ...size, isMobile: true, hasTouch: true, colorScheme: "light" }; // light on purpose: a branded build must ignore it
  const anon = await browser.newContext(opts);
  const ap = await anon.newPage();
  for (const [name, path] of [["login", "/"], ["pair-login", `/pair?code=${CODE}`]]) {
    await ap.goto(BASE + path);
    await ap.waitForTimeout(1200);
    await ap.screenshot({ path: `${OUT}/${size.name}-${name}.png` });
  }
  await anon.close();

  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/auth/dev/login?name=${USER}`);
  for (const [name, path] of LOGGED_IN) {
    await page.goto(BASE + path);
    await page.waitForTimeout(2200);
    await page.screenshot({ path: `${OUT}/${size.name}-${name}.png`, fullPage: name === "home" });
  }
  await ctx.close();
}
await browser.close();
