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
`/games/:id` (home), `/games/:id/<view>` (a built-in `overview`, `timeline`, `goals`, `stats`, `trophies`, `photos`, `map`, `community`, or the id of a pack page, spec 4.3; `/games/:id/<roster page>/<character>` is a character page; the older `milestones`, `achievements`, `shots`, `maps` still work), `/pair`, `/settings`), so the server must answer unknown
non-API paths with `index.html` (the PWA's `/pair?code=` link depends on it).

## Screenshot harness

No browser is needed on the host: `npm run shots -- <base_url> <game_id> <out_dir>`
(`tools/shots.sh`) runs Playwright in Docker against a running server with
dev login on, and writes every view at 360x780 and 412x915 (light colour
scheme forced, to prove branded builds ignore it) as PNGs. `tools/seed.mjs
<base_url> <game_id> <state.json>` pairs a fake device and syncs a state so
there is something to look at. Set `CATEGORY` for the filtered goals shot.

## Mock mode

`npm run dev:mock` installs a Vite middleware (`pwa/mock/`) that fakes the web
API for a fictional game, `lumenquest`: two SVG maps, four categories with
counters and secrets, one stat per unit, native and runtime achievements, ten
placeholder screenshots. Any login link signs you in; `/pair?code=ABCD2345` is
the valid pairing code. The fake game is always online and answers `location`,
`crew` and `screenshot` requests after about 1.5 s; log in as `empty` (dev
login `?name=empty`) to see the "not enough players" state. State is in memory and resets on restart.

## Theming

* Default theme: CSS custom properties in `src/styles.css` (dark first, light
  under `prefers-color-scheme`).
* Opening a game applies `pack.theme` (`primary`, `accent`, `background`,
  `surface`, `text`, `font`, optional `font_url` for a pack relative font file,
  `player` for the map pin colour and `radius`, the corner radius in px from 0
  for square corners to 40; pill shapes scale from it)
  as inline custom properties on `<html>` (`src/theme.ts`), and restores the
  default when you leave. A themed game ignores the light variant because the
  pack supplies its own colours. Every other colour is derived with
  `color-mix`.

## Offline

A service worker (`tooling/sw.js`, generated into `dist/sw.js`) precaches the
shell and serves it when the network fails. `/packs/*` pictures are
stale while revalidate, its JSON comes from the network, or the stored copy offline. `/api/*`, `/auth/*` and all cross-origin requests (Discord avatars,
presigned screenshot URLs) are never handled by the worker, so screenshots are
never stored past what the server's own HTTP caching allows. The last fetched
game data lives in `localStorage` (`src/cache.ts`); when a refresh fails the
game view shows a "last synced" banner. Screenshot lists are not cached.

Settings lists the paired devices with the version of the game each runs, and ends with the
commits the server was built from (`build` of `GET /api/v1/config`).

## Browsing without an account

The landing has a "Browse without an account" button next to the login. It
sets a guest flag in `localStorage` (`src/guest.ts`) and the app runs with a
stand in user: the games list and game views read `/api/v1/browse` instead
(spec 3.6), loaded once, with no polling, live socket, requests or community
numbers. Spoilers and the release picked per game stay in the browser. The site
cannot tell which release is being played, so when the pack names several variants
a toggle under the logo on the game home, and one per game in Settings,
switches between them.

* Views that only show a player's progress or live data are left out:
  overview, timeline, stats, trophies, photos, community and album pages.
* Every roster character counts as met.
* Inside `main.guest`, `.check` columns and anything tagged `data-progress`
  (done/left filters, done counts, the map's done legend) are hidden.
* Settings offers the language, spoilers, the Discord login and "Stop
  browsing", which returns to the landing. Logging in takes over from guest mode.

## Game home

`/games/:id` is a tile launcher in the style of a console companion app,
driven by the pack's `home` block (spec section 4): a full-bleed `background`
(darkened and lightly blurred), a centred `logo`, and a 3 column grid of
square framed `tiles`. Every field is optional:

| missing | fallback |
| --- | --- |
| `background` | gradient from the pack theme |
| `logos.<lang>` | `logo` |
| `logo` | the title in the display font |
| `tile_frame.<style>` | a CSS drawn frame (gold border, inner shadow, corner ornaments), parchment for `light`, dark for `dark` |
| tile `icon` | built-in SVG icon for the view |
| `tiles` | defaults from the views that have data (overview, timeline, goals, stats, trophies if any, photos, map if any, every pack page with content, community unless the pack turns it off, settings) |

Frame images are painted with `border-image` (slice 64, filled centre, corner
width `--corner` in `styles.css`), so a full tile image or a frame with a
transparent centre both work. Tile `view` values: `overview`, `goals`, `stats`,
`trophies`, `photos`, `map`, `community`, `timeline`, `settings`, or a page id;
`goals` accepts `params.category`. A page tile without an icon shows one for
its page type. The header has a "Games" button (hidden for single game
brands) and a kebab menu (settings, devices, log out). Each view shows a back
arrow to the home. The server rewrites `home` paths to absolute `/packs/<id>/`
URLs; `mock/` generates placeholder art.

## Daily progress and saving images

The `timeline` view (tile title "Daily progress") has a Timeline tab (vertical
ornament line, diamond markers, time, title, the attached auto screenshot) and
a Data tab (one card per stat with a big delta such as "+65 minutes", an
expandable breakdown list with a group toggle, and a "To the next medal"
progress bar from `tier`). The Data tab leaves out stats with `daily: false`
and shows the running total under stats with `daily_total: true` (spec 8.2).
Page events (spec 8.3) show the label their page gives them. The header shows the day in the browser locale
(calendar days are never shifted by the time zone), a "last updated" line, a
refresh button (pull down also works) and a day picker (arrows plus a list
from `/days`). `?date=YYYY-MM-DD&tab=data` deep links. Cards use the pack
colours; the ornate look is CSS only, so it follows whatever theme the pack
sets.

A pack with `"goals_recent": true` also shows that timeline on the Goals page
(`views/goals.tsx`): two tabs, "Recent" first (the Timeline tab alone, no Data
tab) and "All goals". Recent opens by default; `?category=` or `?focus=` open the
list, `?show=recent|all` picks a tab. A guest has no history and gets the list only.

Stats with `breakdown` or `tiers` show the same list and bar on the Stats
view, using the label tables from `catalogue.labels` (or `pack.labels`).
Breakdown keys may be `group/key`; `groups` in the stat titles the toggle.

Images get a Save button (lightbox and timeline): `src/save.ts` shares the
file through the Web Share API when `navigator.canShare({files})` allows it
(phones offer "Save to gallery"), otherwise it downloads via `?download=1`.
Nothing blocks the context menu, so long press works as well.

## Presence, live data and requests

* Presence (`presence` on the game, `online`/`playing` on the list) drives the
  "Playing now / Online / Last seen 3 h ago" pill on the games list and header.
* While a game view is open and the page is visible, `src/live.ts` refetches
  the game every 3 s if the game is online, else every 60 s; nothing runs while
  the page is hidden, and it refreshes once on return.
* `src/livesock.ts` opens the live location WebSocket (`/api/v1/games/:id/live`,
  spec 3.8) while a game view is open and the page is visible: reconnect with
  backoff up to 30 s, closed while hidden. Each message replaces
  `state.location` at once; the poll above stays as the fallback and does not
  overwrite a socket location with an older `updated_at`.
* The map pin (`PinAnimator` in `src/pin.ts`) is drawn 150 ms behind the newest
  sample and interpolated linearly between samples on `requestAnimationFrame`
  (a 3 s poll glides over the gap, up to 6 s), headings the short way round, and
  a jump over a quarter of the map size snaps. The pin and, in follow mode, the
  map layer transform are written directly each frame (no CSS transitions), so
  they move together.
* `ask(gameId, type, params)` in `src/ask.ts` queues a request, polls every 1 s
  for up to 60 s and rejects with an `AskError` (`offline` on 409, `expired`,
  `failed`, `timeout`). Used by: the Photos "Take screenshot" button (`type:
  screenshot`, `params.variant`; a picker appears only when the pack lists
  several `screenshot_variants`, the first being the default), and roster pages
  (their `request` kind; the overview shows the first roster page's live panel
  while the game is online, and a refusal is remembered for 5 minutes). Add a
  new request type by calling `ask` from a view.
* A shot with `ui_url` shows its UI layer stacked over the base image, in the
  gallery and in the lightbox, which adds a Show UI / Hide UI toggle next to
  the save button. Saving with the UI shown composites the two on a canvas at
  the base image's size (the layer is straight alpha, so plain `drawImage`
  source over), saved as JPEG; with it hidden, or if that fails, the base image
  is saved as before. The timeline lightbox does the same for event shots.
* A screenshot taken in a capture variant other than the pack's first one
  carries that variant's label (`screenshot_variants` entries may be
  `{id, label}`) as a badge. Screenshot URLs
  may be same-origin `/api/v1/screenshots/:id/raw` (cookie auth); the service
  worker never handles `/api/*`.

