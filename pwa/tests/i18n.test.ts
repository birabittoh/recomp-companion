import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { formatSeconds, presenceLabel } from "../src/format";
import { LANGS, detectLang, locale, setLang, t } from "../src/i18n";
import de from "../src/i18n/de";
import es from "../src/i18n/es";
import fr from "../src/i18n/fr";
import it from "../src/i18n/it";
import ja from "../src/i18n/ja";

const DICTS: Record<string, Record<string, string>> = { it, fr, de, es, ja };

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "i18n" ? [] : sources(p);
    return /\.tsx?$/.test(n) && n !== "i18n.ts" ? [readFileSync(p, "utf8")] : [];
  });
}
const used = new Set(
  sources(join(__dirname, "../src")).flatMap((s) => [...s.matchAll(/\bt\(("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]) as string)),
);
const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();

describe("language detection", () => {
  test("first supported browser language wins", () => {
    expect(detectLang(["pt-BR", "it-IT", "fr"])).toBe("it");
    expect(detectLang(["ja"])).toBe("ja");
    expect(detectLang(["DE_at"])).toBe("de");
  });
  test("falls back to English", () => {
    expect(detectLang(["pt-BR", "ko"])).toBe("en");
    expect(detectLang([])).toBe("en");
    expect(detectLang(undefined)).toBe("en");
  });
  test("a valid saved choice beats the browser, an invalid one is ignored", () => {
    expect(detectLang(["it"], "fr")).toBe("fr");
    expect(detectLang(["it"], "xx")).toBe("it");
    expect(detectLang(["it"], null)).toBe("it");
  });
});

describe("dictionaries", () => {
  test("every t() string used in the source is translated in every language", () => {
    expect(used.size).toBeGreaterThan(100);
    for (const [lang, d] of Object.entries(DICTS)) {
      const missing = [...used].filter((k) => !(k in d));
      expect([lang, missing]).toEqual([lang, []]);
    }
  });
  test("no dictionary keeps strings the source no longer uses", () => {
    for (const [lang, d] of Object.entries(DICTS)) {
      const stale = Object.keys(d).filter((k) => !used.has(k));
      expect([lang, stale]).toEqual([lang, []]);
    }
  });
  test("translations keep the same placeholders and are not empty", () => {
    for (const [lang, d] of Object.entries(DICTS)) {
      for (const [k, v] of Object.entries(d)) {
        expect([lang, k, !!v]).toEqual([lang, k, true]);
        expect([lang, k, holes(v)]).toEqual([lang, k, holes(k)]);
      }
    }
  });
});

describe("t()", () => {
  afterEach(() => setLang("en", false));

  test("English returns the source and fills placeholders", async () => {
    await setLang("en", false);
    expect(t("Retry")).toBe("Retry");
    expect(t("{n} min ago", { n: 5 })).toBe("5 min ago");
  });
  test("switches language, sets html lang and falls back to English for unknown text", async () => {
    await setLang("it", false);
    expect(t("Retry")).toBe("Riprova");
    expect(t("{n} min ago", { n: 5 })).toBe("5 min fa");
    expect(t("Not in any dictionary")).toBe("Not in any dictionary");
    expect(t("toString")).toBe("toString");
    expect(document.documentElement.lang).toBe("it");
  });
  test("persists the choice per device and survives blocked storage", async () => {
    await setLang("de");
    expect(localStorage.getItem("rcomp.lang")).toBe("de");
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("blocked");
    };
    try {
      await expect(setLang("fr")).resolves.toBeUndefined();
      expect(t("Retry")).toBe("Réessayer");
    } finally {
      Storage.prototype.setItem = real;
    }
  });
  test("durations and labels follow the chosen language", async () => {
    await setLang("ja", false);
    expect(locale()).toMatch(/^ja/);
    expect(formatSeconds(3900)).toBe("1時間05分");
    expect(presenceLabel({ online: true, playing: true })).toBe("プレイ中");
    await setLang("de", false);
    expect(locale()).toMatch(/^de/);
  });
  test("every language is loadable", async () => {
    for (const l of LANGS) {
      await setLang(l, false);
      expect(typeof t("Retry")).toBe("string");
    }
  });
});
