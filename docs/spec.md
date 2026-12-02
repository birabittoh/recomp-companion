# recomp-companion: design spec (v1)

A self-hosted companion for any game port. The game reports progression,
stats, achievements, location and screenshots; a server stores them per
Discord user; a PWA shows the player what they have done and what is left,
without opening the game.

```
game process                       server (Node, one process)          phone
+---------------------+  POST JSON +---------------------------+ HTTPS +-----+
| host integration    |----------->| /api/v1/device/*          |<------| PWA |
|  (adapter / mod)    |            | /api/v1/* (cookie session)|       +-----+
| librcomp (C11)      |            | SQLite + blob store (S3/fs)|
+---------------------+            | game packs (static JSON)  |
                                   +---------------------------+
```

Repository layout:

```
client/     C11 library "rcomp": public C ABI, worker thread, JPEG, QR
adapters/rexglue/  optional C++ glue for ReXGlue SDK hosts
server/     Node >= 22 TypeScript server (node:sqlite, no native deps)
pwa/        generic PWA (Vite + Preact + TS), skinned by a game pack
packs/example/  example game pack
docs/       this spec, protocol.md, integration guides
```

## 1. Concepts

* **game_id**: stable lowercase slug (`eternalsonata`, `dq9`, `nocturne`).
* **Game pack**: static `pack.json` + assets served by the server under
  `/packs/<game_id>/`. Holds the full catalogue (so the PWA can show what is
  *left*), the theme, and maps. Optional: a game can run with no pack, using
  only runtime definitions.
* **Runtime definitions**: the game (or its mods) can define milestones,
  stats, achievements and categories at run time. They are sent on sync and
  merged into the catalogue (`source: "runtime"`). Pack entries win on display
  fields; runtime-only entries are appended.
* **Milestone**: something done or not done, optionally with a counter
  (`progress`/`total`, e.g. "Score Pieces 12/48"). May be `secret` (title
  hidden in the PWA until done). May point at a map marker.
* **Stat**: a number with a unit: `count`, `seconds`, `currency`, `percent`,
  `distance`, `raw`. Shown, not judged.
* **Achievement**: native platform achievements (e.g. Xbox 360) plus
  mod-added ones. `id` is a string (stringify numeric ids).
* **Location**: optional `{map_id, x, y, heading?, label}` in map pixel space,
  shown as a "you are here" pin. An empty `map_id` is a label-only location.
  When the map has a `transform`, `x`/`y` are world coordinates instead (see
  §4). `heading` is optional, a finite number in radians: the facing as the
  direction vector `(sin h, cos h)` in the location's own `(x, y)` space (so
  Eternal Sonata sends its yaw as is). With a heading the pin is an arrow; a
  location without one is a dot. The server rejects a non finite heading with
  400 and drops it for label-only locations.
* **Actors**: optional `location.actors: [{id, x, y, heading?, kind?, label?}]`,
  other moving things on the same map in the location's own `(x, y)` space and
  with the same heading rule (the game sends enemies with `kind: "enemy"` and NPCs with `kind: "npc"`).
  `id` is a string of 1 to 32 chars, unique per actor and stable while it
  exists; `kind` is cut to 16 chars, `label` to 64. At most 96 entries are
  kept (the rest are dropped); a non finite number, a missing id or a wrong
  type is a 400. Absent means the game does not report actors; `[]` means none
  on this map. They travel with every location, in the live stream and in the
  sync, are stored with it and fanned out over the WebSocket, and a label-only
  location drops them.
* **Flags**: optional `state.flags: {first, bits}`, a base64 bitset of game
  flags: bit i (least significant first within each byte) is flag `first + i`.
  Generic: the game picks the range. `first` is an integer from 0 to 1000000,
  `bits` at most 4096 bytes decoded (413 past that, 400 for a bad shape or
  invalid base64). Newest device wins, `null` removes it. A pack marker with a
  `flag` is "opened" when that bit is set; a flag outside the range is unknown.
* **Inventory** (ABI minor 8): optional `state.inventory: {items, worn}`, what
  the loaded save holds. `items` maps an item id to the count held loose
  (1 to 2^31, an entry below 1 is dropped); `worn` maps a holder id (a
  character) to its slot list in order, `""` or `"0"` being an empty slot.
  Every id matches `^[a-z0-9_.:-]{1,64}$` (Eternal Sonata uses decimal item
  ids), so other games can use names. At most 2048 `items`, 64 holders and 16
  slots each, else 413; a bad shape or id is a 400. It follows the loaded
  save, so it is replaced wholesale: newest device wins, `null` removes it,
  absent keeps it. It goes with the normal sync only, never in the live
  stream or a ping, and only when it changed. The server also keeps
  `inventory_seen`, a sticky per user and game map of every id ever reported in
  `items` or `worn` (`"0"` and `""` excluded) to the time it was first seen. It
  is never lowered, not by a `null`, a full sync or an older save, and it merges
  across devices like milestones. At most 8192 ids are kept.
* **Album** (ABI minor 9): optional `state.album`, an in-game photo album as an
  array in display order of `{key, score, grade, develop, taken_at}`. `key` is the
  host's stable id of the photograph (`^[a-z0-9_.:-]{1,64}$`, unique in the
  array), `score` 0 to 1 (shown as a percent), `grade` a small tier (0 best,
  named by the pack, 4.6), `develop` 0 to 1 where 1 is completely undeveloped
  (white) and 0 fully developed, `taken_at` Unix seconds or 0. At most 64
  entries (413 past that); a bad shape, key or number is a 400, `score` and
  `develop` are clamped to 0..1 and `grade` to 0..99, a repeated key keeps its
  first entry. It is replaced as a whole: newest device wins, `null` removes
  it, absent keeps it. Sync only, never in the live stream, and only when it
  changed. The pictures travel apart (3.4a).
* **Screenshot**: kind `manual` (user pressed the bind) or `auto` (taken on
  an achievement or milestone). Tiny JPEG, see §5.

## 2. Pairing (QR)

1. Game: `POST /api/v1/device/pair/start` → server returns `pair_code`
   (8 chars Crockford base32, shown as `XXXX-XXXX`), `pair_secret` (random 32
   bytes hex, kept by the game only), `pair_url`
   (`<public_url>/pair?code=XXXXXXXX`), `expires_in` (600 s), `poll_interval`
   (3 s).
2. Game shows the URL as a QR code plus the code in text. On Android (game
   and browser on the same device) it offers to open the link instead.
3. Phone opens the URL → PWA → Discord login if needed → "Pair <device name>
   (<game title>)?" → `POST /api/v1/pair/claim {pair_code}`.