## Community numbers

`GET /api/v1/games/:id/aggregate` is fetched once per game view, the first time
the Goals, Trophies or Stats tab is opened, and cached client side for an hour
(stale copy used offline). It adds "37% of players" lines, a "Rare" badge under
10%, a you-versus-community bar per stat (band is p25 to p75, tick is the
median), and a community totals card from `sum` on Stats. Below the server's
privacy threshold the tabs show "Not enough players yet". The opt out toggle
("Share my stats anonymously") is in settings (`share_stats`). A pack with
`"community": false` gets none of this: no tile, no fetch, no lines; a brand
with `"community": false` also hides the opt out toggle.

## Spoilers

The setting lives on the server (`GET/PATCH /api/v1/me`). The toggle is an eye
button left of the avatar in the top bar, and a switch on the settings screen; changing it
refetches the game. The server replaces undone secrets with a bare
`{title: "Secret"}` stub; the client treats such stubs (no description) as
hidden, and shows a "Secret" badge on revealed secret entries.

## Brand override (single game deployments)

```sh
RCOMP_BRAND_DIR=/path/to/brand npm run build
```

`pwa/brand.example/` is a template. The folder holds `brand.json` and an
optional `icons/` directory.

`"scoped": true` builds the app for `/games/<default_game_id>`: its pages, files, service
worker, manifest scope and browser storage stay under it, so two apps on one host install and
work separately. The server's public URL must end with that path (`docs/server.md`).

