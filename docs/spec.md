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
| librcomp (C11)      |            | SQLite/Postgres + blobs   |
+---------------------+            | game packs (static JSON)  |
                                   +---------------------------+
```

Repository layout:

```
client/     C11 library "rcomp": public C ABI, worker thread, JPEG, QR
adapters/rexglue/  optional C++ glue for ReXGlue SDK hosts
server/     Node >= 22 TypeScript server (node:sqlite or Postgres, no native deps)
pwa/        generic PWA (Vite + Preact + TS), skinned by a game pack
packs/example/  example game pack
docs/       this spec, protocol.md, integration guides
```

## 1. Concepts

* **game_id**: stable lowercase slug (`mygame`).
* **Game pack**: static `pack.json` + assets served by the server under
  `/packs/<game_id>/`. Holds the full catalogue (so the PWA can show what is
  *left*), the theme, and maps. Optional: a game can run with no pack, using
  only runtime definitions.
* **Runtime definitions**: the game (or its mods) can define milestones,
  stats, achievements and categories at run time. They are sent on sync and
  merged into the catalogue (`source: "runtime"`). Pack entries win on display
  fields; runtime-only entries are appended.
* **Milestone**: something done or not done, optionally with a counter
  (`progress`/`total`, e.g. "Star Shards 12/48"). May be `secret` (title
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
  a game whose yaw is measured from the +y axis sends it as is). With a heading the pin is an arrow; a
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
  Every id matches `^[a-z0-9_.:-]{1,64}$`, so a game can use decimal item
  ids or names. At most 2048 `items`, 64 holders and 16
  slots each, else 413; a bad shape or id is a 400. It follows the loaded
  save, so it is replaced wholesale: newest device wins, `null` removes it,
  absent keeps it. It goes with the normal sync only, never in the live
  stream or a ping, and only when it changed. The server also keeps
  `inventory_seen`, a sticky per user and game map of every id ever reported in
  `items` or `worn` (`"0"` and `""` excluded) to the time it was first seen. It
  is never lowered, not by a `null`, a full sync or an older save, and it merges
  across devices like milestones. At most 8192 ids are kept.
* **Album** (ABI minor 9): optional `state.album`, pictures the game keeps (a
  photo album, a gallery, a bestiary), as an array in display order of
  `{key, taken_at, fields}`. `key` is the host's stable id of the picture
  (`^[a-z0-9_.:-]{1,64}$`, unique in the array), `taken_at` Unix seconds or 0,
  `fields` up to 16 numbers keyed like ids. The module gives fields no meaning:
  an album page (4.3) says how to label, format and hide them and which ones
  drive effects on the picture. At most 64 entries (413 past that, also past 16
  fields); a bad shape, key or number is a 400, a repeated key keeps its first
  entry. An entry without `fields` takes its other numeric keys as fields. It is replaced as a whole: newest device wins, `null` removes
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
{ "game_id": "mygame", "game_version": "1.2.0", "platform": "win-amd64",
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
  "game_id": "mygame",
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
    "location":     { "map_id": "world", "x": 512, "y": 300, "heading": 1.57, "label": "Harbor",
                      "actors": [{ "id": "41", "x": 520, "y": 310, "heading": 0.3, "kind": "enemy" }] },
    "flags":        { "first": 512, "bits": "KA==" },
    "inventory":    { "items": { "1": 1, "209": 4 }, "worn": { "ada": ["5", "162", "0", "0"] } },
    "session":      { "playing": true, "label": "Chapter 2", "variant": "console" }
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
* `DELETE /api/v1/me/progress` (session; `{ ok }`, idempotent) erases
  the account's stored progress across its games: the merged base states (kept:
  their runtime definitions), every paired device's state copies, the history
  (`events`, `days`), the seen markers and the games' community caches (so the
  erased progress stops counting at the next recompute). Pairing, devices,
  cloud saves, screenshots, album pictures, creations and votes stay, as do
  account and settings. The next time a game opens it sends a full sync, which
  rebuilds the progress from the save.
* `GET /api/v1/games/:game_id?spoilers=1` returns secret undone entries in
  full (still `secret: true`); without the param the stored preference
  applies.
* `GET  /api/v1/pair/:code` → device name/game title/platform for the
  confirmation screen. `POST /api/v1/pair/claim {pair_code}`.
* `GET  /api/v1/games` → `[{ game_id, title, icon, last_seen, percent,
  milestones_done, milestones_total, achievements_done, achievements_total }]`
* `GET  /api/v1/games/:game_id` → `{ pack (theme, maps), catalogue (merged
  categories/milestones/stats/achievements, secrets redacted unless done),
  state, summary }`. A milestone read from a blob (`read`) keeps its highest
  progress over all saves and devices (but `lowers`, 4.4b); where the newest blob, the one the pages
  draw, says otherwise its state carries `now: { done, progress }`. A signed-in player with no device and no stored state for
  the game gets the guest browsing reply instead (below): the pack with
  `guest: true`, `presence: null` and an empty state, built with their spoiler
  setting. A game id the server has no pack for is still 404.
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
  games reply also carries the pack's pages for the effective variant as
  `pack.pages` (4.3).
* `GET  /api/v1/devices`, `PATCH /api/v1/devices/:id` `{name}`, `DELETE /api/v1/devices/:id`
* Guest browsing, no session: `GET /api/v1/browse` → `{ ok, games: [{ game_id,
  title, icon, default_variant, variants }] }` lists every pack, and
  `GET /api/v1/browse/:game_id?variant=<id>&spoilers=1` answers like the games
  reply for an empty state: `guest: true`, `presence: null`, `variant` the one
  asked for when the pack names it, else `default_variant`. The games reply for
  a signed-in player with no device and no stored state for the game is the
  same body (at the pack's `default_variant`), so browsing and publishing work
  before pairing. `pack.variants` is `[{ id, label }]`, every variant id the
  pack names (default first), labelled from `variant_labels` (4.1).
* `GET  /packs/<game_id>/...` static pack files; `GET /api/v1/config` →
  `{ discord_enabled, dev_login, public_url, build: { app, module } }` (commits, empty when unknown).

### 3.6a Creations and showcase

A signed-in player keeps a pool of **creations** per game on the server. A creation has a `kind`: a pack kind
(`showcase.kinds`, for a look made in the game's sandbox: an opaque JSON `data` plus an optional picture) or
`photo` (one of the player's screenshots, shared with its UI layer when the screenshot has one). Every creation is
private until it is published. Publishing is one way: the data and the tags are locked, and the owner can only
delete it. The published ones form the **Showcase**, which guests can browse.

Owner routes need a session (401 without one). Public routes need none. Every route answers 404 `not_found` for a
game whose pack has no `showcase` field (section 4). All are under `/api/v1/games/:game_id/`:

| Method and path | Who | Answer |
|---|---|---|
| `GET creations` | owner | `{ ok, items, max }`: the caller's creations of this game, all kinds, newest `updated_at` first |
| `POST creations` `{ kind, data, image? }` | owner | `{ ok, item }`, a private creation. `bad_kind`, `bad_data`, `too_large`, `bad_image`, `too_many` |
| `PATCH creations/:id` `{ data?, image? }` | owner | own only (else 404). Published: 409 `published` |
| `POST creations/:id/publish` `{ tags }` | owner | own, not yet published: sets `published_at`, stores the tags |
| `POST creations/:id/copy` | owner | a published creation of anyone, or the caller's own: a new private creation of the caller's with the same kind and data and its own picture. A photo: 400 `not_copyable` |
| `POST creations/photo` `{ shot_id, ui, tags }` | owner | shares one of the caller's screenshots at once (kind `photo`, published now). 404 when the pack has no `photos`; 409 `already_shared` for a screenshot shared before |
| `DELETE creations/:id` | owner | own only; the row, its tags and votes, then its pictures |
| `GET showcase?kind=&tags=a,b&sort=top\|new&limit=&offset=` | public | `{ ok, items, more }`, published only. `kind` optional; `tags` up to 3, all must match; `sort` defaults to `top`; `limit` 1..48 (24); `offset` 0..10000. Unknown tags: 400 `bad_tags` |
| `GET showcase/tags?kind=` | public | `{ ok, counts }`: published entries per pack tag, tags with a count only |
| `GET showcase/:id` | public | one published entry; the owner also gets their private one |
| `GET showcase/:id/image?layer=ui&v=` | public | the picture (or the UI layer), the stored type. A private entry only to its owner, else 404 |
| `POST showcase/:id/vote` `{ value }` | owner | `value` 1 (up), -1 (down) or 0 (take the vote back); other values 400 `bad_vote`. The author's own entry: 403 `own` |

Item shape (every route that returns entries):

```json
{ "id": "cr_…", "kind": "look", "data": { "v": 1, "look": { } }, "tags": ["room"],
  "created_at": 1765900000, "updated_at": 1765900000, "published_at": 1765900500,
  "image": { "url": "/api/v1/games/mygame/showcase/cr_…/image?v=3f2a…", "width": 512, "height": 512 },
  "ui_url": "…&layer=ui&v=…",
  "up": 3, "down": 1, "score": 3, "author": { "name": "…", "avatar_url": "…" },
  "mine": true, "my_vote": 0 }