4. Game polls `POST /api/v1/device/pair/poll {pair_code, pair_secret}` until
   `status` is `claimed` (gets `device_token`, `user`) or `expired`.
5. `device_token` (random 32 bytes, base64url) is stored by the client in
   `<data_dir>/companion.json`. Server stores only its SHA-256.

A device belongs to one user and one game. Unpair from either side:
`POST /api/v1/device/unpair` or `DELETE /api/v1/devices/:id`. A revoked token
gets `401 {"error":"unpaired"}` and the client drops it.

## 3. Wire protocol

All device endpoints are `POST`, JSON in and out, `Content-Type:
application/json`. The token travels in the body as `device_token` (also
accepted as `Authorization: Bearer`), so hosts whose HTTP helper cannot set
headers still work. Every response has `"ok": true` or
`"ok": false, "error": "<code>"`. HTTP status mirrors it (400/401/403/404/
409/413/429/503).

### 3.1 `POST /api/v1/device/pair/start`
```json
{ "game_id": "eternalsonata", "game_version": "1.2.0", "platform": "win-amd64",
  "device_name": "DESKTOP-ABC", "client_version": "1.0.0" }
```
→ `{ ok, pair_code, pair_secret, pair_url, expires_in, poll_interval }`

### 3.2 `POST /api/v1/device/pair/poll`
`{ pair_code, pair_secret }` →
`{ ok, status: "pending"|"claimed"|"expired", device_token?, user?: {id, name, avatar_url} }`.
The token is returned exactly once; the pair record is deleted after.

### 3.3 `POST /api/v1/device/sync`
```json
{
  "device_token": "...",
  "game_id": "eternalsonata",
  "game_version": "1.2.0",
  "full": true,
  "definitions": {
    "categories":   [{ "id": "story", "title": "Story", "order": 0 }],
    "milestones":   [{ "id": "ch1_clear", "title": "...", "description": "...",
                       "category": "story", "total": 0, "secret": false, "order": 10 }],
    "stats":        [{ "id": "play_time", "title": "Play time", "unit": "seconds",
                       "category": "general", "order": 0 }],
    "achievements": [{ "id": "1", "title": "...", "description": "...",
                       "gamerscore": 10, "secret": false }]
  },
  "state": {
    "milestones":   { "ch1_clear": { "done": true, "progress": 0, "at": 1764400000 } },
    "stats":        { "play_time": 12345 },
    "achievements": { "1": { "unlocked": true, "at": 1764400000 } },
    "location":     { "map_id": "world", "x": 512, "y": 300, "heading": 1.57, "label": "Forte Village",
                      "actors": [{ "id": "41", "x": 520, "y": 310, "heading": 0.3, "kind": "enemy" }] },
    "flags":        { "first": 512, "bits": "KA==" },
    "inventory":    { "items": { "1": 1, "209": 4 }, "worn": { "allegretto": ["5", "162", "0", "0"] } },
    "session":      { "playing": true, "label": "Chapter 2", "variant": "ps3" }
  }
}
```
* `full: true` replaces the device's state for this game; `false` merges
  (only changed keys present). The client sends `full` on first sync after
  start and after every reconnect; deltas otherwise.
* `definitions` is optional; the client sends it on `full` syncs only.
* Times are Unix seconds (UTC). Unknown fields are ignored.
* Limits (server-enforced, 413 on breach): body ≤ 512 KiB; ≤ 2000
  milestones, ≤ 500 stats, ≤ 500 achievements, ids `^[a-z0-9_.:-]{1,64}$`,
  titles ≤ 128 chars, descriptions ≤ 512 chars.

→ `{ ok, next_sync_in: 15, screenshots: { auto_left, manual_left, max_bytes, max_dim, max_ui_bytes }, album?: { missing: ["key", ...] } }`

`album.missing` lists the keys of the device's current album that have no stored picture, in album order, limited to the first `RCOMP_ALBUM_MAX_IMAGES` entries; it is omitted when empty.

State is stored per (user, game). Multiple devices of the same user merge:
milestones/achievements OR together (done wins, `at` = earliest), stats take
the value from the most recently synced device.

### 3.4 `POST /api/v1/device/screenshot`
```json
{ "device_token": "...", "kind": "auto", "trigger": "achievement:12",
  "caption": "Unlocked: Prelude", "taken_at": 1764400000,
  "mime": "image/jpeg", "width": 960, "height": 540, "data": "<base64>",
  "ui_mime": "image/png", "ui_data": "<base64>" }
```
→ `{ ok, id, evicted: ["<id>", ...] }`. Validation in §5.

`ui_mime` and `ui_data` are optional (ABI minor 7): the UI the game drew,
alone over transparency, as a straight alpha PNG of exactly `width` x
`height`. `data` is then the game image without that UI. The two are one shot:
one id, one row in lists and quotas. Displayed and composited with ordinary
source over (`ui.rgb * ui.a + game.rgb * (1 - ui.a)`). Servers that predate it
ignore the two fields and keep the base image.

### 3.4a `POST /api/v1/device/album_image`
```json
{ "device_token": "...", "key": "photo_1", "mime": "image/jpeg",
  "width": 640, "height": 480, "data": "<base64>" }
```
Reply `{ ok, id, evicted: ["<key>", ...] }`. The picture of one album entry, validated
like a screenshot (section 5: magic bytes against `mime`, header
dimensions equal to the declared ones and at most `RCOMP_SHOT_MAX_DIM`, size at
most `RCOMP_SHOT_MAX_BYTES`; 400 `bad_image`, `bad_dimensions`, `bad_mime`,
`bad_id`, 413 `too_large`). One picture per (user, game, key): a new upload for
the same key replaces the old one, with a new `id`. At most 12 uploads a minute
per device (429). The key does not have to be in the synced album yet.

### 3.5 `POST /api/v1/device/unpair`
`{ device_token }` → `{ ok }`.

### 3.6 Web API (PWA, cookie session `rcomp_sid`, HttpOnly, SameSite=Lax)
* `GET  /auth/discord/login?next=/path` → 302 to Discord (scope `identify`,
  `state` CSRF cookie). `GET /auth/discord/callback`. `POST /auth/logout`.
* `GET  /auth/dev/login?name=x` only when `RCOMP_DEV_LOGIN=1` (tests, local).
* `GET  /api/v1/me` → `{ ok, user: {id, name, avatar_url}, settings: { spoilers } }`
  or 401. `PATCH /api/v1/me { settings }`. `DELETE /api/v1/me` deletes the
  account and every blob.
* `GET /api/v1/games/:game_id?spoilers=1` returns secret undone entries in
  full (still `secret: true`); without the param the stored preference
  applies.