`titles_url` is a page listing a host's apps, served apart from them (the module has none): the home
screen (and the landing page) then has a "Title list" button (top left) to it.

| key | meaning |
| --- | --- |
| `name`, `short_name`, `description` | page title, manifest, landing |
| `theme_color`, `background_color` | manifest and browser chrome; also the generated placeholder icon colours |
| `accent_color` | accent of the UI palette and the placeholder icons |
| `primary_color`, `surface_color`, `text_color` | optional palette overrides |
| `default_game_id` | open this game directly; the games list is hidden unless the user has other games |
| `landing` | `title`, `tagline`, `body`, `login_label` shown before login |
| `font_family` | headings (a pack `theme.font` wins inside a game) |
| `font_body_family` | body text |
| `font_css_url` | stylesheet that provides the fonts (the only optional external request) |
| `browse` | `true` starts visitors in guest mode (no landing page), with spoilers shown until they open a save or choose |
| `community` | `false` hides the "Share my stats anonymously" preference |
| `corner_radius` | corner radius in px (default 14, 0 for square corners); a pack `theme.radius` wins inside a game |

A branded build derives its base palette from these colours (background,
accent, text and surface from the background's brightness; primary is
`theme_color` unless it is too close to the background, then the accent) and
uses it regardless of `prefers-color-scheme`. Unbranded builds follow the
system scheme. A game's pack theme still overrides it while a game is open.

`icons/` may contain `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`
(full bleed, art inside the central 80%) and `apple-touch-icon.png` (180). Any
missing one is generated from the brand colours. Without `RCOMP_BRAND_DIR` the
neutral "Recomp Companion" brand is used.

`screenshots/` may contain pictures for the browser's install dialog, which Chrome then shows
larger: `narrow-<width>x<height>.webp` for phones, `wide-<width>x<height>.webp` for computers
(also `.png`, `.jpg`; something may stand before the size, as in `narrow-map-1030x2175.webp`).
Sides go from 320 to 3840 px, the longer at most 2.3 times the shorter, and all of one kind
have the same proportions.