```

`data` is `{}` for a photo. `tags` are `[]` while private and in the pack's tag order. `ui_url` only for a photo
with a UI layer. `up`, `down`, `score` and `author` only when published. `mine` and `my_vote` only with a session.
The `image` URL carries a short hash of the stored picture, so a replaced picture is a new URL. `source` (a
photo's screenshot id) only on the owner's own items, so the Showcase can mark photos already shared.

Rules:

* **Tags**: at most 3 per entry, each an id of the pack's `showcase.tags`. The labels are the PWA's strings; only
  ids are stored, so a label can change. A removed id stays on old entries and is ignored.
* **Score**: `1 + up - down`, computed from the votes when read (nothing is stored). An entry starts at 1 point,
  its author's. Votes can be changed or removed. The author cannot vote on their own entry.
* **Deletion by score**: when a vote brings the score to `RCOMP_SHOWCASE_DELETE_SCORE` (default -10) or below, the
  entry is deleted with its pictures. The answer is `{ ok, deleted: true }`. Photos and characters alike: the
  pictures come from users, so a bad one is removed the same way.
* **Counts**: tag counts and listings count published entries only.
* **Pictures**: stored as blobs (never as data URLs in JSON), their bytes and size read from the picture itself,
  never trusted from the request. Limits are in `docs/server.md`.
* **Browsing without an account** needs no login; saving, publishing, sharing, voting and copying do.
* **Account deletion** removes the creations, their pictures and the votes the account cast.
* **No game paired**: a signed-in player without a device or stored state reads the pack (3.6); creating,
  editing, returning a look from the Sandbox, publishing, copying and voting need only the session. Photos
  still need a paired game, since only it sends screenshots.

### 3.7 Presence and requests

* `POST /api/v1/device/ping` `{ device_token, playing?: bool, responses?: [...] }`
  → `{ ok, requests: [{ id, type, params }], live, next_ping_in }`. The client
  sends it every `next_ping_in` seconds (default 30; the server answers 3 while
  `live`, and 1 while someone is `watching` and a blob of at most 4 KiB changed in
  the last minute, 3.8), unless a sync already carried the same data. `sync` accepts
  `responses` and returns `requests`, `live` and `next_ping_in` too.
* Both replies have `now`, the server's time in Unix ms, and `GET /api/v1/time` (no session)
  → `{ ok, now }` gives it to the app. A moment the game sends for the app to count from goes
  in the server's time (`rcomp_server_time_ms`; `useServerOffset` in the PWA): the two
  machines' own clocks may be minutes apart.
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
* When a sync changes blobs (4.4) of at most 4 KiB, the same sockets get
  `{"type":"blobs","blobs":{"<name>":{hash,size,updated_at,data}}}`, `data` in
  base64, `null` for a blob that is gone. Larger ones are left to the poll.

## 4. Game pack format (`packs/<game_id>/pack.json`)

```json
{
  "schema": 1,
  "id": "mygame",
  "title": "My Game",
  "short_title": "MyGame",
  "icon": "icon-512.png",
  "theme": { "primary": "#3b4ea8", "accent": "#f3c969", "background": "#0f1226",
             "surface": "#1a1f3d", "text": "#eef0ff", "font": "Cormorant Garamond",
             "radius": 14, "player": "#ff8a1f" },
  "categories":   [ { "id": "story", "title": "Story", "order": 0 } ],
  "milestones":   [ { "id": "...", "title": "...", "description": "...",
                      "category": "story", "total": 0, "secret": false, "order": 0,
                      "marker": { "map_id": "world", "x": 100, "y": 200 } } ],
  "stats":        [ { "id": "...", "title": "...", "unit": "count",
                      "category": "general", "order": 0 } ],
  "achievements": [ { "id": "1", "title": "...", "description": "...",
                      "gamerscore": 10, "secret": false, "icon": "ach/1.png" } ],
  "default_variant": "pc",
  "screenshot_variants": ["full", { "id": "no_ui", "label": "No UI" }],
  "home": {
    "background": "assets/home_bg.webp",
    "logo": "assets/logo.png",
    "logos": { "fr": "assets/logo_fr.png" },
    "tile_frame": { "light": "assets/frame_light.png", "dark": "assets/frame_dark.png" },
    "tiles": [ { "view": "goals", "title": "Story", "icon": "assets/icons/goals.png",
                 "style": "light", "params": { "category": "story" } } ]
  },
  "maps":         [ { "id": "world", "title": "World", "image": "maps/world.webp",
                      "width": 2048, "height": 2048, "markers": [] } ]
}
```
`home` describes the PWA's landing screen: a full-bleed background, a logo and
a grid of tiles. `tiles[].view` is a built-in view (`overview`, `timeline`,
`goals`, `stats`, `trophies`, `photos`, `map`, `community`, `settings`) or the id
of one of the pack's pages (§4.3);
`params.category` opens `goals` filtered to that category; a tile may carry
`variants` like a milestone (§4.1), so a section one release lacks has no tile there; `style` is `light`
or `dark`. `logos` replaces `logo` in the languages it has (by language code). Every `home` field is optional and the PWA falls back to the theme,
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
as a generic marker), `detail` (text in the marker card), `when` (text saying when it is there, such as "Only at night": in the card with spoilers off too), `dest` (passages:
destination map id, the card offers a button to go there, which picks the
passage leading back), `flag` (number: the game flag whose bit in `state.flags` says the chest or item is opened or collected), `flags` (numbers: done once every one is set, for an NPC with several rewards), `icon` (a pack relative image of what the marker holds, shown in its card and hidden with spoilers off), `focus` (the id of a page entry the marker stands for, §4.3: `?focus=` frames it, it reads done or not done, and it stays on the map while live actors replace the other NPC markers), `object_id` (number: enemy markers, the game's object id, equal to the live actor id). Marker `x`/`y` are always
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
(overview units) draw like map markers, filtered by the same kind chips; `flag` ticks a chest. An optional `color` fills what no map covers.
An optional `globe: [x, y, w, h]` is the rectangle (overview units, it may reach past the overview) that goes once
around the world: the PWA then offers the overview as a globe, in Mercator's projection; `links` are not drawn on it.
An optional `model: { src, tiles, v, tile, layers, count, at, sea }` is the world in 3D: the PWA offers it as a 3D map, flat or, with
`globe`, around the globe. `src` is a little endian file of `count: [vertices, solid, glass]`: per vertex i16 x, y (up), z
(1/100 of a unit), i16 u, v (1/512 of a repeat), u8 texture, u8 opacity, u8 red, green, blue (the texture is multiplied by
them), u8 part (below; 0 for most); then u16 vertex numbers, three a triangle, `solid`
of the opaque (or cut out) ones and `glass` of the blended ones. `tiles` is a picture of the `layers` textures, `tile` pixels
square (a power of two), row by row. `at: [k, ox, oy]`: place (x, z) is at overview `(k*x + ox, k*z + oy)`. `sea: [{ tile, y,
size, alpha? }]`, lowest first, are level sheets of water: texture, height, size of a repeat.
`v` (optional) is any text that changes with the two files: pack files are cached for an hour, and it goes in their address.
A map may have a `model: { src, tiles, v, tile, layers, count, box }` too, the same files in the map's world units (it needs a
`transform` with `sx` = `sz`): the map can then be seen in 3D, with all that is on it. `box: [x, y, w, h]`, in map pixels, is
what is framed, and may reach past the picture; what the model has farther out fades, and is gone 0.4 boxes away. `front: true` (optional)
shows triangles from their front only (corners counterclockwise), so that a room is seen into over its near walls; one to be seen from
both sides is in the file twice. `tilt` (optional, radians) is for a map that is a side view: how far off straight on it is first
seen, 0 for not at all; such a map tilts both ways. A marker's `height` (optional, the model's units) puts it on the highest ground
that is not above it, where a place has several floors; without one, markers and the player go by the nearest marker that has it.
A fourth number in `count` (optional) is how many billboards the map has, parts that always face the camera. They are listed after the
triangles: u16 first vertex, u16 how many, i16 x, y, z (1/100 of a unit) of the point it turns around, i8 x, y, z (1/127) of the axis
it stays upright on (0, 0, 0: it turns every way), u8 unused. Their vertices are as seen from the front: around that point, x to the right, y up
the axis, z to the viewer.
A fifth number in `count` (optional, the fourth is then there too) is how many parts go about by themselves: smoke, leaves in
the wind, a wheel. A vertex whose part is n goes with the nth, 0 stays; `sea` and what is seen around the globe do not go. They
come last in the file: f32 seconds after which it starts again, u32 how many keys, and each key f32 second, then 12 f32, the first
three rows of the matrix from its place at rest, in the file, to where it is; evenly from one key to the next. Of a billboard's
vertices the matrix's 3 x 3 is applied to them around the point it turns around, and its last column is added to that point.
A `model`'s `during` (optional), `{ part: [[from, to], ...] }`, keeps those parts out of sight unless the timeline's value is in one of
the ranges (`to` included), as a marker's does; with no value known, it is as at the last stop. One that only comes and goes
has a single key. A marker's `part` (optional) is the part of its map's model it goes about with, in 3D.
A `model`'s `moves` (optional) are textures that change by themselves: a vertex, or a sheet of `sea`, whose texture is `layers` + i
has moves[i], `{ texture, uv?, alpha?, picture?, hold? }`. The first three are tracks, `{ every, at: [[second, ...value]] }`, that
start again after `every` seconds: `uv` is added to the texture's place, in repeats (u, v, then two factors the place is
multiplied by before, if they are not 1), `alpha` multiplies the vertices' opacity, `picture` is another texture in its stead. The
first two go evenly from one value to the next. `hold: [across, down]`: 1 where the texture does not repeat and its edge goes on.
Whoever asks for less motion sees the first moment, still.
A marker's `beyond: [x, y]` (optional, map pixels) is its place in 3D when that is past the picture, and `x`, `y` are on the edge.
Ids missing from the variant's `maps` are skipped, titles and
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

A milestone may carry `link: { page, id }`, an entry of another page it is
about (the enemy to defeat, the item to make): the goal shows a "Details" chip
opening `page/id` on a `custom` page, with the link's optional `params` (up to
4, `{ name: value }`) as its query, and `page?focus=id` on any other type.
`page` must be the id of a page the pack registers;
the chip is skipped for a goal whose secret is still redacted. The chip carries
`data-page-link`, for a game to style it.

A milestone may carry `steps`: ascending positive integers (at most 64), the
last one its `total` (a different `total` is an error). It is one goal reached
step by step: the PWA runs its bar to the next step and lists the steps, the
reached ones marked. Each step its progress passes is its own history event
(8.3), milestone id `<id>@<step>`, titled `<title>: <step>`; the goal being done
makes no event of its own. What a device first reports is the baseline.

A milestone with `"per_day": true` (no `steps`, `read` or `total`) is one the
game reports on each day it is played: done, with the player's local day
number (days since 1970-01-01 in local time) as its progress, from the moment
it counts as played (a save loaded, for example). Each such day is a history
event (8.3), milestone id `<id>@<YYYY-MM-DD>`, titled as the goal; the first
day is news too. A day more than one away from the server's (in the device's
`tz_offset_min`) is ignored, and a resend of the same day changes nothing, so
the game may report it again after a restart or past midnight. The stored
progress is the number of days recorded, the PWA shows it ("Days: n", no bar),
and the goal is left out of the totals.

A milestone may carry `pages`: ids of pages (at most 16) that show its progress
too (the page of all quests for a quests count), besides the one its `link`
names. New progress is marked: a goal's level is its progress, or "done" (a
`per_day` goal's is its count of days). A redacted secret is never marked, but
its level is kept, so turning spoilers on makes nothing new. `start` (a positive
integer) is the progress everybody begins with, like a level 1: up to it the
level is 0. The goal
list and each page a goal links to or names remember the level they last
showed, on the server per player and game, so all their browsers agree
(`GET /api/v1/games/:id/seen` gives `{ seen: { base, places } | null }`;
`PATCH` with `{ base?, places? }` merges: a `base` level, the one a goal's
record started from, only goes down, a place's is set). A save opened in the
browser keeps its own record in the browser. The PWA reads the record again
when it comes back into view. A page can keep its entries' levels too
(`entries: { <page>: { <entry id>: level } }` in the record, levels above 0;
a `PATCH` with `entries` replaces each page it names): opening it, the entries
whose level went up since it was last shown (the first time, only those whose
own goal is new, which the page tells with `isNew`) come into
view one after the other and glow (elements tagged `data-focus=<id>`;
`useEntriesSeen`, `useTour` in `seen.ts`), their dots going as they do. A list
with filters switches them to the entry's own as its turn comes (`useTour`'s
`show`). For a page, a goal's level is the one of `now` when its state has it, so
a dot never points at progress the page's save does not hold. The
goal list tours its new goals the same way, and the Goals page opens on the
list rather than Recent when it has any. A goal whose level went up since has a dot in the goal list, its home
tile and the page tiles it belongs to have one in their top left corner, and so
has the "All goals" tab. Opening the list or the page, while the browser shows
it, counts it as seen; the dots stay for that visit. The record starts at the
first state holding any goal, with nothing new; a level that goes down (another
save) lowers what was seen.

Everything except `schema`, `id`,
`title` is optional. Maps can be extracted from a game or drawn by the
developer. Translations live in `strings/` (section 4.2).

### 4.0 Showcase (`showcase`)

Optional. Names what players may make and share in the game (section 3.6a):

```json
"showcase": { "kinds": ["look"], "photos": true, "tags": ["room", "building", "night"] }
```

* `kinds`: 1 to 8 strings, each `^[a-z0-9_-]{1,16}$`, unique, never `photo` (the built-in kind of shared screenshots).
  The kinds of creations made in the browser.
* `photos`: optional boolean. True lets players share screenshots.
* `tags`: 0 to 512 unique strings, each `^[a-z0-9][a-z0-9_-]{0,31}$`. The only tags the server accepts. Ids are kept
  in the database forever: rename a tag by giving it a new id, not by editing an old one.

Without the field the game has no Showcase: every route answers 404. The field is sent in `pack` (`packOut`), so the
PWA knows it when logged in or as a guest.

### 4.1 Variants (releases of one game)

A game can ship in releases that differ in content (say `pc` and `console`). The device reports its release as `state.session.variant` (`[a-z0-9_-]`,
1 to 16 chars; `rcomp_set_variant`). It is stored with the session, so the newest
device wins, and the game reply carries it as top level `variant` (null when
unknown). Not to be confused with `screenshot_variants`, which are capture modes.

* `variants: ["console"]` may sit on a milestone, stat or achievement (pack or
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
* Pages (§4.3), and the entries, rewards, sources, markers, characters and
  abilities in them, take `variants` too and are filtered the same way.
* Optional `variant_labels: { "pc": "PC" }` names variants where a guest picks
  one to browse (3.6); a label is a pack string (4.2).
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
  marker `title`, `detail` and `when`, `location.label`, live actor labels, session
  labels, breakdown label tables (`labels`), breakdown `groups` titles, every
  text of a page (§4.3), the pack's own `title` and untranslated category, tile, map
  and group titles.
  A page's own title also takes a `tiles` entry under its id.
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

### 4.3 Pages

A pack registers its own pages in `pages`, an array of at most 32. Each page has
an `id` (`[a-z0-9_-]`, 1 to 32 chars, unique, not a built-in view name), a
`type` that picks one of the mechanisms below, an optional `title` and
`variants`. A page is routed at `/games/<game_id>/<id>`, a home tile opens it by
`view: "<id>"`, and with no `tiles` every page gets one. The module only defines
what a type does; what a page is called, what its entries are and how its
numbers read is the pack's. A bad page rejects the pack like any other invalid
field, and the server returns the pages for the effective variant as
`pack.pages`.

Two fields are shared by `checklist` and `items` pages:

* `events: {label, kind?, merge_s?}` records timeline events (§8.3) under
  `kind` (default the page id; `[a-z0-9_]`, not `milestone` or `achievement`,
  unique across pages), shown with `label`.
* `collection: {title, icon?}` adds a "done / total" row to the Collection
  section of the stats page.

A `link: {page, id}` names another page's entry; the PWA links it as
`/games/<game_id>/<page>?focus=<id>`, which scrolls to and flags that entry; a
`custom` page's as `/games/<game_id>/<page>/<id>`, with the link's `params`.

**`checklist`**: things to do somewhere whose rewards depend on what the player
holds.

```json
{ "id": "quests", "type": "checklist", "title": "Side quests", "description": "...",
  "items_title": "Relics", "held": { "relic_01": 2049 }, "labels": { "relic_01": "1" },
  "events": { "kind": "prize", "label": "Quest prize", "merge_s": 120 },
  "collection": { "title": "Quest prizes", "icon": "assets/icons/quests.png" },
  "entries": [ { "id": "q01", "title": "The ferryman", "subtitle": "Harbor",
                 "markers": [ { "map_id": "harbor", "x": 120, "y": 340 } ],
                 "rewards": [ { "title": "Brass Ring", "flag": 1733, "tier": 1, "items": ["relic_01"],
                                "link": { "page": "gear", "id": "418" } },
                              { "milestone": "relic_31", "instead": "Cookie", "flag": 1756,
                                "tier": 2, "items": ["relic_03"] } ] } ] }
