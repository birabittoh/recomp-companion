import { useEffect, useState } from "preact/hooks";

export const LANGS = ["en", "it", "fr", "de", "es", "ja"] as const;
export type Lang = (typeof LANGS)[number];

/** Names shown in the picker, each in its own language. */
export const LANG_NAMES: Record<Lang, string> = { en: "English", it: "Italiano", fr: "Français", de: "Deutsch", es: "Español", ja: "日本語" };

const KEY = "rcomp.lang";
const DEFAULT_LOCALE: Record<Lang, string> = { en: "en-US", it: "it-IT", fr: "fr-FR", de: "de-DE", es: "es-ES", ja: "ja-JP" };

export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

const baseOf = (tag: string): string => tag.toLowerCase().split(/[-_]/)[0];

/** The saved choice if valid, else the first browser language we support, else English. */
export function detectLang(browser: readonly string[] | undefined, saved?: string | null): Lang {
  if (isLang(saved)) return saved;
  for (const tag of browser ?? []) {
    const b = baseOf(tag);
    if (isLang(b)) return b;
  }
  return "en";
}

function readSaved(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

const browserLangs = (): readonly string[] =>
  typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language].filter(Boolean);

let lang: Lang = "en";
let dict: Record<string, string> = {};
const listeners = new Set<() => void>();

export const currentLang = (): Lang => lang;

/** BCP 47 tag for Intl: the browser's own regional variant of the chosen language when it has one. */
export function locale(l: Lang = lang): string {
  return browserLangs().find((t) => baseOf(t) === l) ?? DEFAULT_LOCALE[l];
}

/** Translates an English source string; `{name}` placeholders are filled from `vars`. Unknown strings stay English. */
export function t(en: string, vars?: Record<string, string | number>): string {
  const s = Object.prototype.hasOwnProperty.call(dict, en) ? dict[en] : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

async function loadDict(l: Lang): Promise<Record<string, string>> {
  switch (l) {
    case "it": return (await import("./i18n/it")).default;
    case "fr": return (await import("./i18n/fr")).default;
    case "de": return (await import("./i18n/de")).default;
    case "es": return (await import("./i18n/es")).default;
    case "ja": return (await import("./i18n/ja")).default;
    default: return {};
  }
}

/** Switches the UI language, loading its dictionary on demand. Listeners fire once it is ready. */
export async function setLang(l: Lang, persist = true): Promise<void> {
  const next = await loadDict(l);
  lang = l;
  dict = next;
  if (typeof document !== "undefined") document.documentElement.lang = l;
  if (persist) {
    try {
      localStorage.setItem(KEY, l);
    } catch {
      /* private mode: lasts for the session */
    }
  }
  for (const f of [...listeners]) f();
}

/** Picks the language (saved, else browser) and loads it. Call before the first render. */
export const initI18n = (): Promise<void> => setLang(detectLang(browserLangs(), readSaved()), false);

/** Re-renders the caller whenever the language changes; returns the current one. */
export function useLang(): Lang {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  return lang;
}