## Maps

`src/views/maps.tsx`. Up to 6 maps show as chips; with 7 or more a button
opens a searchable sheet grouped by `group`. The default map is the one in
`state.location.map_id`, else the first. When `pack.overview` is set, zooming out
past the fit scale (pinch, wheel or the minus button) opens the world overview
(`views/mapoverview.tsx`; as a globe or in 3D, `views/world3d.tsx`, `globe.ts` and `worldmodel.ts`, where the file has `globe` or `model`; a map with a `model` shows it in the map view itself, both through `views/scene.tsx`): every map as a thumbnail, links between them, region
labels that fade as you zoom in, the current map and the player's map outlined and
the pin when live. It frames the map you left at its size and place; a tap on a
thumbnail opens that map, the back button returns to the current one. Pan and zoom
come from `src/panzoom.ts`, shared with the map. `markers_src` files load lazily
and are cached per page. Marker `kind`s get a coloured icon and a filter
chip with a count (hidden kinds persist in `localStorage`); a passage card
with `dest` has a "Go to" button that opens the whole other map with the passage
leading back picked. On a map with a `parent`, zooming out past the fit scale opens
that one the same way; the overview comes after the outermost. The player pin uses the map's `transform` when present. With a
`heading` it is a triangle pointing the way the player faces (pixel direction
`(sx*sin h, sz*cos h)`, see `src/pin.ts`), otherwise a dot. When the location
changes on the same map the pin glides (and turns the short way round) from the
old spot over the time since the previous update; the first show and a map change
do not animate. The locate button centres on the player, at the zoom there is, and follows each update
until a pan, pinch, wheel or double click zoom turns it off (the button is
highlighted while it is on, and `?locate=1` starts with it on). The button shows
on every map while the player is on a map of the pack: from another map it opens
the player's map already following; it is hidden when there is no location or the
map is not in the pack. If the player
moves to another map of the pack, the view switches with them when it was on
their previous map or following; a map picked by hand is left alone. Field
definitions are in spec.md, pack format. The mock serves harbor, harbor_inn,
tide_keep, tide_vault and ember_gate to exercise all of it (`npm run dev:mock`);
the mock player walks a circle in Harbor Town with a heading.

The address follows what is on screen without adding history entries: `?map=<id>`
(an alias works too) or `?world=1` for the overview, so any map can be linked.

"Find markers" above the map (`src/views/markerlist.tsx`) lists every marker of one
kind over all the maps, by map group, as the maps would show them now (the save's
point of the timeline, spoiler rules, done ticks); the search also looks at what
they hold. It loads every map's `markers_src` when first opened. Picking one opens
its map with its card, and turns its kind on for the visit. Overview-only markers
and those without a kind are not listed, and an extension's own maps have no list.

A link may carry `at=<x>,<y>` (pack pixels, parsed by `parseAt` in
`src/viewport.ts`): the map frames those exact pixels and opens the card of the
marker within 2 px, when there is one. Items page sources use it, since a
marker there has no `focus` id. With both, the `focus` marker wins and `at` is
framed when it is not shown.

Alternates (`alt` in spec.md §4, `src/alts.ts`): the picker, chips and sheet show one
row per `alt.group`, opening the member the viewer is on, else the player's, else the
last one chosen this session, else the lowest `order`. A map with alternates shows a
segmented switch (icon and label) at the top left; tapping a member opens it
with the same view: the same world point and world scale when both maps have a
`transform`, else the same relative position and zoom. `map?map=<id>`, `focus` and `at`
still open that exact member. The player's pin is also drawn on a sibling of the
player's map, converted through world coordinates (relative position when a
transform is missing); live actors stay on the player's own map. Moving
between members of a group counts as staying on the same map for the view that
follows the player. The world overview draws one member per group (the player's, else the last
chosen, else the lowest `order`), skips links and markers of the hidden ones,
and the current and player outlines use the drawn member. The mock has `harbor` (Day) and
`harbor_night` (Night).