```

* A reward needs `title` or `milestone` (named by that milestone's title).
  `tier` (1 the best) ranks the result that earns it, `items` are the milestone
  ids that earn it, `flag` is set once it is collected, `instead` is what is
  given when it cannot be, `icon` a pack image.
* `held` maps a milestone to the flag that says the loaded save holds it; with
  spoilers on, each entry's check is coloured by how the held items do against
  the rewards still to collect. `labels` gives short text per milestone id,
  `items_title` heads them.
* An entry is done once every reward flag is set; the view filters all, left,
  partial and done. Markers give it a map link (and `focus` markers, §4, frame
  it).

**`items`**: everything of a kind the player can hold, with where to find it,
ticked from `state.inventory`.

```json
{ "id": "gear", "type": "items", "title": "Gear",
  "groups": [ { "id": "weapon", "title": "Weapons" } ],
  "kinds": { "chest": "Chest", "quest": "Quest reward" },
  "events": { "label": "New gear" },
  "entries": [ { "id": "418", "title": "Brass Ring", "group": "weapon", "icon": "assets/items/418.png",
                 "owners": ["Ada"], "variant_owners": { "console": ["Ada", "Bo"] }, "order": 3,
                 "sources": [ { "kind": "chest", "title": "Harbor", "flag": 905,
                                "markers": [ { "map_id": "harbor", "x": 8, "y": 9 } ] },
                              { "kind": "quest", "title": "The ferryman", "flag": 1733,
                                "link": { "page": "quests", "id": "q01" } } ] } ] }
