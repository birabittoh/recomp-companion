import { existsSync, readFileSync, readdirSync } from "node:fs";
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
  /** Optional palette overrides; otherwise derived from the colours above. */
  primary_color?: string;
  surface_color?: string;
  text_color?: string;
  default_game_id?: string;
  landing: { title?: string; tagline?: string; body?: string; login_label?: string };
  font_css_url?: string;
  /** Headings (a pack theme font still wins while a game is open). */
  font_family?: string;
  /** Body text. */
  font_body_family?: string;
  /** Corner radius in px, 0 for square corners. */
  corner_radius?: number;
  /** False hides the community sharing preference, for an instance whose games show no community numbers. */
  community?: boolean;
  /** Mounted under /games/<default_game_id>, so other apps can share the host (the server's public URL ends with it). */
  scoped?: boolean;
  /** A page listing the host's apps; the home screen then links to it ("Title list"). */
  titles_url?: string;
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

const rgb = (c: string): [number, number, number] => {
  const n = parseInt(/^#?([0-9a-f]{6})$/i.exec(c.trim())?.[1] ?? "000000", 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const toHex = (v: number[]) => "#" + v.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
const mix = (a: string, b: string, t: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
const lum = (c: string) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = rgb(c);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

/** Base palette for a branded build; it replaces the prefers-color-scheme switch. */
export function brandCss(b: Brand): string {
  const bg = b.background_color;
  const dark = lum(bg) < 0.4;
  const accent = b.accent_color ?? "#f3c969";
  const primary = b.primary_color ?? (contrast(b.theme_color, bg) >= 2.2 ? b.theme_color : accent);
  const text = b.text_color ?? (dark ? "#f3f1ea" : "#1b1d28");
  const surface = b.surface_color ?? (dark ? mix(bg, "#ffffff", 0.08) : mix(bg, "#ffffff", 0.65));
  const onPrimary = lum(primary) > 0.5 ? "#111111" : "#ffffff";
  const radius = typeof b.corner_radius === "number" && b.corner_radius >= 0 && b.corner_radius <= 40 ? `--radius:${b.corner_radius}px;` : "";
  return `html[data-branded]{--primary:${primary};--accent:${accent};--bg:${bg};--surface:${surface};--text:${text};--on-primary:${onPrimary};${radius}color-scheme:${dark ? "dark" : "light"}}`;
}

const ICON_FILES = [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, false],
] as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const SHOT = /^(narrow|wide)\b.*-(\d+)x(\d+)\.(png|jpg|webp)$/;
const shotType = (ext: string) => `image/${ext === "jpg" ? "jpeg" : ext}`;

/** The brand's `screenshots/` for the manifest: with them, Chrome's install dialog is the large one. */
export function screenshots(names: string[], base: string) {
  return names.sort().flatMap((n) => {
    const m = SHOT.exec(n);
    return m ? [{ src: `${base}/screenshots/${n}`, sizes: `${m[2]}x${m[3]}`, type: shotType(m[4]), form_factor: m[1] }] : [];
  });
}

export function brandPlugin(brandDir: string | undefined): Plugin {
  const { brand, dir } = loadBrand(brandDir);
  if (brand.scoped && !brand.default_game_id) throw new Error("brand.json: scoped needs default_game_id");
  const base = brand.scoped ? `/games/${encodeURIComponent(brand.default_game_id!)}` : "";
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

  const shotDir = dir && join(dir, "screenshots");
  const shots = screenshots(shotDir && existsSync(shotDir) ? readdirSync(shotDir) : [], base);
  const shotFile = (src: string) => readFileSync(join(shotDir!, src.slice(src.lastIndexOf("/") + 1)));

  const manifest = {
    name: brand.name,
    short_name: brand.short_name,
    description: brand.description,
    id: base || "/",
    start_url: base || "/",
    scope: base || "/",
    display: "standalone",
    orientation: "any",
    theme_color: brand.theme_color,
    background_color: brand.background_color,
    icons: [
      { src: base + "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: base + "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: base + "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Browsers keep a picture for a while: a new one gets a new address.
    ...(shots.length ? { screenshots: shots.map((s) => ({ ...s, src: `${s.src}?v=${createHash("sha1").update(shotFile(s.src)).digest("hex").slice(0, 8)}` })) } : {}),
  };

  return {
    name: "rcomp-brand",
    config() {
      return { base: `${base}/`, define: { __BRAND__: JSON.stringify(brand) } };
    },
    transformIndexHtml(html) {
      const font = brand.font_css_url
        ? `<link rel="preconnect" href="${esc(new URL(brand.font_css_url).origin)}" crossorigin>\n    <link rel="stylesheet" href="${esc(brand.font_css_url)}">`
        : "";
      const branded = !!dir;
      return html
        .replace(/href="\/(?=manifest\.|icon-|apple-)/g, `href="${base}/`)
        .replace("<html lang=\"en\">", branded ? "<html lang=\"en\" data-branded>" : "<html lang=\"en\">")
        .replace("<!--BRAND_STYLE-->", branded ? `<style>${brandCss(brand)}</style>` : "")
        .replace(/%BRAND_NAME%/g, esc(brand.name))
        .replace(/%BRAND_DESC%/g, esc(brand.description))
        .replace(/%BRAND_THEME%/g, esc(brand.theme_color))
        .replace(/%BRAND_BG%/g, esc(brand.background_color))
        .replace("<!--BRAND_FONT-->", font);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        const path = base && url.startsWith(`${base}/`) ? url.slice(base.length) : url;
        if (path === "/manifest.webmanifest") {
          res.setHeader("Content-Type", "application/manifest+json");
          res.end(JSON.stringify(manifest));
          return;
        }
        const shot = shots.find((s) => s.src === base + path);
        if (shot) {
          res.setHeader("Content-Type", shot.type);
          res.end(shotFile(shot.src));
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
      // Only the install dialog asks for them: not among what the worker stores.
      for (const s of shots) this.emitFile({ type: "asset", fileName: s.src.slice(base.length + 1), source: shotFile(s.src) });

      const shell = [
        base || "/",
        ...Object.keys(bundle).filter((f) => f !== "index.html").map((f) => `${base}/${f}`),
        ...[...files.keys()].map((f) => `${base}/${f}`),
      ];
      const sw = readFileSync(new URL("./sw.js", import.meta.url), "utf8");
      // The manifest and the icons keep their names: by those alone, a browser would never get a changed one.
      const hash = createHash("sha1").update(shell.join());
      for (const f of files.values()) hash.update(f);
      const version = hash.digest("hex").slice(0, 10);
      const list = shell;
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: sw.replace("__BASE__", base).replace("__VERSION__", version).replace("__PRECACHE__", JSON.stringify(list)),
      });
    },
  };
}
