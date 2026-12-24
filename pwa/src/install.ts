import { useEffect, useState } from "preact/hooks";
import { BASE } from "./base";

/** Chromium's event: holds the browser's own install dialog, which opens once and only from a click. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** How this browser installs the app: its dialog, or steps the player follows ("menu" may also mean it already is). */
export type InstallWay = "prompt" | "ios" | "mac" | "firefox" | "menu";

const KEY = `rcomp:install-dismissed${BASE}`;

let pending: InstallPromptEvent | null = null;
let installed = false;
let dismissed = false;
try {
  dismissed = localStorage.getItem(KEY) === "1";
} catch {
  /* private mode: the card comes back on the next visit */
}

const listeners = new Set<() => void>();
const changed = () => {
  for (const f of [...listeners]) f();
};

// Listened to from the start: the event can come before the first render.
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  pending = e as InstallPromptEvent;
  changed();
});
window.addEventListener("appinstalled", () => {
  pending = null;
  installed = true;
  changed();
});

const runsInstalled = (): boolean =>
  (navigator as { standalone?: boolean }).standalone === true || !!window.matchMedia?.("(display-mode: standalone)").matches;

/** The way for a browser that has no dialog ready; null when it cannot install apps. */
export function manualWay(ua: string, touchPoints: number, chromium: boolean): Exclude<InstallWay, "prompt"> | null {
  // An iPad says it is a Mac; no Mac has a touch screen.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return "ios";
  if (chromium) return "menu";
  if (/Android/.test(ua) && /Firefox\//.test(ua)) return "firefox";
  // "Add to Dock" came with Safari 17.
  const safari = /Macintosh/.test(ua) && !/Chrom|Firefox|Edg/.test(ua) && /Version\/(\d+).*Safari\//.exec(ua);
  return safari && Number(safari[1]) >= 17 ? "mac" : null;
}

export function installWay(): InstallWay | null {
  if (installed || runsInstalled()) return null;
  return pending ? "prompt" : manualWay(navigator.userAgent, navigator.maxTouchPoints ?? 0, "onbeforeinstallprompt" in window);
}

export function dismissInstall(): void {
  dismissed = true;
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    /* private mode: lasts for this page */
  }
  changed();
}

/** Opens the browser's dialog; call it from a click. A refusal there also puts the home card away. */
export async function promptInstall(): Promise<void> {
  const e = pending;
  if (!e) return;
  pending = null;
  try {
    await e.prompt();
    if ((await e.userChoice).outcome === "accepted") installed = true;
    else dismissInstall();
  } catch {
    /* the browser would not open it: the settings row still tells how */
  }
  changed();
}

export function useInstall(): { way: InstallWay | null; dismissed: boolean } {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  return { way: installWay(), dismissed };
}