```

* `id` is matched against the inventory's item ids. An entry is held now (loose
  or worn), held before (in `inventory_seen`), not held, or unknown while the
  game reports no inventory. `group` must be one of `groups`.
* `owners` names characters of the pack's first roster page by English name;
  `variant_owners` replaces it for one variant. Items only unmet characters use
  are hidden like secrets with spoilers off.
* A source shows its `kind` through `kinds` (the raw kind when missing), a map
  link per marker, a link chip titled by the linked page, and "already
  collected" once `flag` is set.

**`roster`**: characters with what they learn, and the running game's answer
about who is with the player now.

```json
{ "id": "crew", "type": "roster", "title": "Crew", "request": "members", "items": "gear",
  "ability_kinds": [ { "id": "fire", "title": "Fire", "icon": "sun", "shape": "circle", "color": "#e0a82e" } ],
  "ability_fields": [ { "id": "cost", "label": "Cost" } ],
  "abilities_title": "Spells",
  "levels": [0, 200, 410, 675],
  "gauges": [ { "value": "hp", "max": "hp_max", "label": "Health", "colors": ["#e0301e", "#5fb52a"] } ],
  "characters": [ { "id": "ada", "name": "Ada", "portrait": "assets/portraits/ada.webp",
                    "portrait_big": "assets/portraits/ada_big.webp", "joined": "joined_ada",
                    "abilities": [ { "id": 1, "name": "Spark", "kind": "fire", "level": 5,
                                     "icon": "assets/spells/1.png", "fields": { "cost": 3 } } ] } ] }
