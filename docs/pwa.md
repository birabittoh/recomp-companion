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
`/games/:id` (home), `/games/:id/<view>` (`/games/:id/party/<character>` is a character page; `overview`, `timeline`, `goals`, `stats`, `trophies`, `photos`, `map`, `community`, `party`, `challenges`, `equipment`, `album`; the older `milestones`, `achievements`, `shots`, `maps` still work), `/pair`, `/settings`), so the server must answer unknown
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
`party` and `screenshot` requests after about 1.5 s; log in as `empty` (dev
login `?name=empty`) to see the "not enough players" state. State is in memory and resets on restart.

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

## Game home

`/games/:id` is a tile launcher in the style of a console companion app,
driven by the pack's `home` block (spec section 4): a full-bleed `background`
(darkened and lightly blurred), a centred `logo`, and a 3 column grid of
square framed `tiles`. Every field is optional:

| missing | fallback |
| --- | --- |
| `background` | gradient from the pack theme |
| `logo` | the title in the display font |
| `tile_frame.<style>` | a CSS drawn frame (gold border, inner shadow, corner ornaments), parchment for `light`, dark for `dark` |
| tile `icon` | built-in SVG icon for the view |
| `tiles` | defaults from the views that have data (overview, goals, stats, trophies if any, photos, map if any, community, settings) |

Frame images are painted with `border-image` (slice 64, filled centre, corner
width `--corner` in `styles.css`), so a full tile image or a frame with a
transparent centre both work. Tile `view` values: `overview`, `goals`, `stats`,
`trophies`, `photos`, `map`, `community`, `party`, `timeline`, `settings`; `goals` accepts
`params.category`. The header has a "Games" button (hidden for single game
brands) and a kebab menu (settings, devices, log out). Each view shows a back
arrow to the home. The server rewrites `home` paths to absolute `/packs/<id>/`
URLs; `mock/` generates placeholder art.

## Daily progress and saving images

The `timeline` view (tile title "Daily progress") has a Timeline tab (vertical
ornament line, diamond markers, time, title, the attached auto screenshot) and
a Data tab (one card per stat with a big delta such as "+65 minutes", an
expandable breakdown list with a group toggle, and a "To the next medal"
progress bar from `tier`). The Data tab hides the scenario, chapter, Encore count and level stats and the album count (`photos_taken` is the cumulative total, so its daily delta is the photos taken that day). The header shows the day in the browser locale
(calendar days are never shifted by the time zone), a "last updated" line, a
refresh button (pull down also works) and a day picker (arrows plus a list
from `/days`). `?date=YYYY-MM-DD&tab=data` deep links. Cards use the pack
colours; the ornate look is CSS only, so it follows whatever theme the pack
sets.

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
  `screenshot_variants`, default `full`), the optional Party panel (`party`; shown only if the game
  answers, and a refusal is remembered for 5 minutes). Members are `{id, name?,
  level, hp, hp_max, exp}`; the portrait is the pack file `assets/portraits/<id>.webp`
  (no schema field) and is hidden when missing. Add a new request type
  by calling `ask` from a view.
* A shot with `ui_url` shows its UI layer stacked over the base image, in the
  gallery and in the lightbox, which adds a Show UI / Hide UI toggle next to
  the save button. Saving with the UI shown composites the two on a canvas at
  the base image's size (the layer is straight alpha, so plain `drawImage`
  source over), saved as JPEG; with it hidden, or if that fails, the base image
  is saved as before. The timeline lightbox does the same for event shots.
* Screenshots tagged `variant: "no_ui"` carry a "No UI" badge. Screenshot URLs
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
| `community` | `false` hides the "Share my stats anonymously" preference |

A branded build derives its base palette from these colours (background,
accent, text and surface from the background's brightness; primary is
`theme_color` unless it is too close to the background, then the accent) and
uses it regardless of `prefers-color-scheme`. Unbranded builds follow the
system scheme. A game's pack theme still overrides it while a game is open.

`icons/` may contain `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`
(full bleed, art inside the central 80%) and `apple-touch-icon.png` (180). Any
missing one is generated from the brand colours. Without `RCOMP_BRAND_DIR` the
neutral "Recomp Companion" brand is used.

