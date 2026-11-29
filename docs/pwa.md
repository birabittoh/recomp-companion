# PWA

`pwa/` is a Vite + Preact + TypeScript app with hand-written CSS. One build
serves any game: the theme, maps and catalogue come from the game pack at run
time. JS is about 18 KB gzip.

## Dev workflow

```sh
cd pwa
npm install
npm run dev          # proxies /api, /auth, /packs to http://localhost:8787
RCOMP_API=http://host:9000 npm run dev
npm run dev:mock     # no server: in-memory fixtures (see below)
npm test             # vitest + testing-library
npm run build        # tsc --noEmit, then vite build into pwa/dist
```

The server serves `pwa/dist` same-origin. Routing uses real paths (`/`,
`/games/:id[/tab]`, `/pair`, `/settings`), so the server must answer unknown
non-API paths with `index.html` (the PWA's `/pair?code=` link depends on it).

## Mock mode

`npm run dev:mock` installs a Vite middleware (`pwa/mock/`) that fakes the web
API for a fictional game, `lumenquest`: two SVG maps, four categories with
counters and secrets, one stat per unit, native and runtime achievements, ten
placeholder screenshots. Any login link signs you in; `/pair?code=ABCD2345` is
the valid pairing code. State is in memory and resets on restart.

## Theming

* Default theme: CSS custom properties in `src/styles.css` (dark first, light
  under `prefers-color-scheme`).
* Opening a game applies `pack.theme` (`primary`, `accent`, `background`,
  `surface`, `text`, `font`, optional `font_url` for a pack relative font file)
  as inline custom properties on `<html>` (`src/theme.ts`), and restores the
  default when you leave. A themed game ignores the light variant because the
  pack supplies its own colours. Every other colour is derived with
  `color-mix`.

## Offline

A service worker (`tooling/sw.js`, generated into `dist/sw.js`) precaches the
shell and serves it when the network fails. `/packs/*` is stale while
revalidate. `/api/*`, `/auth/*` and all cross-origin requests (Discord avatars,
presigned screenshot URLs) are never handled by the worker, so screenshots are
never stored past what the server's own HTTP caching allows. The last fetched
game data lives in `localStorage` (`src/cache.ts`); when a refresh fails the
game view shows a "last synced" banner. Screenshot lists are not cached.

## Spoilers

The setting lives on the server (`GET/PATCH /api/v1/me`). Toggles are on the
settings screen and on the milestones and achievements views; changing it
refetches the game. The server replaces undone secrets with a bare
`{title: "Secret"}` stub; the client treats such stubs (no description) as
hidden, and shows a "Secret" badge on revealed secret entries.

## Brand override (single game deployments)

```sh
RCOMP_BRAND_DIR=/path/to/brand npm run build
```

`pwa/brand.example/` is a template. The folder holds `brand.json` and an
optional `icons/` directory.

| key | meaning |
| --- | --- |
| `name`, `short_name`, `description` | page title, manifest, landing |
| `theme_color`, `background_color` | manifest and browser chrome; also the generated placeholder icon colours |
| `accent_color` | placeholder icon accent only |
| `default_game_id` | open this game directly; the games list is hidden unless the user has other games |
| `landing` | `title`, `tagline`, `body`, `login_label` shown before login |
| `font_family` | headings (a pack `theme.font` wins inside a game) |
| `font_body_family` | body text |
| `font_css_url` | stylesheet that provides the fonts (the only optional external request) |

`icons/` may contain `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`
(full bleed, art inside the central 80%) and `apple-touch-icon.png` (180). Any
missing one is generated from the brand colours. Without `RCOMP_BRAND_DIR` the
neutral "Recomp Companion" brand is used.

## Adding a view

1. Create `src/views/<name>.tsx` exporting a component that takes the
   `GameData` (or fetches what it needs through `src/api.ts`).
2. For a game tab: add it to `TABS` in `src/views/game.tsx` and render it in
   `GameView`. Tabs that depend on pack content can be filtered there (Maps
   hides itself when the pack has no maps).
3. For a top level page: add a case to `parseRoute` (`src/router.ts`) and to
   the switch in `src/app.tsx`.
4. Keep pure logic (grouping, formatting, math) in plain modules and test it
   under `tests/`.

## Assumptions

* Distance stats are metres; currency is shown as a grouped number (no symbol).
* The overview percentage is `summary.percent` when present, otherwise done
  milestones over total (never 100 until everything is done).
* Screenshot quota: from `quota` in the screenshots response if the server
  sends one, otherwise 12 per kind (the server default).