```

* `request` is the live request kind (3.7) the game answers with
  `{members: [{id, name?, level?, exp?, ...numbers}]}` (or the bare list). The
  answer is asked for while the game is online and remembered per browser, so
  the page works with the game closed; characters missing from it are greyed.
  Every other number a member carries is kept by key for `gauges`.
* `id` matches the answer's member id; `name` is English source text that also
  keys item `owners`. A done `joined` milestone, or any answer naming the
  character, counts them as met (spoilers).
* `abilities` are in display order; `kind` picks one of `ability_kinds` (title,
  a built-in `sun` or `moon` glyph or a pack image, a `shape` of `circle`,
  `diamond`, `square` or `triangle` for the level graph, and a `color`).
  `fields` are shown as "<label>: <value>" for each of `ability_fields`. An id
  may repeat within a kind when the variants are disjoint.
* `levels` (ascending, starting at 0) is the experience at which each level
  starts; with it the character page draws the level curve with every ability
  at its level and the member's `exp` on it. Without it there is no graph.
* `gauges` draw a bar per member from two answer keys; `colors` spread one
  gradient over the whole track, otherwise the theme's bar is used.
* `items` names an items page whose entries the character page lists by owner.
* A character's optional `milestones` (up to 64 ids) are listed on their page
  under `milestones_title` (default "Goals"), like the goals list: done state,
  description, image with spoilers on and a link to the map. Ids not in the
  catalogue for the effective variant are skipped.

**`album`**: how to show `state.album` (§1).

```json
{ "id": "photos2", "type": "album", "title": "Photo album",
  "fields": [ { "id": "quality", "format": "percent", "show_when": { "field": "fade", "max": 0 } },
              { "id": "rank", "format": "label", "labels": { "0": { "name": "A", "icon": "assets/a.png" } },
                "show_when": { "field": "fade", "max": 0 } } ],
  "image": { "effects": [ { "field": "fade", "kind": "veil", "color": "#ffffff" },
                          { "field": "fade", "kind": "desaturate" } ],
             "transition_s": 15, "save_when": { "field": "fade", "max": 0 },
             "pending_label": "Developing" } }
```

* `fields` (at most 16) are shown in order under each picture when the entry
  has them and their `show_when` holds (`{field, min?, max?}`): `percent`
  formats a 0..1 value, `label` names a value through `labels` (keyed by the
  value as a string, with an optional icon), `number` (the default) prints it
  with its `label`.
* `image.effects` (at most 4) drive the picture from a field clamped to 0..1
  (`invert` flips it): `veil` lays a `color` layer at that opacity,
  `desaturate` and `blur` filter the picture. They ease over `transition_s`
  seconds, so a value the game changes slowly animates; a jump redraws at once.
* `save_when` holds back the save button until it holds; `pending_label`
  replaces "No picture yet" while the game has not uploaded the picture.

**`custom`**: `{ "id", "type": "custom", "component": "monsters", "data": {...} }`,
drawn by a component of the app's extension (docs/pwa.md, "Extensions"). The server
only checks `component` (`[a-z0-9_-]`, 1 to 32 chars) and passes `data` on. An app
built without that component does not list the page.

### 4.4 Blobs and reads

A game whose save or memory already holds everything can report it as it is:
`state.blobs: { "save": "<base64>" }` in a sync. At most 8 blobs, 128 KiB together
(413), names `[a-z0-9_-]{1,32}`. Each is replaced on its own, `null` removes it, the
newest device wins, and a full sync without `blobs` keeps the last ones (no save is
loaded yet). A blob that did not change is not sent. One that changed goes as what changed in
it, once a `sync` or `ping` reply has said `blob_patch: true`: `{ "from": "<hash>", "patch":
[132, "<base64>", 11200, "<base64>"] }`, offsets and the bytes there now, over the bytes this
device sent last, of the same size, whose hash (below) is `from`. 409 `blob_changed` when the
server has others: like after any failed sync, the next one is full, with the blobs whole.
Replies carry `state.blobs.<name>: {hash, size, updated_at}`; the bytes
are at `GET /api/v1/games/:game_id/blobs/:name?v=<hash>`.

#### 4.4a Relayed documents

What describes the game as it is installed (what its mods add, say) and not the
player's progress is a relayed document. A device names the ones it has by their
SHA-256: `state.relay: { "monsters": "<64 hex digits>" }`, `null` for none, names and
limits as for blobs. The server takes only what its owner approved, by the pack's
`relay.json` (next to `pack.json`, read again when it changes; without it nothing is
approved):

```json
{ "monsters": [{ "sha256": "<64 hex digits>", "title": "whose it is, for the owner" }] }
```

The replies to `sync` and `ping` have the state of each, `relay: { "monsters": "send" }`:

* `send`: approved and not here. The device posts it to `POST /api/v1/device/relay`
  `{ device_token, name, data: "<base64>" }`, up to 128 KiB; one whose bytes do not hash
  to an approved entry gets 403 `not_approved`.
* `held`: approved and here, whoever sent it.
* `refused`: not on the list. The client logs the hash and leaves the bytes in its data
  folder (`relay_<name>.bin`) for the server's owner to look at.
* `none`: the device said `null`.

A name the reply lacks is one the server does not know of (it restarted, or did not hear
from the device for 10 minutes): the client sends the hash again. Each document is held
once for all players, in memory and never in the database, until it leaves the list.
The web API's `state.relay.<name>` is `{hash, size, updated_at}`, or `null` when the game
has none or none approved; absent, no game is connected (or its document is on the way)
and the app shows the last copy its browser kept. The bytes are at
`GET /api/v1/games/:game_id/relay/:name`, for a player whose own game has it.

#### 4.4b Reads

A milestone or stat with a `read` takes its value from a blob, on the server:

```json
{ "id": "monsters", "title": "...", "total": 307, "read": { "blob": "save", "at": 16044, "type": "u32", "bits": 9 } }
{ "id": "play_time", "unit": "seconds", "read": { "blob": "save", "at": 16024, "type": "u16", "scale": 3600,
  "plus": [ { "blob": "save", "at": 16026, "scale": 60 } ] } }