* `GET  /api/v1/pair/:code` → device name/game title/platform for the
  confirmation screen. `POST /api/v1/pair/claim {pair_code}`.
* `GET  /api/v1/games` → `[{ game_id, title, icon, last_seen, percent,
  milestones_done, milestones_total, achievements_done, achievements_total }]`
* `GET  /api/v1/games/:game_id` → `{ pack (theme, maps), catalogue (merged
  categories/milestones/stats/achievements, secrets redacted unless done),
  state, summary }`
* `GET  /api/v1/games/:game_id/screenshots` → `[{ id, kind, caption,
  trigger, taken_at, width, height, bytes, url, has_ui, ui_url? }]` (url is a
  short-lived presigned S3 GET when `RCOMP_S3_PROXY=0`, otherwise the
  authenticated `/api/v1/screenshots/:id/raw`, which streams from the blob
  store; that is the default, so the S3 service can stay internal). `ui_url`,
  present when `has_ui`, is the UI layer by the same rule
  (`/api/v1/screenshots/:id/raw?layer=ui`); `bytes` counts both blobs.
* `DELETE /api/v1/screenshots/:id`
* `GET /api/v1/games/:game_id/album/:key/raw` streams the stored picture (cookie
  auth, 404 when there is none; `?download=1` adds `Content-Disposition`). The
  games reply carries `state.album` with an `image` URL on every entry that has a
  picture: `/api/v1/games/:game_id/album/<key>/raw?v=<id>`, where `<id>` is the
  stored picture's id. A request whose `v` equals the current id is immutable for
  a year; any other revalidates through the `ETag`, so a re-uploaded key gets a
  new URL. The pictures are always proxied, whatever `RCOMP_S3_PROXY` says. The
  games reply also carries `pack.album` (4.6).
* `GET  /api/v1/devices`, `DELETE /api/v1/devices/:id`
* `GET  /packs/<game_id>/...` static pack files; `GET /api/v1/config` →
  `{ discord_enabled, dev_login, public_url }`.

### 3.7 Presence and requests

* `POST /api/v1/device/ping` `{ device_token, playing?: bool, responses?: [...] }`
  → `{ ok, requests: [{ id, type, params }], live, next_ping_in }`. The client
  sends it every `next_ping_in` seconds (default 30; the server answers 3 while
  `live`), unless a sync already carried the same data. `sync` accepts
  `responses` and returns `requests`, `live` and `next_ping_in` too.
* `responses` is `[{ id, ok, data }]`, at most 10 per call, `data` any JSON
  value with the serialised `{ok, data}` at most 4 KiB (the client limits `data`
  to 4000 bytes and answers `{"error":"too_large"}` with `ok:false` otherwise).
  Responses stay queued until a call succeeds and are dropped after 90 s.
* Built-in request types answered by the client: `state` (state snapshot
  document, shrunk to stats, location and session when over the limit),
  `location` (`{location, session}`), `screenshot` (`params.variant`; answers
  `{shot_id}` after the upload, or `ok:false` with `error` one of `unpaired`,
  `rate_limited`, `busy`, `bad_variant`, `rejected`, `dropped`, `timeout`).
  Unknown types get `ok:false`, `{"error":"unsupported"}`. Hosts add types.
* Backoff: failed pings wait 15 s doubling to 5 min on their own counter; a 4xx
  other than 401 or 429 discards the responses it carried. 401 unpairs.
* The screenshot upload (3.4) may carry `"variant"` (`^[a-z0-9_-]{1,16}$`).
* Replies from ping and sync also carry `watching: bool`: a PWA socket is open
  for this game (or a viewer fetched it in the last 8 s). It tells the game
  whether to stream the live location below.

### 3.8 Live location

* `POST /api/v1/device/live` `{ device_token, map_id, x, y, heading?, label?, actors? }`
  stores the location like a sync `location` (same validation, `t` is the
  server time) and pushes it to the sockets. Reply `{ ok, watching }`. Limited
  to 20 requests per second per device (429). The client sends it at most 10
  times a second, one request at a time, only while `watching`, and stops when a
  reply says `watching: false` or a request fails (backoff 1, 2, 5, 10, 30 s,
  resumed by the next ping or sync that says `watching`). Sync keeps persisting
  the location as before.
* `GET /api/v1/games/:game_id/live` upgrades to a WebSocket. It needs the same
  session cookie as the REST API (401 otherwise, 404 for a game the user does
  not have) and an `Origin` equal to the public URL when the browser sends one
  (403). At most 8 sockets per user and game. Server to browser only; text
  frames, JSON: `{"type":"location","location":{map_id,x,y,heading?,label?,actors?,updated_at}}`,
  sent once on connect (`location` is `null` when unknown) and then for every
  live POST. The server pings every 25 s and drops a socket that does not
  answer. The PWA keeps polling `GET /games/:id` as the fallback, and a poll
  never replaces a socket location with an older `updated_at`.

## 4. Game pack format (`packs/<game_id>/pack.json`)

```json
{
  "schema": 1,
  "id": "eternalsonata",
  "title": "Eternal Sonata",
  "short_title": "Sonata",
  "icon": "icon-512.png",
  "theme": { "primary": "#3b4ea8", "accent": "#f3c969", "background": "#0f1226",
             "surface": "#1a1f3d", "text": "#eef0ff", "font": "Cormorant Garamond" },
  "categories":   [ { "id": "story", "title": "Story", "order": 0 } ],
  "milestones":   [ { "id": "...", "title": "...", "description": "...",
                      "category": "story", "total": 0, "secret": false, "order": 0,
                      "marker": { "map_id": "world", "x": 100, "y": 200 } } ],
  "stats":        [ { "id": "...", "title": "...", "unit": "count",
                      "category": "general", "order": 0 } ],
  "achievements": [ { "id": "1", "title": "...", "description": "...",
                      "gamerscore": 10, "secret": false, "icon": "ach/1.png" } ],
  "default_variant": "360",
  "screenshot_variants": ["full", "no_ui"],
  "home": {
    "background": "assets/home_bg.webp",
    "logo": "assets/logo.png",
    "tile_frame": { "light": "assets/frame_light.png", "dark": "assets/frame_dark.png" },
    "tiles": [ { "view": "goals", "title": "Story", "icon": "assets/icons/goals.png",
                 "style": "light", "params": { "category": "story" } } ]
  },
  "maps":         [ { "id": "world", "title": "World", "image": "maps/world.webp",
                      "width": 2048, "height": 2048, "markers": [] } ]
}
```
`home` describes the PWA's landing screen: a full-bleed background, a logo and
a grid of tiles. `tiles[].view` is one of `overview`, `goals`, `stats`,
`trophies`, `photos`, `map`, `community`, `party`, `settings`, `album` (4.6), `challenges` (§4.3),
`equipment` (§4.4);
`params.category` opens `goals` filtered to that category; a tile may carry
`variants` like a milestone (§4.1), so a PS3 only section has no tile on 360; `style` is `light`
or `dark`. Every `home` field is optional and the PWA falls back to the theme,
the title, a CSS frame, built-in icons and a default tile set. The server
rewrites `home` paths to absolute `/packs/<id>/...` URLs and drops any that
escape the pack folder. Paths are relative to the pack folder.

