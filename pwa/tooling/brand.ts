import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import { renderIcon } from "./icons.ts";

export interface Brand {
  name: string;
  short_name: string;
  description: string;
  theme_color: string;
  background_color: string;
  accent_color?: string;
  default_game_id?: string;
  landing: { title?: string; tagline?: string; body?: string; login_label?: string };
  font_css_url?: string;
  /** Headings (a pack theme font still wins while a game is open). */
  font_family?: string;
  /** Body text. */
  font_body_family?: string;
}

export const DEFAULT_BRAND: Brand = {
  name: "Recomp Companion",
  short_name: "Companion",
  description: "Track your progress, stats, maps and screenshots from your recompiled game.",
  theme_color: "#5b6cff",
  background_color: "#0e1017",
  landing: {
    title: "Your game, in your pocket",
    tagline: "See what you have done and what is left.",
    login_label: "Log in with Discord",
  },
};

export function loadBrand(dir: string | undefined): { brand: Brand; dir?: string } {
  if (!dir) return { brand: DEFAULT_BRAND };
  const root = resolve(dir);
  const file = join(root, "brand.json");
  if (!existsSync(file)) throw new Error(`RCOMP_BRAND_DIR: ${file} not found`);
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Brand>;
  return {
    brand: { ...DEFAULT_BRAND, ...raw, landing: { ...DEFAULT_BRAND.landing, ...raw.landing } },
    dir: root,
  };
}

const ICON_FILES = [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, false],
] as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function brandPlugin(brandDir: string | undefined): Plugin {
  const { brand, dir } = loadBrand(brandDir);
  const colors = {
    bg: brand.background_color,
    primary: brand.theme_color,
    accent: brand.accent_color ?? "#f3c969",
  };
  const icons = (): Record<string, Buffer> => {
    const out: Record<string, Buffer> = {};
    for (const [name, size, maskable] of ICON_FILES) {
      const custom = dir && join(dir, "icons", name);
      out[name] = custom && existsSync(custom) ? readFileSync(custom) : renderIcon(size, colors, maskable);
    }
    return out;
  };
  let cache: Record<string, Buffer> | undefined;
  const getIcons = () => (cache ??= icons());

  const manifest = {
    name: brand.name,
    short_name: brand.short_name,
    description: brand.description,
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    theme_color: brand.theme_color,
    background_color: brand.background_color,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };

  return {
    name: "rcomp-brand",
    config() {
      return { define: { __BRAND__: JSON.stringify(brand) } };
    },
    transformIndexHtml(html) {
      const font = brand.font_css_url
        ? `<link rel="preconnect" href="${esc(new URL(brand.font_css_url).origin)}" crossorigin>\n    <link rel="stylesheet" href="${esc(brand.font_css_url)}">`
        : "";
      return html
        .replace(/%BRAND_NAME%/g, esc(brand.name))
        .replace(/%BRAND_DESC%/g, esc(brand.description))
        .replace(/%BRAND_THEME%/g, esc(brand.theme_color))
        .replace(/%BRAND_BG%/g, esc(brand.background_color))
        .replace("<!--BRAND_FONT-->", font);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0];
        if (path === "/manifest.webmanifest") {
          res.setHeader("Content-Type", "application/manifest+json");
          res.end(JSON.stringify(manifest));
          return;
        }
        const name = path.slice(1);
        if (name in getIcons()) {
          res.setHeader("Content-Type", "image/png");
          res.end(getIcons()[name]);
          return;
        }
        next();
      });
    },
    generateBundle(_o, bundle) {
      const files = new Map<string, Buffer | string>();
      files.set("manifest.webmanifest", JSON.stringify(manifest));
      for (const [n, b] of Object.entries(getIcons())) files.set(n, b);
      for (const [n, f] of files) this.emitFile({ type: "asset", fileName: n, source: f });

      const shell = [
        "/",
        ...Object.keys(bundle).filter((f) => f !== "index.html").map((f) => "/" + f),
        ...[...files.keys()].map((f) => "/" + f),
      ];
      const sw = readFileSync(new URL("./sw.js", import.meta.url), "utf8");
      const version = createHash("sha1").update(shell.join()).digest("hex").slice(0, 10);
      const list = shell;
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: sw.replace("__VERSION__", version).replace("__PRECACHE__", JSON.stringify(list)),
      });
    },
  };
}
