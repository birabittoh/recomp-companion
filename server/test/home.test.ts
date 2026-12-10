import { test } from "node:test";
import assert from "node:assert/strict";
import { projectHome } from "../src/packs.js";

test("home: paths become absolute pack urls and escapes are dropped", () => {
  const h = projectHome("g", {
    background: "assets/bg.webp",
    logo: "./assets/logo.png",
    tile_frame: { light: "assets/l.png", dark: "../secret.png" },
    tiles: [
      { view: "goals", title: "Story", icon: "assets/i.png", style: "light", params: { category: "story", evil: 1 } },
      { view: "nope", title: "Bad view" },
      { view: "stats", icon: "/etc/passwd", style: "weird" },
      { view: "photos", icon: "https://x.example/a.png" },
      "junk",
    ],
  });
  assert.equal(h?.background, "/packs/g/assets/bg.webp");
  assert.equal(h?.logo, "/packs/g/assets/logo.png");
  assert.deepEqual(h?.tile_frame, { light: "/packs/g/assets/l.png" });
  assert.equal(h?.tiles?.length, 3);
  assert.deepEqual(h?.tiles?.[0], { view: "goals", title: "Story", icon: "/packs/g/assets/i.png", style: "light", params: { category: "story" } });
  assert.deepEqual(h?.tiles?.[1], { view: "stats" });
  assert.deepEqual(h?.tiles?.[2], { view: "photos" });
});

test("home: a logo per language, known languages and safe paths only", () => {
  const h = projectHome("g", { logo: "a/en.png", logos: { fr: "a/fr.png", ja: "../x.png", xx: "a/xx.png", de: 3 } });
  assert.deepEqual(h, { logo: "/packs/g/a/en.png", logos: { fr: "/packs/g/a/fr.png" } });
  assert.deepEqual(projectHome("g", { logos: { fr: "/x.png" } }), {});
});

test("home: tile variants are kept when valid", () => {
  const h = projectHome("g", { tiles: [{ view: "goals", variants: ["ps3"] }, { view: "stats", variants: [] }, { view: "photos", variants: ["Bad!"] }] });
  assert.deepEqual(h?.tiles?.[0], { view: "goals", variants: ["ps3"] });
  assert.deepEqual(h?.tiles?.[1], { view: "stats" });
  assert.deepEqual(h?.tiles?.[2], { view: "photos" });
});

test("home: absent or malformed home is null", () => {
  assert.equal(projectHome("g", undefined), null);
  assert.equal(projectHome("g", [1]), null);
  assert.deepEqual(projectHome("g", {}), {});
});

test("home: a tile may open one of the pack's pages", () => {
  const h = projectHome("g", { tiles: [{ view: "quests" }, { view: "nope" }, { view: "community" }] }, ["quests"]);
  assert.deepEqual(h?.tiles?.map((t) => t.view), ["quests", "community"]);
});