Map extras, all optional. `group` is the region name the PWA picker sections
maps by. `markers_src` is a pack relative JSON file holding a `Marker[]`,
fetched only when that map opens and merged with inline `markers`, so a pack
with hundreds of maps keeps `pack.json` small. `transform`
`{sx, ox, sz, oz}` means `state.location` x/y on that map are world (x, z)
and the pin sits at `px = sx*x + ox`, `py = sz*y + oz`; without it location
stays in pixels. A heading maps the same way: the pixel direction is
`(sx*sin h, sz*cos h)` with a transform, `(sin h, cos h)` without. Marker fields beyond `x`, `y`, `id`, `title`: `kind`
(`chest`, `npc`, `save`, `shop`, `interact`, `passage`, `enemy`; other values render
as a generic marker), `detail` (text in the marker card), `dest` (passages:
destination map id, the card offers a button to go there and frames the
passage leading back), `flag` (number: the game flag whose bit in `state.flags` says the chest or item is opened or collected), `flags` (numbers: done once every one is set, for an NPC with several rewards), `icon` (a pack relative image of what the marker holds, shown in its card and hidden with spoilers off), `challenge` (the id of a challenges entry, §4.3: `?focus=` frames it, and it stays on the map while live actors replace the other NPC markers), `object_id` (number: enemy markers, the game's object id, equal to the live actor id). Marker `x`/`y` are always
map pixels.

`alt` marks a map as one version of a place that other maps also show (a village by
day and by night, with the same walk mesh): `{ "group": "tnt04", "label": "Night",
"icon": "moon", "order": 2 }`. Maps whose `alt.group` is equal (after variant
filtering) are the same place. `group` is an id (`[A-Za-z0-9_-]{1,64}`); `label` is the
switch text (up to 40 characters), translated by exact English text like marker
titles (§4.2 `text`); `icon` is optional, a built-in name (`sun`, `moon`, `sunset`) or a
pack relative image; `order` sorts the switch ascending, ties by map id. Each member keeps its own
image, `transform` and markers. The PWA lists one picker row per group and
offers a switch between the members on the map; the validator rejects a bad
`alt` like any other map field.

`overview` (pack level, optional) lists world overview files: `[{ "variants"?, "src" }]`
with `src` pack relative (§4.1 variants). A variant may have several, each covering
its own maps (a dungeon apart from the world). The game reply carries `pack.overview`,
the `src` of every file for the effective variant (an array, possibly empty). The PWA
fetches them when the overview first opens and shows the one holding the current map,
with a switcher chip for the others (the file's optional `title`, and `icon`: `globe` or a map): `{ width, height, maps: [{ id,
x, y, w, h, thumb, k, ox, oy }], links: [{ a, b, kind, x1, y1, x2, y2 }] }`, all in
overview units. `x, y, w, h` is the pack relative `thumb` image's rectangle and tap
target; map pixel `(px, py)` sits at `(ox + k*px, oy + k*py)`, which places the player
pin. A `link` is `edge` (maps touching: solid line) or anything else, drawn as a dashed
door line with end dots. Optional `markers: [{ x, y, kind, title?, map?, flag?, dest? }]`
(overview units) draw like map markers, filtered by the same kind chips; `flag` ticks a chest. Ids missing from the variant's `maps` are skipped, titles and
region labels (the `group`s) come from `maps`.
Members of one `alt` group may share a rectangle (each with its own `k`, `ox`, `oy`);
only one is drawn: the player's, else the last one the viewer opened, else the
lowest `order`. Links and markers of the others are skipped.

A milestone may carry `markers: [{ map_id, x, y, detail?, variants? }]` besides
(or instead of) the single `marker`, for a goal that lives in several places or
elsewhere per release. `x`/`y` are pixels of the map entry the device variant
sees, `detail` is the card text (hidden by the map's Spoilers checkbox), and
`variants` filters like any other variant entry (server and PWA). The PWA's
`map?focus=<milestone id>` frames the first marker on the opened map.

Everything except `schema`, `id`,
`title` is optional. Maps can be extracted from a game (DQ9) or drawn by the
developer. Translations live in `strings/` (section 4.2).

### 4.1 Variants (releases of one game)

A game can ship in releases that differ in content (Eternal Sonata: `360` and
`ps3`). The device reports its release as `state.session.variant` (`[a-z0-9_-]`,
1 to 16 chars; `rcomp_set_variant`). It is stored with the session, so the newest
device wins, and the game reply carries it as top level `variant` (null when
unknown). Not to be confused with `screenshot_variants`, which are capture modes.

* `variants: ["ps3"]` may sit on a milestone, stat or achievement (pack or
  runtime definition), on a `maps[]` entry and on an individual marker. It is a
  non empty array of variant ids; absent means every variant.
* The effective variant is the reported one, else the pack's optional
  `default_variant`. With neither, every restricted entry is hidden.
* `GET /api/v1/games/:game_id` returns only matching milestones, stats,
  achievements, maps and inline markers, and `summary` (percent, totals) counts
  only those. The PWA applies the same filter again, and to markers fetched from
  `markers_src` files. `pack.default_variant` is in the reply for that.
* Hiding is display only: the server never rejects or drops state ids of a
  restricted entry, whatever the variant, and the game's `catalogue` reply is
  unfiltered.
* `party.characters[]` and their `magic[]` entries (§4.5) take `variants` too, and are filtered the same way.
* A map id may appear in several `maps[]` entries when their `variants` are
  disjoint (one image and marker set per release, for example). An entry without
  `variants` cannot share its id. Map lookups by id are made after filtering, so
  a `location.map_id` resolves to the entry of the effective variant.

### 4.2 Translations (`strings/`)

`pack.json` is written in English, the source language. Languages are `en`, `it`,
`fr`, `de`, `es`, `ja`. A pack folder may hold, per language, `strings/<lang>.json`
(authored, committed by the pack author) and `strings/<lang>.game.json`
(extracted from game data, optional). Both have the same shape, every key optional:

```json
{
  "catalogue": {
    "milestones":   { "<id>": { "title": "...", "description": "..." } },
    "achievements": { "<id>": { "title": "...", "description": "..." } },
    "stats":        { "<id>": { "title": "...", "unit": "..." } },
    "categories":   { "<id>": "<title>" },
    "tiles":        { "<view>": "<title>", "<view>:<category>": "<title>" },
    "maps":         { "<map id>": "<title>" },
    "groups":       { "<map group title in English>": "<title>" }
  },
  "text": { "<exact English source string>": "<translation>" }
}
```

* The server merges `<lang>.game.json` first and `<lang>.json` over it, per field,
  so authored text wins. A missing, unreadable or malformed file is logged as a
  warning and skipped; it never fails the pack. Unknown keys and non string values
  are dropped.
* `catalogue` translates by id. `tiles` keys are the home tile `view`; a `goals`
  tile with `params.category` is looked up as `goals:<category>` first. Tiles
  without a `title` take the PWA's own name for the view unless `tiles` has one.
  `stats.unit` only replaces a custom unit label; the standard units
  (`count`, `seconds`, `currency`, `percent`, `distance`, `raw`) drive number
  formatting and are never replaced.
* `text` is a lookup by exact English string for everything that has no id: map
  marker `title` and `detail`, `location.label`, live actor labels, session
  labels, breakdown label tables (`labels`), breakdown `groups` titles and
  untranslated category, tile, map and group titles.
* Anything not translated stays English. Redacted secrets (`"Secret"` stubs) are
  never translated by id, so a title cannot leak.
* The PWA's own interface strings are not part of a pack.

Delivery: `GET /api/v1/games/:id` lists the languages a pack has as
`pack.strings`, an object `{ "<lang>": "/api/v1/packs/<game_id>/strings/<lang>?v=<hash>" }`
(absent keys mean no file). The URL returns the merged strings (above shape) and
needs no login. `<hash>` is the first 12 hex chars of the SHA-256 of the merged
JSON; a request whose `v` equals the current hash is immutable for a year, any
other request revalidates through the `ETag`, so edits show up after a reload of
the packs despite the one hour cache of pack files.

### 4.3 Challenges

Optional `challenges`: things to do at a place whose rewards depend on which
items the player holds (Eternal Sonata's score piece sessions).

```json
"challenges": {
  "title": "Score piece sessions", "description": "...", "items_title": "Score Pieces",
  "held": { "score_piece_01": 2049 },
  "labels": { "score_piece_01": "1" },
  "entries": [ { "id": "session_01", "title": "Celebrity Marcato", "subtitle": "Baroque Castle",
                 "markers": [{ "map_id": "bqj16", "x": 596, "y": 292 }],
                 "rewards": [ { "title": "EZI String Phone", "flag": 1733, "tier": 1, "items": ["score_piece_01"] },
                              { "milestone": "score_piece_31", "instead": "Snowpuff Cookie", "flag": 1756,
                                "tier": 2, "items": ["score_piece_03"] } ] } ]
}
```

* Items are milestone ids; `held` maps each to the flag (in `state.flags`) that
  says the loaded save holds it now, which a latched milestone cannot say.
  `labels` is optional short text per item.
* A reward is named by `title` or by a `milestone`'s title, with an optional
  pack relative `icon`; `instead` is what is given when it cannot be. `flag` is set once it is collected, `tier` ranks
  the result that earns it (1 the best) and `items` are the items that earn it.
* An entry is done when every reward flag is set. Against the rewards not yet
  collected, the PWA colours an entry green when the player holds an item of
  their best tier, yellow when they hold any item that earns one, red
  otherwise, and no colour once all are collected. It shows rewards and items
  only with spoilers on, greying the items not held.
* `variants` may sit on an entry, a marker and a reward; the server returns
  the block for the effective variant as `pack.challenges`.

### 4.4 Equipment

Optional `equipment`: a collection list of things the player can hold, with
where each is found (Eternal Sonata's weapons, armor and accessories). An entry
is matched to `state.inventory` by its `id`.

```json
"equipment": {
  "title": "Equipment",
  "groups": [ { "id": "weapon", "title": "Weapons" }, { "id": "armor", "title": "Armor" },
              { "id": "accessory", "title": "Accessories" } ],
  "entries": [ { "id": "1", "title": "Hunting Knife", "group": "weapon", "icon": "assets/items/12.png",
                 "owners": ["Allegretto"], "order": 1,
                 "sources": [
                   { "kind": "start", "title": "Allegretto's starting gear" },
                   { "kind": "chest", "title": "Adagio Swamp: West Side", "flag": 1313,
                     "markers": [ { "map_id": "adg01", "x": 762, "y": 324 } ] },
                   { "kind": "session", "title": "Celebrity Marcato", "challenge": "session_01", "flag": 1733 } ] } ]
}
```

* `groups` are unique ids with a title; an entry names one. `owners` are the
  display names of the characters that can use it (`variant_owners` replaces them for a variant whose list differs), `order` sorts, `icon` is a
  pack relative image.
* A source has a `kind` (an id; the PWA knows `chest`, `hidden`, `unison`,
  `session`, `shop`, `give`, `drop` and `start`, and shows any other as its raw name), a
  `title`, an optional `flag` (the game flag set once that source was looted)
  and optional `markers` (`map_id`, `x`, `y` in map pixels, like §4.1). A
  `challenge` is the id of a challenges entry (§4.3), for a session reward.
* `variants` may sit on an entry, a source and a marker; the server returns
  the block for the effective variant as `pack.equipment`, and the PWA filters
  again.
* An entry is done once its id was ever held: in `state.inventory` now (held)
  or in `inventory_seen` (seen before). A game that reports no inventory leaves
  the entry unknown, which is not the same as not held.

### 4.5 Party

Optional `party`: every character of the release with the magic they learn, for
the Party screen. It lists the whole roster so the screen works with the game
closed; who is in the party now comes from the game's `party` answer.

```json
"party": {
  "title": "Party",
  "characters": [ { "id": "allegretto", "name": "Allegretto",
                    "portrait": "assets/portraits/allegretto.webp",
                    "portrait_big": "assets/portraits/allegretto_big.webp",
                    "variants": ["ps3"],
                    "magic": [ { "id": 1, "name": "Light Shot", "kind": "light", "level": 12,
                                 "echoes": 3, "icon": "assets/magic/1.png", "variants": ["ps3"] } ] } ]
}
```

* `id` is a unique id, the same one the game's party answer uses; `name` is the
  English display name. It also keys equipment `owners` (§4.4), so the two
  must spell a name alike. Names and magic names are English source text
  translated through `strings.text` (§4.2) when shown.
* `joined` is an optional milestone id, done once the character has joined; the
  PWA then counts them as met even without a party answer (spoilers).
* `portrait` and `portrait_big` are pack relative images (the big one falls back
  to `portrait`). Magic is in display order: `kind` is `light` or `dark`,
  `level` (1 to 99) is where the character learns it, `echoes` its cost,
  `icon` an optional pack relative image (the PWA draws a light or dark glyph
  without one).
* `variants` may sit on a character and on a magic entry; the server returns the
  block for the effective variant as `pack.party`, and the PWA filters again.
* The `party` answer's members are `{id, name?, level, hp, hp_max, exp}`, `exp`
  being the total EXP. EXP maps to a level by the game's curve (`pwa/src/exp.ts`):
  the first level costs 200; then `cost += inc; inc += step; step += 9` from
  `inc = 10`, `step = 45`, each cost truncated; level 99 and 99,999,999 EXP cap it.

### 4.6 Album

Optional `album`: the title and grade tiers of an in-game photo album (`state.album`,
section 1). The view and its home tile show when the pack has the
block or the game has reported photographs.

```json
"album": {
  "title": "Photo album",
  "in_photos": false,
  "grades": [ { "id": 0, "name": "Excellent", "icon": "assets/grades/0.png" },
              { "id": 1, "name": "Good" } ]
}
```

* `in_photos` (boolean, default false): show the album as a tab of the screenshots
  view and leave it out of the default tiles, instead of a tile of its own.
* `title` (up to 100 chars) names the tile and the view; the PWA falls back to a
  translated "Album".
* `grades` lists the tiers an entry's `grade` can take: `id` an integer from 0
  (best) to 99, unique; `name` required (up to 100 chars); `icon` an optional
  pack relative image. The server rewrites icons to absolute `/packs/<id>/...`
  URLs in `pack.album`. A grade the pack does not name shows as one to three
  stars by rank.
* `title` and grade names are translated through `strings.text` (4.2) by exact
  English text; a `tiles.album` string overrides the title.
* A bad `album` block rejects the pack like any other invalid field.

## 5. Screenshots: storage budget

Client side (defaults, overridable, and the server's `/sync` reply may lower
them):
* Downscale so the long edge is ≤ **960 px** (box filter, sRGB, alpha dropped).
* JPEG, start at quality 72, drop by 8 down to 40 until ≤ **120 KiB**; if still
  too large, halve the dimensions once more. 4:2:0 chroma.
* An optional UI layer is downscaled to the same size (coverage weighted, so
  transparent pixels do not darken edges) and follows the JPEG if that is
  halved; PNG, alpha kept, ≤ **200 KiB** or the layer is dropped.
* Queue ≤ 4 pending in memory, mirrored to `<data_dir>/spool/` (≤ 4 files) so
  shots taken offline upload later. A spool file is one JSON header line, the
  JPEG and, when the header has `"ui": <length>`, the PNG after it; both
  layers upload and drop together. Oldest pending `auto` dropped first.
* Manual shots: at most 1 per 5 s. Auto shots have no client gap; the host decides when.

Server side (env-configurable):
* Reject unless JPEG (or WebP) magic matches `mime`, decoded header
  dimensions ≤ 1280 px each side and match the declared ones, size ≤
  `RCOMP_SHOT_MAX_BYTES` (default 160 KiB).
* An optional UI layer must be a PNG (`ui_mime` `image/png`, magic and IHDR
  checked) of the same dimensions, size ≤ `RCOMP_SHOT_MAX_UI_BYTES` (default
  200 KiB; mostly transparent, so it compresses well). The client drops a
  layer over its budget and uploads the base alone. Stored as
  `<random>.ui.png` next to the base's `<random>.jpg`; deleting, evicting or
  sweeping a shot removes both, and a layer whose blob is missing is dropped
  from its row while the shot stays.
* Per user per game: keep at most `RCOMP_SHOT_MAX_AUTO` (default 12) auto and
  `RCOMP_SHOT_MAX_MANUAL` (default 12) manual. Inserting past the cap deletes
  the oldest of the same kind from the blob store in the same request. A shot
  with a UI layer counts once.
* Per user across all games: hard cap `RCOMP_SHOT_USER_BYTES` (default 8 MiB),
  counting both blobs of a shot; over it, evict oldest auto, then oldest manual.
* Rate: ≤ 6 uploads/min per device.
* Objects keyed `shots/<user_id>/<game_id>/<random>.jpg`, uploaded with
  `Cache-Control: private, max-age=31536000, immutable`. A startup sweeper
  deletes blobs without a DB row and rows without a blob.
* Unpairing does not delete shots; deleting the account deletes everything.

Album pictures (3.4a) are separate from the shot budget: small JPEGs stored as
`album/<user_id>/<game_id>/<random>.jpg`, one per key, at most
`RCOMP_ALBUM_MAX_IMAGES` (default 64, the length of the longest album) per user
per game and not counted in `RCOMP_SHOT_USER_BYTES`. Over the cap, pictures whose
key is not in the current album are evicted first, then the oldest. The client
downscales to the screenshot size limit (960 px) and keeps smaller images at
their size. The startup sweeper covers the `album/` prefix and deleting the
account deletes the pictures.

## 6. Client library C ABI (`client/include/rcomp/rcomp.h`)

Prefix `rcomp_`. All functions are thread-safe, never block on the network
(a worker thread does I/O), and are no-ops returning `RCOMP_ERR_STATE` before
`rcomp_init`. Strings are UTF-8 and copied.

```c
typedef struct rcomp_transport {
  /* Blocking POST of a JSON body; returns HTTP status (0 on transport error)
     and writes a malloc'd response body the library frees with free_body. */
  int  (*post_json)(void* user, const char* url, const char* body, size_t len,
                    char** out_body, size_t* out_len);
  void (*free_body)(void* user, char* body);
  void* user;
} rcomp_transport;