```

* `at` is a byte offset; `type` `u8` (default), `u16`, `u32` (little endian), then
  `shift` and `bits` cut a field out. `type: "bits"` counts the set bits of a run of
  `bits` bits from bit `shift`.
* `min` / `max` alone turn the value into 1 (within) or 0.
* `count` records `stride` bytes apart (`count_from`: a field, or a list of fields to add up, holding how many are
  used) are combined by `agg`: `count` those within `min` (default 1) to `max`, `max`
  or `sum`.
* `scale` multiplies, `plus` adds up to 8 more reads.
* A milestone is done once the value reaches `total` (1 without one) and stays done. With
  `"lowers": true` it is what the newest blob says instead, over all devices, and goes down
  with it; what the history (8.3) recorded stays, and a step reached again is not news twice.
  What the first blob of a device already holds is a baseline: no timeline events.
* `flags_read: { "blob", "at", "bytes", "first" }` (pack level) takes `state.flags`
  out of a blob.

### 4.5 Marker kinds

`marker_kinds: [{ "id": "gather", "label": "Gathering spots", "one": "Gathering spot",
"icon": "assets/leaf.svg", "color": "#3c8d40", "hidden": true, "spoiler": "name" }]`
(at most 64) adds kinds to the map or restyles the built-in ones. `icon` is a single
colour image, drawn in white on `color`. `hidden` kinds start switched off. `spoiler`
says what is left with spoilers off: `plain` everything, `name` the title, `kind`
(default) only the kind, `hide` nothing until the marker's flag is set.
A marker may also have `links: [{ "page", "id", "title", "icon"? }]`, chips in its card (`icon` a pack relative image;
without `page` and `id` the chip links nowhere; `unit` and `note` follow its title, see below), and a
map `"pixelated": true`, which enlarges low resolution art with hard edges. A marker's or a chip's
`unit: { "image", "text" }` is a sign drawn after the title in the text's colour, as a game prints its currency:
`image` is a pack relative picture used as a mask (its opaque pixels take the colour), `text` stands for it
where no picture fits (tooltips, labels). A title of digits only, with a unit, is an amount: shown with
the thousands separator of the reader's language. A chip's `amount` (a number, a price) is written so between title and unit; its
`note` (plain text, a chance) comes last, small. `current: true` makes the chip that is so now stand out
(what a chest holds at this moment, of all it can). A map's
`aliases: ["20043"]` are other ids the game reports for the same map. A map's
`parent: "100"` is the map it is inside of: zooming out goes there, not to the overview.
A map's `world: { "k", "ox", "oy" }` says it is the whole world (a game's sailing map): the
PWA opens the first overview instead, leaves it out of the picker, and draws a player on it
at `(ox + k*px, oy + k*py)`. It is ignored in a pack with no overview.
A marker's `read` and `total` work as a milestone's (§4.4), evaluated in the PWA: it is
done once they, or its flags, say so.
A marker with `shown: [read, ...]` (1 to 8 reads, also on an overview file's markers) is on the map only
while each of them gives at least 1: one marker per place for something the save moves around, such as a
ship. Without the blob, or with the timeline away from the save's own stop, it is left out.

Timeline (pack level, optional): `timeline: { "read": {...}, "stops": [{ "value", "label", "detail"? }] }`,
stops ascending, labels are pack strings. A map where something changes along it (a marker's
`during`, or a `read` equal to the timeline's) offers a slider over the stops at which something there
changes, the first one included; other maps offer none. It starts at the last of those not past the
value `read` gives (the first without one) and, with spoilers off, goes no further. While it is out, a marker with `during: [[from, to], ...]` shows only when the
slider's value is in one of the ranges (`to` included), one with `timeline_only: true` only then; a
marker whose `read` equals the timeline's is done from its `total` on; away from the save's own stop
the save's other reads and live actors are left out, while its flags still mark markers done (what was
opened stays opened at any stop). With the slider in, a save that gives the timeline's
`read` still filters the markers the same way at its own value; with no such save, every marker
without `timeline_only` shows.

### 4.6 Cloud saves

A pack with `"cloud_save": true` (or `{"max_bytes": n, "slots": n, "ext": "zip", "preview": {...}}`: at most 4 MiB a save,
default 1 MiB; 1 to 16 slots, default 1; the extension of downloaded files, default `sav`) lets its
devices keep the game's save file on the server, so another device starts from it. The server
keeps per user and game a **head** (the save devices load), the revisions before it (the newest
30, never dropping the head) and a **holder**: the device that plays the save now, while it is
paired.

Device routes (`device_token` in the body; 404 `no_cloud_save` when the pack has none):

| Route | Body | Reply |
|---|---|---|
| `POST /api/v1/device/save/head` | | `head`, `holder` |
| `POST /api/v1/device/save/heads` | | `slots`: `[{slot, head, holder}]`, those with a head |
| `POST /api/v1/device/save/get` | `rev` | `rev`, `hash`, `saved_at`, `device_name`, `data` (base64) |
| `POST /api/v1/device/save/claim` | `base_rev`, `hash`? | `granted`, `head`, `holder` |
| `POST /api/v1/device/save/put` | `base_rev`, `saved_at`, `data`, `as` (`head`, `backup`), `force`? | `rev`, `head`, `holder`; 409 `conflict` with `head`, `holder` |

`head` is `{rev, hash, size, saved_at, device_name}` or null; `holder` is `{mine, device_name,
held_at}` or null. `hash` is FNV-1a 64 of the bytes xor their length, 16 hex chars.

* `claim`: the game loaded the save into play. Granted, and the device becomes the holder, when
  there is no head or the device has it (`base_rev` is the head, or `hash` is the head's).
* `put` as `head` moves the head on when the device is the holder (or there is none) and
  `base_rev` is the head; else 409. `force` skips both: the client sends it only for a save of the
  device's own written after the head was. The same bytes as the head are no new revision.
* `put` as `backup` keeps the save apart; bytes the server keeps already are not stored twice.

A game with several `slots` has a head and its own revisions (the newest 10) per slot, 0 the first. The
device routes then take `slot` (default 0; 400 `bad_slot`), revisions are numbered across the slots, and
there is no holder: the player picks the slot each save goes to, so any device may move a slot on from
its head. `GET /api/v1/saves` has an entry per slot in use, with `slot` and `slots`.

`preview` says where each save keeps the picture its game shows for it: `{file, offset, width, height,
format}`, uncompressed pixels (`argb`, `rgba`, `bgra` or `rgb`, a byte each, rows from the top) at `offset` of
`file` in the zip the save is, or of the save itself without `file`. The games of `GET /api/v1/saves` then have
`preview: true` and `GET /api/v1/saves/<game_id>/<rev>/preview` is that picture as a PNG (404 when the save
holds none).

The app: `GET /api/v1/saves` (per game: `head`, `holder`, `saves` newest first, each `{rev, hash,
size, saved_at, created_at, device_name, kind, parent}`, kind `save`, `forced`, `backup` or
`restore`), `GET /api/v1/saves/:game_id/:rev` (the file), `POST /api/v1/saves/:game_id/:rev/restore`
(a copy of that revision becomes the head, with no holder). The Account page lists them.

The client side is in section 6 (`rcomp_save_*`): it keeps in `cloud_save.json` the revision the
local file was last equal to and the hash of the last save the device wrote while it held the
save, and takes `cloud_save.lock` so a second process on the same data directory stays out.

## 5. Screenshots: storage budget

Client side (defaults, overridable, and the server's `/sync` reply may lower
them):
* Downscale so the long edge is ≤ **1280 px** (box filter, sRGB, alpha dropped).
* JPEG, start at quality 82, drop by 8 down to 42 until ≤ **200 KiB**; if still
  too large, halve the dimensions once more. 4:2:0 chroma.
* An optional UI layer is downscaled to the same size (coverage weighted, so
  transparent pixels do not darken edges) and follows the JPEG if that is
  halved; PNG, alpha kept, ≤ **400 KiB** or the layer is dropped.
* Queue ≤ 4 pending in memory, mirrored to `<data_dir>/spool/` (≤ 4 files) so
  shots taken offline upload later. A spool file is one JSON header line, the
  JPEG and, when the header has `"ui": <length>`, the PNG after it; both
  layers upload and drop together. Oldest pending `auto` dropped first.
* Manual shots: at most 1 per 5 s. Auto shots have no client gap; the host decides when.

Server side (env-configurable):
* Reject unless JPEG (or WebP) magic matches `mime`, decoded header
  dimensions ≤ 1280 px each side and match the declared ones, size ≤
  `RCOMP_SHOT_MAX_BYTES` (default 240 KiB).
* An optional UI layer must be a PNG (`ui_mime` `image/png`, magic and IHDR
  checked) of the same dimensions, size ≤ `RCOMP_SHOT_MAX_UI_BYTES` (default
  400 KiB; mostly transparent, so it compresses well). The client drops a
  layer over its budget and uploads the base alone. Stored as
  `<random>.ui.png` next to the base's `<random>.jpg`; deleting, evicting or
  sweeping a shot removes both, and a layer whose blob is missing is dropped
  from its row while the shot stays.
* Per user per game: keep at most `RCOMP_SHOT_MAX_AUTO` (default 12) auto and
  `RCOMP_SHOT_MAX_MANUAL` (default 12) manual. Inserting past the cap deletes
  the oldest of the same kind from the blob store in the same request. A shot
  with a UI layer counts once.
* Per user across all games: hard cap `RCOMP_SHOT_USER_BYTES` (default 16 MiB),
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
downscales to the screenshot size limit (1280 px) and keeps smaller images at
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
  int shot_max_dim;          /* 0: 1280 */
  int shot_max_bytes;        /* 0: 200 KiB */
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

`RCOMP_ABI_MINOR = 9` adds the album:

```c
typedef struct rcomp_album_field { const char* id; double value; } rcomp_album_field;
typedef struct rcomp_album_entry { const char* key; int64_t taken_at;
                                   const rcomp_album_field* fields; int field_count; } rcomp_album_entry;