Live enemies and NPCs: `location.actors` are drawn on the player's map as small red
triangles (a dot without heading), one `PinAnimator` per id inside
`ActorAnimator` (`src/pin.ts`) with the pin's 150 ms render delay, so they
glide between samples, appear in place and vanish at once. While the player's
location carries an `actors` array (even an empty one) the pack's static
`enemy` and `npc` markers on that map are hidden, since those are starting positions; on
every other map they show as red markers. The Enemies filter chip hides both
and counts them. Opened chests: `src/flags.ts` reads `state.flags` and a
marker with a `flag` whose bit is set gets a check badge and "Opened" (chests)
or "Found" in its card; a filter chip over markers with flags reads
"Chests 3/7". A flag outside the range the game sent is unknown, not unset.

Spoilers: the top bar eye toggles them; they
all toggle the single account setting. Off, chests, shops, interactables and enemies read as their kind
("Chest", "Enemy", ...) with no detail text and milestone markers read
"Milestone". NPCs always show their name, whatever the checkbox says; the pack
never carries their dialogue. Passages and save points keep their text, since
area names stay visible. Live actors are tappable and take their name from the
static marker with the same `object_id` (enemy names only with spoilers on).

## Languages

English is the source; `it`, `fr`, `de`, `es` and `ja` are translated. `src/i18n.ts` holds
`t(english, vars?)`: the English text is the key, `{name}` placeholders are filled from `vars`,
and an unknown string stays English. The dictionaries are `src/i18n/<lang>.ts` and are loaded on
demand (one small chunk per language, precached by the service worker). `tests/i18n.test.ts` fails
when a `t("...")` string in `src` is missing from a dictionary, when a dictionary keeps a string
nothing uses, or when a translation changes the placeholders. To add UI text, wrap it in `t()` and
add it to all five dictionaries.

* The language is the saved choice (`localStorage` key `rcomp.lang`, per device, picked in Settings,
  Preferences), else the first of `navigator.languages` that is supported, else English.
  `main.tsx` loads it before the first render, sets `<html lang>`, and `App` remounts the tree when it
  changes. Dates and numbers use the browser's own regional variant of that language when it has one
  (`locale()`), else `it-IT`, `fr-FR`, `de-DE`, `es-ES`, `ja-JP`, `en-US`.
* Pack text (spec 4.2): `GameView` fetches `pack.strings[lang]` (`src/packstrings.ts`, cached in
  `localStorage` by URL for offline use) and `localizeGame` translates the catalogue, categories,
  home tiles, maps, groups, marker text and label tables by id or by exact English text, falling back
  to English field by field. Secret stubs are never translated. Views read the active strings through
  `pt(text)` (marker titles and details, `location.label`, live actor labels, breakdown labels) and
  `ptEntry(section, id, field, fallback)` (timeline rows, which the server sends in English). Tile
  titles come from `viewTitle()` in `src/home.ts`, which also honours the pack's `tiles` strings.
* The mock game serves an Italian sample (`mock/fixtures.ts`, `stringsIt`).

## Adding a view

0. Wrap every user visible string in `t()` (see Languages).
1. Create `src/views/<name>.tsx` exporting a component that takes the
   `GameData` (or fetches what it needs through `src/api.ts`).
2. For a built-in game view: add it to `BUILTIN_VIEWS` and `viewTitle` in
   `src/home.ts` (so tiles can point at it), render it in `GameView`, and add a
   built-in tile icon in `src/views/gamehome.tsx`. `viewAvailable` drops views
   without data (the map tile and view disappear when the pack has no maps).
   Anything a game names or tunes is a page type instead (next point), so the
   module stays free of any one game's words.
2a. For a new page type: add its type to `src/types.ts` and `server/src/pages.ts`
   (validation and `pagesForVariant`), its translations to `localizePage` in
   `src/packstrings.ts`, its variant filter to `src/variant.ts`, render it by
   `page.type` in `GameView`, and give it a tile icon in `PAGE_ICON`.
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

## Variants

`src/variant.ts` (`applyVariant`) runs on every game load: it drops catalogue
entries, `maps[]` entries, pages and what they hold and markers whose `variants` do not include the
device's variant (`data.variant`, else `pack.default_variant`), as the server
already did (spec §4.1). Fetched `markers_src` lists are filtered when loaded.