typedef struct rcomp_config {
  uint32_t struct_size;
  const char* server_url;    /* "https://companion.example.com" */
  const char* game_id;
  const char* game_version;
  const char* platform;      /* "win-amd64", "android-arm64", ... */
  const char* device_name;   /* NULL: hostname */
  const char* data_dir;      /* writable; token + spool live here */
  const rcomp_transport* transport; /* NULL: built-in (WinHTTP / libcurl) */
  void (*log)(void* user, int level, const char* msg);
  void* log_user;
  int shot_max_dim;          /* 0: 960 */
  int shot_max_bytes;        /* 0: 120 KiB */
} rcomp_config;

int  rcomp_init(const rcomp_config* cfg);
void rcomp_shutdown(void);             /* flushes one last delta sync */

/* pairing */
int  rcomp_pair_begin(void);
typedef struct rcomp_pair_info { int state; char code[16]; char url[512];
  char user_name[128]; int expires_in; } rcomp_pair_info;
int  rcomp_pair_get(rcomp_pair_info* out);  /* RCOMP_PAIR_NONE/PENDING/PAIRED/EXPIRED/ERROR */
int  rcomp_unpair(void);
int  rcomp_is_paired(void);

/* definitions (runtime catalogue) */
int rcomp_define_category(const char* id, const char* title, int order);
int rcomp_define_milestone(const char* id, const char* title, const char* desc,
                           const char* category, int total, int secret, int order);