## Maps

`src/views/maps.tsx`. Up to 6 maps show as chips; with 7 or more a button
opens a searchable sheet grouped by `group`. The default map is the one in
`state.location.map_id`, else the first. When `pack.overview` is set, zooming out
past the fit scale (pinch, wheel or the minus button) opens the world overview
(`views/mapoverview.tsx`): every map as a thumbnail, links between them, region
labels that fade as you zoom in, the current map and the player's map outlined and
the pin when live. It frames the map you left at its size and place; a tap on a
thumbnail opens that map, the back button returns to the current one. Pan and zoom
come from `src/panzoom.ts`, shared with the map. `markers_src` files load lazily
and are cached per page. Marker `kind`s get a coloured icon and a filter
chip with a count (hidden kinds persist in `localStorage`); a passage card
with `dest` has a "Go to" button that switches map and frames the passage
leading back. The player pin uses the map's `transform` when present. With a
`heading` it is a triangle pointing the way the player faces (pixel direction
`(sx*sin h, sz*cos h)`, see `src/pin.ts`), otherwise a dot. When the location
changes on the same map the pin glides (and turns the short way round) from the
old spot over the time since the previous update; the first show and a map change
do not animate. The locate button centres on the player and follows each update
until a pan, pinch, wheel or double click zoom turns it off (the button is
highlighted while it is on, and `?locate=1` starts with it on). The button shows
on every map while the player is on a map of the pack: from another map it opens
the player's map already following; it is hidden when there is no location or the
map is not in the pack. If the player
moves to another map of the pack, the view switches with them when it was on
their previous map or following; a map picked by hand is left alone. Field
definitions are in spec.md, pack format. The mock serves forte, forte_inn,
tide_keep, tide_vault and ember_gate to exercise all of it (`npm run dev:mock`);
the mock player walks a circle in Forte Village with a heading.

A link may carry `at=<x>,<y>` (pack pixels, parsed by `parseAt` in
`src/viewport.ts`): the map frames those exact pixels and opens the card of the
marker within 2 px, when there is one. The equipment list uses it, since a
marker there has no `focus` id.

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
and the current and player outlines use the drawn member. The mock has `forte` (Day) and
`forte_night` (Night).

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
2. For a game view: add it to `VIEW_ROUTE` and `VIEW_TITLE` in `src/home.ts`
   (so tiles can point at it), render it in `GameView`, and add a built-in tile
   icon in `src/views/gamehome.tsx`. Views that depend on pack content can be
   filtered (the map tile and view disappear when the pack has no maps).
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
entries, `maps[]` entries and markers whose `variants` do not include the
device's variant (`data.variant`, else `pack.default_variant`), as the server
already did (spec §4.1). Fetched `markers_src` lists are filtered when loaded.

## Equipment

`/games/:id/equipment` lists `pack.equipment` (spec 4.4) as one tab per group with
a done count ("Weapons 12/135"), filter chips All, Left and Done and, when the
group names several characters, a Character select built from `owners`.
`src/equipment.ts` holds the logic: an entry is **held** (in
`state.inventory` or worn, bright tick), **seen** (in `state.inventory_seen`
only, dim tick), **none** (empty circle) or **unknown** (dashed grey, when the
game reports no inventory, never "not held"). Done means held or seen; unknown
counts as left. A row shows its icon, name, a count above one and its owners.
Tapping it expands its sources: a kind label, the title, "Already collected"
when the source's flag is set, one Map chip per marker
(`map?map=<id>&at=<x>,<y>`) and, for a session reward, a Challenges chip. With
spoilers off an undone row does not show its sources. Source titles, item names
and owners are translated through the pack's `text` strings. The view and its
tile are hidden when the pack has no entries.

## Challenges

`/games/:id/challenges` lists `pack.challenges` (spec 4.3): a check circle per
entry, coloured green, yellow or red by the items the loaded save holds (from the `held`
flags; only with spoilers on, which also show the legend), a done tick once every reward flag is set and a Map chip that opens the
entry's marker with `?focus=`. Filter chips split entries into Left (no reward
flag set), Partial (some) and Done (all). With spoilers on, each reward shows its tick, its
name and the items that earn it, greyed when not held. The view and its tile are
hidden when the pack has no entries.

