import type { Theme } from "./types";
import { brand } from "./brand";

const VARS: [keyof Theme, string][] = [
  ["primary", "--primary"],
  ["accent", "--accent"],
  ["background", "--bg"],
  ["surface", "--surface"],
  ["text", "--text"],
  ["player", "--player"],
];

let brandDisplay = "";
const FONT_STYLE_ID = "rcomp-pack-font";

/** Applies a pack theme as CSS custom properties; `null` restores the default. */
export function applyTheme(theme: Theme | null | undefined, packBase = ""): void {
  const root = document.documentElement;
  for (const [key, cssVar] of VARS) {
    const v = theme?.[key];
    if (typeof v === "string" && v) root.style.setProperty(cssVar, v);
    else root.style.removeProperty(cssVar);
  }
  const r = theme?.radius;
  if (typeof r === "number" && Number.isFinite(r) && r >= 0 && r <= 40) root.style.setProperty("--radius", `${r}px`);
  else root.style.removeProperty("--radius");
  if (theme?.font) root.style.setProperty("--font-display", `"${theme.font.replace(/"/g, "")}", var(--font-base)`);
  else if (brandDisplay) root.style.setProperty("--font-display", brandDisplay);
  else root.style.removeProperty("--font-display");

  document.getElementById(FONT_STYLE_ID)?.remove();
  if (theme?.font && theme.font_url) {
    const st = document.createElement("style");
    st.id = FONT_STYLE_ID;
    const url = /^(https?:)?\/\//.test(theme.font_url) || theme.font_url.startsWith("/") ? theme.font_url : packBase + theme.font_url;
    st.textContent = `@font-face{font-family:"${theme.font.replace(/"/g, "")}";src:url("${url}");font-display:swap}`;
    document.head.appendChild(st);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    if (!meta.hasAttribute("data-default")) meta.setAttribute("data-default", meta.getAttribute("content") ?? "");
    meta.setAttribute("content", theme?.background ?? meta.getAttribute("data-default") ?? "");
  }
}

export function applyBrandFont(): void {
  const root = document.documentElement.style;
  if (brand.font_body_family) root.setProperty("--font-base", `"${brand.font_body_family}", system-ui, sans-serif`);
  if (brand.font_family) {
    brandDisplay = `"${brand.font_family}", var(--font-base)`;
    root.setProperty("--font-display", brandDisplay);
  }
}