int rcomp_define_stat(const char* id, const char* title, const char* unit,
                      const char* category, int order);
int rcomp_define_achievement(const char* id, const char* title, const char* desc,
                             int gamerscore, int secret);

/* state */
int rcomp_set_milestone(const char* id, int done, int progress);
int rcomp_set_stat_i64(const char* id, int64_t v);
int rcomp_set_stat_f64(const char* id, double v);
int rcomp_add_stat_i64(const char* id, int64_t delta);
int rcomp_set_achievement(const char* id, int unlocked, int64_t unlocked_at);
int rcomp_set_location(const char* map_id, double x, double y, const char* label);
int rcomp_set_location_heading(const char* map_id, double x, double y, double heading, const char* label); /* minor 3 */
int rcomp_set_actors(const rcomp_actor* actors, int count); /* minor 5 */
int rcomp_set_flags(int first, const uint8_t* bits, int byte_count); /* minor 5 */
int rcomp_set_inventory(const rcomp_item* items, int item_count,
                        const rcomp_holder* holders, int holder_count); /* minor 8 */
int rcomp_clear_inventory(void); /* minor 8: sends inventory null */
int rcomp_set_session_label(const char* label);
int rcomp_set_variant(const char* variant); /* minor 6: "" or NULL clears */

/* screenshots: capture must happen on the host's render thread, so the host
   polls rcomp_poll_capture_request() each frame and, when it returns 1,
   reads back the frame and hands RGBA8 to rcomp_submit_screenshot_rgba. */