int rcomp_set_album(const rcomp_album_entry* entries, int count);
int rcomp_clear_album(void);
int rcomp_album_wants_image(const char* key);
int rcomp_submit_album_image_rgba(const char* key, const uint8_t* rgba, int w, int h, int stride);
```
`rcomp_set_album` replaces `state.album` (at most 64 entries, ids as in the
inventory, unique keys, at most 16 fields each with unique ids and finite values
up to 1e12 in size, else `RCOMP_ERR_ARG`). Field values are rounded to 0.01
before comparing and sending, so a value that drifts slowly does not sync every
tick; the call does no I/O. The pack's album page (§4.3) gives the fields their
meaning. `rcomp_clear_album`
sends `album: null`. `rcomp_album_wants_image` is 1 when paired, the server has
no picture for the key and none is queued, so the host reads pixels only when
needed; the keys the server reports missing in a sync reply (3.3) become wanted
again. `rcomp_submit_album_image_rgba` (any thread, negative stride for
bottom-up) downscales to the shot size limit, encodes on the worker, spools to
`<data_dir>/spool/album_*.alb` so it survives being offline, and uploads (3.4a)
at most one every 5 s. `RCOMP_ERR_STATE` when unpaired, `RCOMP_ERR_LIMIT` while 8
pictures are waiting (try again next poll). The keys the server holds a picture
for are kept in `companion.json` (`album_images`).

`RCOMP_ABI_MINOR = 10` adds blobs (§4.4):

```c
int rcomp_set_blob(const char* name, const void* data, size_t len);
int rcomp_clear_blob(const char* name);
```
`rcomp_set_blob` copies the bytes into `state.blobs.<name>` (name
`[a-z0-9_-]{1,32}`, else `RCOMP_ERR_ARG`; at most 8 blobs and 128 KiB together,
else `RCOMP_ERR_LIMIT`). Bytes equal to the last ones are no change, so it may be
called on every poll; the call does no I/O. A delta carries only the blobs that
changed since the last sync, a full sync every blob set. Blobs are never written
to `companion.json` nor put in a `state` request's answer. `rcomp_clear_blob` sends
`null`, which removes the blob on the server.

`RCOMP_ABI_MINOR = 12` adds relayed documents (§4.4a):

```c
int rcomp_set_relay(const char* name, const void* data, size_t len);
int rcomp_clear_relay(const char* name);
```
As for blobs, whose limits they share; one name cannot be both (`RCOMP_ERR_ARG`).
`rcomp_clear_relay` tells the app there is none, so a game that may have one calls one
of the two.

`RCOMP_ABI_MINOR = 13` adds cloud save slots (§4.6):

```c
int rcomp_save_set_slots(int n);  /* 1 to RCOMP_SAVE_SLOTS_MAX (16), before the first report */
int rcomp_save_slot_set_local(int slot, const void* data, size_t len, int64_t saved_at);
int rcomp_save_slot_take(int slot, void* buf, size_t cap, size_t* len);
int rcomp_save_slot_get_status(int slot, rcomp_save_status* out);
```
Each slot goes through the table below by itself, with every file counting as the device's own
and no holder: of two saves made in a slot the one written last wins, and the other stays as an
older revision or a backup. `rcomp_save_claim` is `RCOMP_ERR_STATE`. A slot emptied on the device
is not filled again until its head moves. One `heads` request asks about them all.

`RCOMP_ABI_MINOR = 14` adds the player's choice between two saves (§4.6):

```c
int rcomp_save_keep(void);  /* the save here, not the one offered (RCOMP_SAVE_NEWER) */
```
`rcomp_save_status` gains `local_at` and `local_newer`: `NEWER` means the server has another
save this device does not start from, which is the older one when the file here changed too and
was written later (`local_newer`). A host asks before `rcomp_save_take`, as it replaces the
player's save. After `rcomp_save_keep` a file newer than the head goes up at once with `force`;
an older one stays on the device, and the first save made with it in play goes over the head the
same way. The choice is for that head and that run.

`RCOMP_ABI_MINOR = 11` adds the cloud save (§4.6):

```c
int rcomp_save_set_local(const void* data, size_t len, int64_t saved_at);
int rcomp_save_claim(void);
int rcomp_save_take(void* buf, size_t cap, size_t* len);
int rcomp_save_get_status(rcomp_save_status* out);
```
The host reports its save file when it is loaded (`len` 0: none) and after each
write, with the time it was written; nothing happens before the first call. The
worker then asks for the head (again every 20 s, and on each report or claim)
and, comparing the file, its base revision and the head:

| Case | Action |
|---|---|
| no head | upload the file as the head |
| file = head | none (the base becomes the head) |
| file changed since the base, head = base, holder or none holds it | upload as the head |
| file unchanged since the base, head moved | download the head (`RCOMP_SAVE_NEWER`) |
| file changed, head moved (or held elsewhere), file is the device's own and newer than the head | upload with `force` |
| otherwise | keep the file as a backup, download the head |

The device's own file is one written while it held the save (after a claim,
until another device took it). A head with the base's number but another hash
is another account's: the device then has no base. A device paired again while
it plays the save claims it again. A file never synced loses to an existing
head: the first device to upload sets the save the others start from. The host
installs a downloaded save with `rcomp_save_take` and reports it like any
write. Status states: `OFF`, `CHECKING`, `SYNCED`, `UPLOADING`, `NEWER`, `ELSEWHERE` (another
device took the save: what this one saves goes to backups), `LOCKED` (another
process holds `cloud_save.lock`), `UNAVAILABLE` (no cloud saves for the game).
A save waiting to upload goes in the final flush too.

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
A stat may carry `icon`, a pack relative image shown beside its title on the stats page. `collection: true` moves a stat into the Collection section (with `total` it reads "n / total"); pages with a `collection` (§4.3) add their own rows there. `daily: false` leaves a stat out of the daily data (a chapter number, a level that is noise as a delta), and `daily_total: true` shows its running total under the day's change.
```json
"labels": { "areas": { "harbor": "Harbor", "...": "..." } },
"stats": [
  { "id": "area_time", "title": "Time in each area", "unit": "seconds",
    "breakdown": { "labels": "areas", "groups": { "first": "First play", "replay": "Replay" } } },
  { "id": "battles_won", "title": "Battles won", "unit": "count",
    "tiers": [10, 50, 100, 250, 500, 1000] }
]
```
* A breakdown stat's value is an object `{ "<key>": number }` instead of a
  number; its total is the sum. Keys follow the id regex. With `labels`, keys
  not in that label table are dropped (authoritative packs). A key may be
  prefixed by a group, `"<group>/<key>"`, to split it (e.g. first play vs a
  replay, like childhood vs adulthood); `groups` titles them.
* `tiers` are ascending thresholds; the PWA shows progress to the next one
  ("to the next medal").
* `character` names a character of the first roster page (§4.3) a stat is
  about; with spoilers off the PWA hides it until that character is met, and
  greys it while they are not with the player.
* In a delta sync a breakdown stat carries only the changed keys.

### 8.3 History
The server keeps, per user and game:
* **events**: the first time a milestone is done (a step passed, for one with
  `steps`; each day reported, for a `per_day` one) or an achievement unlocked,
  with `at`; also, for pages with `events` (§4.3), the first time an entry of
  an items page is held (id the item) and a reward flag of a checklist page is
  set (id the flag; a reward named by a milestone is left to that milestone),
  after the device's first report of each, under the page's event kind. A
  reward that links an items page entry stands for that item: the item's own
  event is skipped when both arrive in one sync, and folded into the reward
  (shot included) when it came up to the page's `merge_s` seconds before. An
  auto screenshot whose `trigger` names `<kind>:<id>` is attached to that
  event; a trigger may list several, separated by `|` (at most 255
  characters), so one shot serves a batch. Kept forever (tiny). A pack with
  `"event_shots": true` (goals read from blobs, which the game does not see
  happen) has the server ask for the picture: a sync recording 1 to 10 such
  events with no auto shot queues a `screenshot` request (3.7) whose
  `params.for` is their trigger; the `shot_id` the device answers with is
  attached to them. That shot is an `auto` one with those goals as its
  `trigger`, although clients upload every requested shot as `manual`,
  `remote`.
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
  `{ok, date, updated_at, events: [{at, kind, label?, id, title, description,
  shot? (as in `screenshots`, §3.6)}],
  stats: [{id, title, unit, value, delta, daily_total?, breakdown?: [{key,
  group, label, delta, value}], tier?: {prev, next, value}}]}`. `kind` is
  `milestone`, `achievement` or a page's event kind, which carries that page's
  `label`. Secrets follow the spoiler setting. Stats with a zero delta or
  `daily: false` are omitted.

Erasing stored progress (§3.6) removes the account's events, days and seen
markers; the next full sync records them again from the save.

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