## Pages

Pack pages (spec 4.3) are routed at `/games/:id/<page id>`; `GameView` picks the
view by `page.type`, `src/pages.ts` looks pages up, titles them (a `tiles.<id>`
string wins) and builds the links to their entries (`linkHref`). Every page owns its data and text; the
module only knows the four mechanisms below. A page without content (no entries
or characters) has no tile and its route falls back to the home.

**Checklist** (`src/views/checklist.tsx`): a check circle per entry, done once
every reward flag is set, filter chips All, Left, Partial and Done, a Map chip
from the entry's markers, and with spoilers on the rewards (icon, name, a link
when the reward has a `link`, the `instead` line, the earning milestones linked
to `/goals?focus=`) and the check coloured by standing: green when a held
milestone earns the best reward still open, amber for any other, red for none
(legend under the chips). `?focus=<id>` scrolls to and flashes an entry.

**Items** (`src/views/items.tsx`, logic in `src/items.ts`): one tab per group
with a done count ("Weapons 12/135"), filter chips All, Left and Done and, when
the group names several characters, a Character select built from `owners`. An
entry is **held** (in `inventory.items` or worn), **seen** (in
`inventory_seen`), **none**, or **unknown** while the game reports no
inventory, which never reads as missing. Expanding a row shows its sources,
spoilers or once held: the kind through the page's `kinds`, a Map chip per
marker (`map?map=<id>&at=<x>,<y>`), a chip to a linked page entry titled by that
page, and "Already collected" once the source flag is set. `?focus=` opens the
item's group and row, `?owner=` the Character filter.

**Album** (`src/views/album.tsx`, logic in `src/album.ts`): `state.album` in
album order as a grid of prints, each with the page's fields that the entry has
and whose `show_when` holds (percent, a named label with its icon, or a number).
The page's `image.effects` draw on the picture from a field (a coloured veil at
that opacity, desaturation, blur) and ease over `transition_s` seconds through
CSS transitions on elements keyed by the entry key, so a slowly changing value
reads as continuous; the first draw and any jump over 0.1 show at once
(`useSnap`), and `prefers-reduced-motion` turns easing off. Without a picture
the print is blank with the page's `pending_label`. The lightbox draws the same
effects and offers saving only while `save_when` holds. The mock game
(`npm run dev:mock`) has prints fading in, one over two minutes and one
without a picture.

A milestone may carry a pack relative `image`, shown below its entry on the goals view while Spoilers is on.

**Roster** (`src/views/roster.tsx`, logic in `src/roster.ts`): every character
of the page, so it works with the game closed. The last answer to the page's
`request` is kept per game and request in `localStorage` (`roster:<game>:<request>`);
characters missing from it are greyed ("Not with you now"), and with nothing
cached nobody is greyed. With the game online `useRosterAsk`
(`src/rosterask.ts`) asks on the `startPolling` cadence of the other screens and
merges level, `exp` and the gauges' numbers over the roster; the overview panel
shares the hook. Without characters the page is the live panel alone.

`/games/:id/<roster>/<character>` is the detail page: big portrait, the gauges,
and with a `levels` table the level curve (`views/levelgraph.tsx`, `src/levels.ts`)
with the current experience marked and every ability at its level, drawn in its
kind's shape and colour (icon inside when the pack has one; name, kind and fields
on hover, focus or tap, each a keyboard reachable button). Abilities at or below
the level count as learned. With an `items` page, every entry whose `owners`
include the character is listed with the items view's mark, a count "n of m"
linking to `?owner=<English name>` and a row link to `?focus=<id>`.

Characters met so far are kept per game in `localStorage` (`src/known.ts`, key
`known:<game>`): every answered member and every character whose `joined`
milestone is done. With spoilers off the others are hidden from the roster and
character pages, from stats with `character` (spec 8.2) and from item owners;
items only hidden characters use stay as an unnamed row, like a secret trophy,
until held. A met character not with the player is greyed on all three. With
spoilers on everyone counts as met. Character names stay English in the data and
are translated with `pt()` where shown; the English name is the filter key.

## Creations and the Showcase