Navigation: the top bar back button goes back one history entry when the app has
one (the router counts in app entries in `history.state.depth`), and to the
parent page otherwise. `?focus=<id>` on `/goals` and `/equipment` scrolls to
that milestone or item and flashes it; on `/equipment` it also opens the item.
Score piece numbers and equipment rewards in Challenges link there.

## Album

`/games/:id/album` (`src/views/album.tsx`, logic in `src/album.ts`; also a tab of the screenshots view when the pack sets `album.in_photos`) shows the
in-game photo album: `state.album` in album order as a grid of prints (white
border, slight shadow and tilt, the pack theme for the rest), each with the score
as a percent and the grade: the pack's `album.grades` name with its icon, or one
to three stars by rank when the pack does not name the tier. The tile and the view
exist when the pack has an `album` block or the game reported photographs; the
tile title is `pack.album.title` (a `tiles.album` string wins), else a translated
"Album", and the icon is a built-in print. An empty album reads "No photos yet".

A milestone may carry a pack relative `image`, shown below its entry on the goals view while Spoilers is on.

Development: every photograph has a white veil on top whose opacity is `develop`
(1 all white, 0 clear), like the game's own album fading the picture in at full
colour. It changes
through a 15 s linear CSS transition (the sync interval), so a live update reads as
continuous developing; the elements are keyed by photo key so the transition
survives a refresh. Only small steps ease: the first draw and any jump over 0.1
(a cached value replaced, another save) show the value at once (`useSnap`).
`prefers-reduced-motion` turns it off. While the picture is not
uploaded yet the print is white paper with a quiet "Developing" caption. The view
updates with the game poll (3 s while the game is online), like every other view.

Tapping a print opens the lightbox with the same veil. Saving is offered only once
the photograph is fully developed, because the stored image is the finished one and
saving would show it early; the veil itself is cosmetic. The mock game
(`npm run dev:mock`) has five photographs at different stages, one of which
develops over two minutes and one without a picture.

## Party

`/games/:id/party` (`src/views/party.tsx`) lists every character of `pack.party`
(spec 4.5), so it works with the game closed. The last `party` answer is kept per game in
`localStorage` (`cache.ts`, key `party:<game>`); characters missing from it are
greyed and say "Not in the party", and with nothing cached nobody is greyed. With the game online
`usePartyAsk` (`src/partyask.ts`) asks live on the `startPolling` cadence of the other screens (no refresh button) and merges level, hp and `exp`
over the roster; the "party support" memory in `party.ts` is unchanged and the
overview Party panel shares the same hook. A pack without `party` keeps the old
panel. Pending or failed asks never hide the roster.

`/games/:id/party/<character>` is the detail page: big portrait, the experience
graph (`views/expgraph.tsx`, curve from `src/exp.ts`) with the current EXP marked
(live, else the cached answer, none when unknown), the level and EXP to the next one,
and every ability at the level it unlocks (circle for light, diamond for dark, icon
inside when the pack has one; name on hover, focus or tap, each is a keyboard
reachable button). Abilities at or below the character's level count as learned.
The wearable list is every equipment entry whose `owners` (already resolved for the
release by `applyVariant`) include the character, each with the Equipment view's
held, seen or not held mark (`heldIds` and `possession`), the item icon (an empty
frame for costumes), a count "n of m" linking to `/equipment?owner=<English name>`,
and a row link to `/equipment?focus=<id>`. The Equipment view reads `?owner=` into its
character filter.

Characters met so far are kept per game in `localStorage` (`src/known.ts`, key
`known:<game>`): every member of a party answer and every character whose `joined`
milestone (spec 4.5) is done. With spoilers off the others are hidden from the Party
list and character pages, from stats with `character` (spec 8.2), and from equipment
owners; gear only hidden characters can wear stays as an unnamed row, like a secret
trophy, until it is held. A met character out of the party is greyed on all three. With spoilers on everyone counts as met.

Character names stay English in the data and are translated with `pt()` where shown
(roster, detail, Equipment owners and filter); the English name is the filter key.