int rcomp_request_screenshot(int kind, const char* trigger, const char* caption);
int rcomp_poll_capture_request(int* kind, char* trigger, size_t tlen,
                               char* caption, size_t clen);
int rcomp_submit_screenshot_rgba(const uint8_t* rgba, int w, int h, int stride,
                                 int kind, const char* trigger, const char* caption);

/* QR helper for the host's pairing UI (nayuki qrcodegen, vendored) */
int rcomp_qr_encode(const char* text, uint8_t* modules, int max_size, int* out_size);

/* status for an overlay */
typedef struct rcomp_status { int paired; int online; int64_t last_sync;
  int pending_shots; int auto_left; int manual_left; char last_error[128]; } rcomp_status;
int rcomp_get_status(rcomp_status* out);
```
`RCOMP_SHOT_MANUAL = 0`, `RCOMP_SHOT_AUTO = 1`. Errors are negative.

ABI additions, `RCOMP_ABI_MINOR = 1` (additive; `RCOMP_ABI_VERSION` stays 1,
`rcomp_status` keeps its layout):

```c
int  rcomp_abi_minor(void);
typedef void (*rcomp_request_fn)(void* user, const char* request_id,
                                 const char* type, const char* params_json);
int  rcomp_set_request_handler(const char* type, rcomp_request_fn fn, void* user);
int  rcomp_respond(const char* request_id, int ok, const char* data_json);
int  rcomp_set_playing(int playing);
int  rcomp_get_live(int* live, int* playing);
int  rcomp_request_screenshot_ex(int kind, const char* trigger, const char* caption,
                                 const char* variant);
int  rcomp_poll_capture_request_ex(int* kind, char* trigger, size_t tlen,
                                   char* caption, size_t clen, char* variant, size_t vlen);
int  rcomp_submit_screenshot_rgba_ex(const uint8_t* rgba, int w, int h, int stride,
                                     int kind, const char* trigger, const char* caption,
                                     const char* variant);
```
Handlers run on the worker thread (must not block or touch game-thread state;
use snapshots or answer later with `rcomp_respond` from any thread). The old
screenshot functions call the `_ex` ones with a NULL variant. See 3.7.

`RCOMP_ABI_MINOR = 7` adds the layered submit:

```c
int rcomp_submit_screenshot_layers(const uint8_t* rgba, int stride, const uint8_t* ui_rgba,
                                   int ui_stride, int w, int h, int kind, const char* trigger,
                                   const char* caption, const char* variant);
```
`rgba` is the game image without the UI, `ui_rgba` the UI alone over
transparency (straight alpha, same `w` and `h`, own stride, negative for
bottom-up). NULL `ui_rgba` is exactly `rcomp_submit_screenshot_rgba_ex`, which
now forwards here. A host that can render the two apart no longer needs a
`no_ui` capture variant to offer a clean image; the variant mechanism stays
for hosts that cannot.

`RCOMP_ABI_MINOR = 9` adds the photo album:

```c
typedef struct rcomp_album_entry { const char* key; double score; int grade;
                                   double develop; int64_t taken_at; } rcomp_album_entry;