The client side of spec 3.6a. `src/api.ts` has one method per route: `creations`, `createCreation`,
`updateCreation`, `publishCreation`, `copyCreation`, `sharePhoto`, `deleteCreation` (owner routes, session
needed) and `showcase`, `showcaseTags`, `showcaseItem`, `vote` (public reads; votes need a session). Pictures go
as `{ mime, data }` (base64), `null` removes one; `dataUrlToImage` (`src/creations.ts`) turns the
`data:image/…;base64,…` URL of a canvas into that argument, and takes only webp, jpeg and png, what the server
takes. `MAX_TAGS` and `TAG_RE` are the server's tag rules. The types are `ShowcaseInfo` (the pack's `showcase`),
`Creation` (one item, see 3.6a) and `CreationList`.

The dev mock (`mock/creations.ts`) keeps creations in memory for every route, so `npm run dev:mock` shows the
Showcase with a few entries from other players. `tests/creations-mock.test.ts` checks its rules, and
`tests/creations.test.ts` the helpers.

## Extensions

What only one game needs (its own lists, calculators, models) is not part of this
module. `RCOMP_EXT_DIR=/path/to/app` builds a folder of the game's companion repo
in: its `index.ts` or `index.tsx` default exports an `Extension` (`src/ext.ts`).

```tsx
import type { Extension } from "rcomp/ext";
import { Monsters } from "./monsters";

export default { pages: { monsters: Monsters } } satisfies Extension;
```

* `pages` maps a `component` name to the component of every pack page
  `{ "type": "custom", "component": "monsters", "data": {...} }` (spec 4.3). It
  gets `PageProps`: the game data, the page, the URL segment after it (`sub`), the
  query, the spoiler setting, and `user` (the signed-in player, or the guest user when browsing: `isGuest` from
  `src/guest.ts` tells). Use `lazy` imports for heavy ones.
* `preload` loads what a page needs while the page before it is still on screen: a move in the app
  waits for it (8 s at most) under the loading bar. What it loads must be kept where the page looks
  (`prime` in `rcomp/api` for a reply of `api`). `track` (`rcomp/progress`) runs the bar for any other
  loading, as `Spinner` does while it is up.
* `useNewViews`, a hook called on the game's home, names pages with something new that no goal tells: their
  tiles get the dot. `seenEntries` and `useKeepEntries` (`rcomp/seen`) keep what a page has shown.
* `subTitle` names a detail screen in the top bar; `unpaired` is drawn in the settings while no
  game is paired (a save file opened in the browser), `goalsTop` at the top of the Goals page, `mapInfo` under the open map. `mapInfo` may colour parts of the map (`shade`, SVG paths in map pixels; in the
  overview's units for a `world` map, whose overview is what they are drawn on; with `line`, a line or
  dots of that many screen pixels at any zoom) and
  gets the id a link asked for (`focus`).
* `rcomp/<file>` is this module's `src/<file>`: `useBlob` (`rcomp/blobs`) reads a
  document the game reported, `useRelay` (`rcomp/relay`) one the server only passes on
  (spec 4.4a; this browser keeps the last copy), `pt` and `useLang` translate, `packUrl` finds pack
  files, `rcomp/ui` has the shared parts.
* Maps that a page makes itself (the floors of a generated dungeon) go in the maps page's viewer, with its menu, markers,
  3D view and Find me: `<MapsTab data params gameId spoilers online own />` (`rcomp/views/maps`). `data` is the game's with
  these maps as its pack's and the player's location on them; `own` (`OwnMaps`) names the query parameter of the open map
  and gives each map's picture and, for a `model` that is no file, its mesh (`loadModel` in `rcomp/views/scene` reads one); its `leads` names what is outside them, for a marker's `dest`.
  A marker's `glyph` is a letter or two shown in place of its kind's icon.
* The folder may have its own `package.json`; the Docker build installs it
  (`EXT_DIR` build argument). `preact` always resolves to this module's copy.

## A save without an account

A guest can open blobs (4.4) in the browser: `setLocalBlobs(gameId, { save: bytes })`
from `rcomp/local`. The pack's `read` rules run in the browser, so goals, stats,
flags and every custom page work as for a paired game. The bytes stay in this
browser's storage and are never uploaded. What file to take and how to check it is
up to the extension.