int rcomp_set_album(const rcomp_album_entry* entries, int count);
int rcomp_clear_album(void);
int rcomp_album_wants_image(const char* key);
int rcomp_submit_album_image_rgba(const char* key, const uint8_t* rgba, int w, int h, int stride);
```
`rcomp_set_album` replaces `state.album` (at most 64 entries, ids as in the
inventory, unique keys, else `RCOMP_ERR_ARG`; `grade` is clamped to 0..99).
`score` and `develop` are rounded to 0.01 before comparing, so a value that
drifts slowly does not sync every tick; the call does no I/O. `rcomp_clear_album`
sends `album: null`. `rcomp_album_wants_image` is 1 when paired, the server has
no picture for the key and none is queued, so the host reads pixels only when
needed; the keys the server reports missing in a sync reply (3.3) become wanted
again. `rcomp_submit_album_image_rgba` (any thread, negative stride for
bottom-up) downscales to the shot size limit, encodes on the worker, spools to
`<data_dir>/spool/album_*.alb` so it survives being offline, and uploads (3.4a)
at most one every 5 s. `RCOMP_ERR_STATE` when unpaired, `RCOMP_ERR_LIMIT` while 8
pictures are waiting (try again next poll). The keys the server holds a picture
for are kept in `companion.json` (`album_images`).

Mods: when built with `RCOMP_EXPORT_SYMBOLS` the library marks every `rcomp_*`
function exported from the host executable, so a mod resolves them with
`GetProcAddress(GetModuleHandle(NULL), "rcomp_define_milestone")` /
`dlsym(RTLD_DEFAULT, ...)`. `client/include/rcomp/rcomp_mod_api.h` provides
the function-pointer typedefs and an inline `rcomp_mod_resolve()` helper.

Sync cadence: full sync on start (after pairing) and every reconnect; then a
delta every `next_sync_in` seconds (default 15) **only if something changed**;
exponential backoff to 5 min on failure; a final delta on shutdown with a 2 s
budget. The last acknowledged state is cached in `companion.json` so a restart
does not resend unchanged deltas.

## 7. Host integration responsibilities

The library owns no UI and no input. The host (or an adapter) provides:
1. Pairing UI: draw `rcomp_qr_encode(info.url)` and the code; on Android,
   a button opening `info.url`.
2. A screenshot bind (keyboard key and gamepad combo, configurable) calling
   `rcomp_request_screenshot(RCOMP_SHOT_MANUAL, ...)`, and an auto call on
   achievement unlock (and on any milestone the game marks noteworthy).
3. Frame capture on the render thread when `rcomp_poll_capture_request`
   says so.
4. Feeding progression/stats from the game's own state.

`adapters/rexglue/` does 1 to 3 for ReXGlue SDK titles (presenter capture,
ImGui dialog, AchievementManager mirroring, `rex::net` transport). Item 4 is
always game-specific.

## 8. Authoritative packs, history and saving (v1.2)

### 8.1 Authoritative catalogue
A pack with `"authoritative": true` is the only source of truth for its game.
Mods can change a game in any way, so the companion does not follow them:
* the server ignores `definitions` from devices for that game;
* state keys (milestones, stats, achievements, breakdown keys) not in the pack
  are dropped, and the sync reply reports `ignored: {milestones, stats,
  achievements}` counts;
* hosts should not export `rcomp_*` to mods (`RCOMP_EXPORT_SYMBOLS` OFF).

Every sync reply carries `catalogue_version` (first 16 hex chars of the
SHA-256 of the pack file). The game can read what the server knows:
* `POST /api/v1/device/catalogue {device_token}` →
  `{ok, version, categories, milestones, stats, achievements}`, unredacted.
* `POST /api/v1/device/state {device_token}` → `{ok, state}`: the merged
  per-user state for this game, in the §3.3 `state` shape.

### 8.2 Stat breakdowns, tiers and icons (pack)
A stat may carry `icon`, a pack relative image shown beside its title on the stats page. `collection: true` moves a stat into the Collection section (with `total` it reads "n / total"); the pack's top level `collection` maps `session_rewards` and `equipment_found`, the rows the app computes, to icons.
```json
"labels": { "areas": { "forte_village": "Forte Village", "...": "..." } },
"stats": [
  { "id": "area_time", "title": "Time in each area", "unit": "seconds",
    "breakdown": { "labels": "areas", "groups": { "first": "First play", "encore": "Encore" } } },
  { "id": "battles_won", "title": "Battles won", "unit": "count",
    "tiers": [10, 50, 100, 250, 500, 1000] }
]
```
* A breakdown stat's value is an object `{ "<key>": number }` instead of a
  number; its total is the sum. Keys follow the id regex. With `labels`, keys
  not in that label table are dropped (authoritative packs). A key may be
  prefixed by a group, `"<group>/<key>"`, to split it (e.g. first play vs
  Encore, like childhood vs adulthood); `groups` titles them.
* `tiers` are ascending thresholds; the PWA shows progress to the next one
  ("to the next medal").
* `character` names the party character (§4.5) a stat is about; with spoilers
  off the PWA hides it until that character is met, and greys it while they are
  out of the party.
* In a delta sync a breakdown stat carries only the changed keys.

### 8.3 History
The server keeps, per user and game:
* **events**: the first time a milestone is done or an achievement unlocked,
  with `at`; also the first time an item of the pack's `equipment` is held
  (kind `equipment`) and a `challenges` reward flag is set (kind `reward`, id
  the flag), after the device's first report of each. An auto screenshot whose
  `trigger` names `<kind>:<id>` is attached to that event; a trigger may list
  several, separated by `|` (at most 255 characters). Kept forever (tiny).
* **daily snapshots**: for each local day, the stat values first and last
  seen that day; the delta is last minus first (per key for breakdowns).
  Days are in the player's local time, from `tz_offset_min` (minutes east of
  UTC) that devices send on every sync. Kept 365 days.

Web endpoints:
* `GET /api/v1/games/:id/days?limit=90` →
  `{ok, days: [{date: "2026-11-24", events, play_seconds}]}`, newest first,
  only days with activity. `play_seconds` is the delta of the stat named by
  the pack's `"play_time_stat"` (if any).
* `GET /api/v1/games/:id/timeline?date=YYYY-MM-DD` (default: latest day) →
  `{ok, date, updated_at, events: [{at, kind: "milestone"|"achievement"|
  "equipment"|"reward", id, title, description, shot?: {id, url, width,
  height, variant}}],
  stats: [{id, title, unit, value, delta, breakdown?: [{key, group, label,
  delta, value}], tier?: {prev, next, value}}]}`. Secrets follow the spoiler
  setting. Stats with a zero delta are omitted.

### 8.4 Saving images
`GET /api/v1/screenshots/:id/raw?download=1` adds `Content-Disposition:
attachment; filename="<game>-<yyyymmdd-hhmmss>-<kind>.jpg"`. The PWA offers
"Save" on every screenshot and pack image it shows: Web Share API with files
where available (mobile "Save to gallery"), otherwise a download.

### 8.5 Client additions
```c
int rcomp_set_stat_breakdown(const char* id, const char* key, double value);
int rcomp_add_stat_breakdown(const char* id, const char* key, double delta);
int rcomp_fetch_catalogue(void);           /* async; worker fetches */
int rcomp_fetch_server_state(void);        /* async */
/* Copy the last fetched JSON; RCOMP_ERR_STATE until one arrived.
   needed receives the full length (incl. NUL) so callers can retry. */
int rcomp_get_catalogue_json(char* buf, size_t len, size_t* needed);
int rcomp_get_server_state_json(char* buf, size_t len, size_t* needed);
int rcomp_get_catalogue_version(char* buf, size_t len);
typedef void (*rcomp_fetch_fn)(void* user, int what /* 0 catalogue, 1 state */, int ok);
int rcomp_set_fetch_callback(rcomp_fetch_fn fn, void* user); /* worker thread */
```
The client sends `tz_offset_min` from the OS on every sync, and refetches the
catalogue by itself when `catalogue_version` changes after one was fetched.
