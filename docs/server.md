# Server

Node >= 22.13 (24 recommended), TypeScript, [Hono](https://hono.dev) on
`@hono/node-server`, built-in `node:sqlite` or Postgres (`pg`). No native dependencies. One
process serves the API, the PWA build and the game packs.

```bash
cd server
npm ci
cp .env.example .env      # edit, then export it (the server reads the process env only)
RCOMP_DEV_LOGIN=1 npm run build && RCOMP_DEV_LOGIN=1 npm start
npm test                  # builds, then node --test (no network, no ports)
```

Docker: `docker compose up -d --build` from the repo root. The image is
multi-stage (builds `pwa/` and `server/`), runs as the non-root `node` user,
keeps all state in the `/data` volume and has a `HEALTHCHECK` on `/healthz`.

## Discord application

1. https://discord.com/developers/applications, New Application.
2. OAuth2: add the redirect `<RCOMP_PUBLIC_URL>/auth/discord/callback` (another path under `/auth/` with `RCOMP_DISCORD_CALLBACK`)
   (exactly, including scheme and no trailing slash).
3. Copy the Client ID and Client Secret into `RCOMP_DISCORD_CLIENT_ID` and
   `RCOMP_DISCORD_CLIENT_SECRET`. Only the `identify` scope is used.

For local work without Discord set `RCOMP_DEV_LOGIN=1` and open
`/auth/dev/login?name=you`. Never enable it on a public server.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `RCOMP_PUBLIC_URL` | `http://localhost:<port>` | Base URL phones use. Drives pair URLs, the OAuth redirect and the `Secure` cookie flag (https). |
| `RCOMP_PORT` / `RCOMP_HOST` | `8787` / `0.0.0.0` | Listen address. |
| `RCOMP_DATA_DIR` | `./data` | SQLite file (`companion.db`, when no database URL is set), `session_secret`, fs blobs (`blobs/`). |
| `RCOMP_DATABASE_URL` | empty | `postgres://user:password@host:5432/db`: keep the data in Postgres instead of SQLite. The schema is created on start. |
| `RCOMP_DATABASE_SCHEMA` | empty | Postgres schema to use (created if missing); empty for the server's search path. |
| `RCOMP_PACKS_DIR` | `../packs` | Folder of `<game_id>/pack.json`. Reloaded on `SIGHUP`. Invalid packs are logged and skipped. |
| `RCOMP_PWA_DIR` | empty | PWA build served at `/` with SPA fallback (not for `/api`, `/auth`, `/packs`). |
| `RCOMP_DISCORD_CLIENT_ID` / `_SECRET` | empty | Enable Discord login. |
| `RCOMP_SESSION_SECRET` | generated | HMAC key for cookies. If empty, generated once into `<data dir>/session_secret`. |
| `RCOMP_DEV_LOGIN` | `0` | `1` enables `/auth/dev/login`. |
| `RCOMP_TRUST_PROXY` | `0` | `1` reads the client IP from the last `X-Forwarded-For` hop for the rate limiters. Only enable behind a proxy that sets it. |
| `RCOMP_SHOT_MAX_BYTES` | `245760` | Largest accepted screenshot (decoded). |
| `RCOMP_SHOT_MAX_UI_BYTES` | `409600` | Largest accepted UI layer PNG (decoded); also sent to clients as `max_ui_bytes`. |
| `RCOMP_SHOT_MAX_DIM` | `1280` | Largest accepted width or height. |
| `RCOMP_SHOT_MAX_AUTO` / `_MANUAL` | `12` / `12` | Kept per user per game and kind; oldest evicted. |
| `RCOMP_SHOT_USER_BYTES` | `16777216` | Per user cap across games; evicts oldest auto, then manual. |
| `RCOMP_ALBUM_MAX_IMAGES` | `64` | Album pictures kept per user per game; ones whose key left the album go first, then the oldest. Not part of `RCOMP_SHOT_USER_BYTES`. |
| `RCOMP_SHOT_CLIENT_DIM` / `_BYTES` | `1280` / `204800` | Values suggested to clients in the sync reply. |
| `RCOMP_SHOWCASE_MAX_PER_USER` | `100` | Creations (all kinds) kept per user and game; the next create gets `too_many`. |
| `RCOMP_SHOWCASE_DATA_MAX_BYTES` | `32768` | Largest `data` JSON of a creation, serialized. |
| `RCOMP_SHOWCASE_THUMB_MAX_BYTES` / `_MAX_DIM` | `65536` / `512` | Largest character picture (bytes) and its width and height. |
| `RCOMP_SHOWCASE_PHOTO_MAX_BYTES` / `_MAX_DIM` | `245760` / `1280` | Largest shared photo (the screenshot's own bytes and size). |
| `RCOMP_SHOWCASE_UI_MAX_BYTES` | `409600` | Largest UI layer PNG of a shared photo. |
| `RCOMP_SHOWCASE_DELETE_SCORE` | `-10` | A published entry whose score (1 + up - down) falls to this or below is deleted. A value of 0 or more turns the deletion off. |
| `RCOMP_BLOB_DRIVER` | `s3` if a bucket is set, else `fs` | Blob storage. |
| `RCOMP_S3_BUCKET`, `_REGION`, `_ENDPOINT` | empty, `auto`, empty | Any S3 compatible store (AWS, R2, MinIO, B2, RustFS). |
| `RCOMP_S3_FORCE_PATH_STYLE` | `0` | Set `1` for MinIO, RustFS and most self-hosted stores. |
| `RCOMP_S3_ACCESS_KEY` / `_SECRET_KEY` | empty | Falls back to the AWS credential chain when empty. |
| `RCOMP_S3_PROXY` | `1` | `1`: screenshot URLs point at the authenticated `/api/v1/screenshots/:id/raw`, which streams from S3 (for an S3 phones cannot reach). `0`: presigned GET URLs valid for 5 minutes (public S3; the S3 origin is added to the CSP `img-src`). |
| `RCOMP_S3_CREATE_BUCKET` | `0` | `1` creates the bucket at startup if missing. Otherwise the bucket must exist. |
| `RCOMP_AGG_MIN_PLAYERS` / `_TTL` / `_DEFAULT_SHARE` | `5` / `3600` / `1` | Aggregate stats privacy threshold, cache lifetime in seconds, default for the per-user `share_stats` setting. |
| `RCOMP_LOG_LEVEL` | `info` | `silent` disables logging. |
| `RCOMP_RATE_IP_PER_MIN` | `1200` | Requests per minute per client IP on every route but `/healthz` and `device/live`. |
| `RCOMP_RATE_DEVICE_PER_MIN` | `120` | Per paired device on `sync`, `ping`, `catalogue`, `state`, `unpair`. |
| `RCOMP_RATE_USER_PER_MIN` | `600` | Per signed in user on every cookie route. |
| `RCOMP_RATE_USER_HEAVY_PER_MIN` | `120` | Per user on the routes that rebuild merged state or list blobs: `games`, `games/:id`, `aggregate`, `screenshots`, `timeline`, `days`. |
| `RCOMP_RATE_LOGIN_PER_MIN` | `20` | Per IP on `GET /auth/*` (Discord login and callback). |
| `RCOMP_AUTH_FAIL_MAX` / `_WINDOW` | `20` / `600` | Failed credentials an IP may send per window (seconds) before it gets 429: unknown device tokens, forged session cookies, wrong pair secrets, unknown pair codes. |
| `RCOMP_LIMITER_MAX_KEYS` | `50000` | Keys kept per limiter; the least recently used goes first. |
| `RCOMP_MAX_INFLIGHT` | `256` | Requests handled at once; more get 503 `busy`. |
| `RCOMP_MAX_UPLOADS` | `8` | Screenshot and album uploads handled at once; more get 503 `busy`. |
| `RCOMP_WS_PER_IP` | `16` | Open live sockets per IP. |
| `RCOMP_HEADERS_TIMEOUT` / `RCOMP_REQUEST_TIMEOUT` | `15` / `30` | Seconds a client gets to send its headers and its whole request. |
| `RCOMP_BUILD_APP`, `RCOMP_BUILD_MODULE` | set by the image | Commits of the deployment repo and of this module, shown at the bottom of the app's settings; a trailing `+` marks uncommitted changes. The image takes them from the build arguments `BUILD_APP` and `BUILD_MODULE`. |
| `RCOMP_ALLOW_HTTP` | `0` | `1` lets a production server start with an `http://` public URL. |

A public URL with a path (`https://host/games/<id>`) mounts the app under it, so several
instances can share one host: the proxy forwards that path unchanged, and the session cookie,
pair links and Discord redirect (`<RCOMP_PUBLIC_URL>/auth/discord/callback`) carry it. Requests
without the path are still served to devices (`/api`), so an older address can keep pointing at
the same container; a browser's are redirected under the path, and `/sw.js` retires the worker
of the time the app lived at the root. Build the web app with `scoped` in `brand.json`
(`docs/pwa.md`).

A budget of `0` turns it off. The budgets are token buckets: the full amount is
available as a burst and refills evenly over the minute. Normal clients stay far
below them (the game pings every 3 s and syncs every 15 s; the PWA polls every
3 s). Every 429 carries `Retry-After` in seconds; the client library backs off
at least 15 s on a failed sync or ping and 60 s on a limited upload, and the
PWA waits out `Retry-After` before its next call.

Failed credentials are counted per IP, never per account, and a valid
credential is always accepted, so a stranger cannot lock out a real device.

With `NODE_ENV=production` (the Docker image sets it) the server refuses to
start when `RCOMP_DEV_LOGIN` is on, `RCOMP_SESSION_SECRET` is set but shorter
than 32 characters or a placeholder, or `RCOMP_PUBLIC_URL` is not https without
`RCOMP_ALLOW_HTTP=1`. It logs the effective limits once at startup.

Hard limits that are not configurable: sync body 512 KiB, other JSON bodies
64 KiB, screenshot body about 4/3 of `RCOMP_SHOT_MAX_BYTES` plus
`RCOMP_SHOT_MAX_UI_BYTES` (the album picture upload shares the screenshot body cap), 6 screenshot and 12 album picture uploads per
minute per device, 10 `pair/start`, 240 `pair/poll` and 30 pair code lookups
per minute per IP, 20 `device/live` per second per device, 30 game requests per
minute per user, 8 live sockets per user and game.

## Endpoints

Device endpoints and the web API follow `docs/spec.md`. Where the spec shows a
bare array the server wraps it in the usual envelope:

* `GET /api/v1/games` returns `{ok, games: [...]}`.
* `GET /api/v1/games/:id/screenshots` returns `{ok, screenshots: [...], quota}` with `quota` = `{max_auto, max_manual, auto_used, manual_used, user_bytes, user_bytes_max}`.
  Each shot has `has_ui`, and `ui_url` when true; `bytes` and `user_bytes`
  count the UI layer too. Timeline event shots carry the same two fields.
* `GET /api/v1/devices` returns `{ok, devices: [...]}`.
* `PATCH /api/v1/devices/:id` `{name}` renames a device (1 to 64 characters), on its cloud saves too.
* `GET /api/v1/games/:id` returns `{ok, pack, catalogue, state, summary}`.
  `pack` is `{id, title, short_title, icon, base_url, theme, maps, strings, ...}` or `null`
  when the game has no pack; `strings` is described under Translations. `?spoilers=1` (or the stored preference) returns
  secret entries in full, still with `secret: true`.
* `GET /api/v1/browse` and `GET /api/v1/browse/:id?variant=&spoilers=1` need no
  session (spec 3.6). The game reply is built once per pack, variant and spoiler
  setting and kept until the pack reloads; both routes share a per IP budget of
  `RCOMP_RATE_USER_HEAVY_PER_MIN`.
* `GET /api/v1/pair/:code` returns `{ok, device_name, platform, game_id,
  game_title, game_version, expires_in, claimed}`; `POST /api/v1/pair/claim`
  returns `{ok, device}`.
* `GET /api/v1/me` returns `{ok, user, settings: {spoilers}}`; `PATCH` takes
  `{settings: {spoilers: bool}}`. `DELETE /api/v1/me` erases the account.
* `state` in the games reply: `milestones`, `stats` (plain numbers),
  `achievements`, `location` (`{map_id, x, y, heading?, label?, actors?, updated_at}` or null;
  an empty `map_id` means a label-only location), `session`, `flags`
  (`{first, bits}` base64 bitset, absent until a game sends one), `inventory`
  (`{items, worn}`, absent until a game sends one) and `inventory_seen` (item id
  to the time it was first seen; sticky, see spec §1) and `album` (the photo album,
  each entry with an `image` URL once its picture is stored; spec §1 and §3.4a).
* `summary.percent` is `done / total` over milestones, achievements and the
  pages with a `collection`, one decimal. Items pages count every entry ever
  held; checklist pages count their flagged rewards that are neither a milestone
  nor linked to an item. The parts are `collected_done` and `collected_total`.

Error codes: `bad_request`, `bad_json`, `bad_id`, `unauthorized`, `unpaired`,
`forbidden`, `game_mismatch`, `not_found`, `expired`, `already_claimed`,
`too_large`, `too_many`, `quota_exceeded`, `rate_limited`, `bad_image`,
`bad_dimensions`, `bad_mime`, `bad_kind`, `discord_disabled`,
`storage_unavailable`, `busy` (503, with `Retry-After`).

Secret milestones and achievements keep their `id` (the PWA keys state by
it) but lose title and description until done, so pick opaque ids for them in
a pack.

## Authoritative packs, breakdowns and history (spec section 8)

* A pack with `"authoritative": true` ignores device `definitions` and drops
  state keys it does not list (milestones, stats, achievements and breakdown
  keys outside the stat's label table or groups). The sync reply carries
  `ignored: {milestones, stats, achievements}` (dropped breakdown keys and a
  stat sent in the wrong shape count under `stats`; all zero for other packs).
  A malformed key is still a 400.
* `catalogue_version` (first 16 hex of the SHA-256 of the `pack.json` bytes, `""`
  without a pack) is in every sync and ping reply.
* `POST /api/v1/device/catalogue {device_token}` returns `{ok, version,
  categories, milestones, stats, achievements}`, unredacted (runtime entries
  are merged in for non authoritative packs). `POST /api/v1/device/state
  {device_token}` returns `{ok, state}`: the merged per user state in the
  sync `state` shape.
* Pack extras: `labels` (tables of `key: text`), stat `breakdown {labels,
  groups}`, stat `tiers` (strictly ascending numbers), `play_time_stat`,
  `goals_recent` (boolean, passed to the PWA as `pack.goals_recent`),
  `event_shots` (boolean: goals found done in a sync ask the device for a
  screenshot, spec 8.3). All are
  validated on load; a bad pack is skipped like any invalid one.
* A breakdown stat is an object `{"<key>" | "<group>/<key>": number}` on the
  wire and in `state.stats` of the games reply. Deltas merge per key, a `full`
  sync replaces, the newest device wins per key. At most 1000 keys per stat
  (413 `too_many`), values must be finite numbers (400). `GET /games/:id`
  returns `catalogue.labels`: only the label tables entries the user's keys use.
* `tz_offset_min` (integer, minutes east of UTC, -840 to 840, else 400) on a
  sync is stored per device and defines the local day of that sync.
* `GET /api/v1/games/:id/days?limit=90` (1 to 365) returns `{ok, days: [{date,
  events, play_seconds}]}`, newest first, only days with an event or a stat
  change. `GET /api/v1/games/:id/timeline?date=YYYY-MM-DD` (default: latest
  active day; `?spoilers=1` as elsewhere) returns `{ok, date, updated_at,
  events, stats}` per the spec. Event shots use the same url rule as the
  screenshot list. A secret entry not currently done is shown as
  `Secret` unless spoilers are on. Stats with a zero delta (and breakdown keys
  with a zero delta) are omitted; `tier` is `{prev, next, value}` with `null` for
  "none reached yet" / "past the last tier". A breakdown key that first
  appears later in a day counts from zero.
* `GET /api/v1/screenshots/:id/raw?download=1` adds `Content-Disposition:
  attachment; filename="<game>-<yyyymmdd-hhmmss>-<kind>.jpg"` (UTC of `taken_at`;
  `.webp` for WebP shots).
* `GET /api/v1/screenshots/:id/raw?layer=ui` streams the UI layer PNG (404
  when the shot has none; `.ui.png` with `download=1`). `layer=base` or no
  `layer` is the base image.

History tables (created on startup, see Migration): `events` is one row per user,
game, kind and id, written the first time a milestone is done or an achievement
unlocked (device `at` when between 2000 and now + 1 day, else the server clock),
an entry of an items page with `events` first enters `inventory_seen`, or a
reward flag of a checklist page with `events` goes from clear to set (id the
flag; rewards named by a milestone are left to that milestone), each under the
page's event kind (`eventRules` in `src/history.ts`). The last two use the
server clock and need a baseline: a device's first inventory or flags report
records nothing. An item a reward links to is only the reward event: skipped
when its flag is set in the same sync, and folded into the reward, shot
included, when the item came up to the checklist page's `merge_s` seconds before
the flag. Events are kept forever; `shot_id` is
the auto screenshot whose trigger names `<kind>:<id>` (a trigger may list several
goals separated by `|`, one shot for the batch), linked at upload or, if the
shot came first, at event creation, and cleared if the shot is deleted. `days` is one JSON
row per user, game and local day with the first and last value seen per stat and
per breakdown key; rows older than 365 days are deleted when a new day row is created.

### Migration

`openDb` upgrades an existing database in place on every start, no manual step:
`CREATE TABLE IF NOT EXISTS` adds `events` and `days`, and
`ALTER TABLE devices ADD COLUMN tz_offset_min INTEGER NOT NULL DEFAULT 0` runs when the
column is missing. Existing rows and tokens are untouched. History starts
from the first sync after the upgrade (a full sync of already done milestones
records them with their reported `at`). Old per device state documents have no
breakdowns and keep working. Rolling back to the previous version is safe; the
extra tables and column are ignored by it.

## Creations and showcase

The routes and rules are in `spec.md` 3.6a, the pack field in 4.0. Code: `server/src/creations.ts`
(`registerCreations`, `sweepShowcaseOrphans`), the validation helpers at its top.

Tables (in `SCHEMA` after `users`, so `migrate.ts` copies them too; new tables, created on start on SQLite and
Postgres alike):

* `creations`: one row per creation. `kind` (a pack kind or `photo`), `data` (JSON text, `{}` for photos),
  `image_key` / `image_mime` / `image_w` / `image_h` / `image_bytes` for the picture, `ui_key` / `ui_bytes` for a
  photo's UI layer, `source` (the screenshot id a photo was copied from, else empty), `created_at`, `updated_at`,
  `published_at` (null while private). Indexes on `(game_id, published_at)` and `(user_id, game_id)`.
* `creation_tags`: `(creation_id, tag)`, the tags of a published entry.
* `creation_votes`: `(creation_id, user_id)` with `value` 1 or -1. A vote of 0 deletes the row.

Scores are not stored: every listing computes `up`, `down` and the score from `creation_votes`, so there is no
counter to keep in sync and account deletion needs no fix-up. Deleting a row cascades to its tags and votes.

Blobs, in the blob store under `showcase/<user_id>/<game_id>/<id>.<jpg|webp|png>` and `<id>.ui.png` for a photo's
UI layer. Written before the row and deleted again when the row fails; a replaced or deleted picture's blob is
removed after the row changed. At startup `sweepShowcaseOrphans` deletes blobs with no row and rows whose picture
blob is missing (the same sweep as album pictures). Deleting a user removes their `showcase/<user_id>/` blobs.

Moderation by hand: `DELETE FROM creations WHERE id = '<id>';` in psql. Its blobs go at the next start (orphan sweep).

Limits and the deletion score are the `RCOMP_SHOWCASE_*` variables of the Environment section. Pictures are checked
from their bytes (mime, size in pixels), and the request body of a creation may be 160 KiB (the default is 64 KiB).

## Presence, requests and live data

All traffic is initiated by the game, so nothing blocks the game thread: the
client's worker thread does every call, and the game only exposes cheap
snapshot callbacks.

* `POST /api/v1/device/ping {device_token, playing?, responses?}` is the
  heartbeat. It returns `{ok, requests, live, next_ping_in}`: `next_ping_in` is
  30 s normally and 3 s while a PWA is viewing the game or a request is waiting
  (`live: true`), so an unwatched game costs almost nothing. `sync` also accepts
  `responses` and returns `requests`, `live` and `next_ping_in`. Both replies, and
  `GET /api/v1/time`, have the server's time as `now` (Unix ms).
* Live location: `POST /api/v1/device/live` and the WebSocket
  `GET /api/v1/games/:id/live` (spec 3.8). The upgrade is handled in `src/ws.ts`
  (`attachLive(server, ctx)`, called from `main.ts`, built on the `ws` package in
  `noServer` mode); it checks the session cookie, the origin and game ownership
  itself. Open sockets register a send function in `ctx.live` under
  `user:game`; the live POST patches only `$.location` of the device state with
  `json_set` and fans out. `parseLocation` (`src/device.ts`) validates the
  optional `actors` (cap 96, see spec) and `parseFlags` the sync `state.flags`. `parseInventory` validates `state.inventory`
  (limits and 413 in the spec) and `markSeen` ORs its ids into
  `StateDoc.inventory_seen`, which `applyState` carries over even on a full
  sync and `mergeStates` unions across devices and the archived base. The games
  reply also returns `pack.pages` for the effective variant (`pagesForVariant`
  in `src/pages.ts`, which also holds `validatePages`: types, ids that may not
  shadow a built-in view, links to existing pages, event kinds and every page
  type's fields; a home tile may open any page id) and `pack.overview`
  (`overviewForVariant`: the `src` of every entry for the variant;
  `validateOverview` rejects unsafe paths and bad variants). `parseAlbum`
  (`src/device.ts`) validates `state.album` (key, `taken_at`, up to 16 numeric
  fields), which is stored as `StateDoc.album` with its sync time so
  `mergeStates` lets the newest device win. `src/album.ts` stores the pictures
  (`album_images` table, blobs under `album/<user>/<game>/`), computes the sync
  reply's `album.missing`, adds the `image` URLs and sweeps orphans. `watching` is true while `ctx.live` has a socket for
  the game or the game was fetched over REST in the last 8 s, and rides on ping
  and sync replies. Behind nginx the location needs the usual upgrade headers
  (`Upgrade`, `Connection`) and a read timeout above 25 s; SWAG's proxy.conf
  already has both.
* Presence: `GET /api/v1/games/:id` has `presence: {online, playing, last_seen}`
  and the games list has `online` and `playing`. `online` means a device
  contacted the server in the last 90 s; `playing` also needs `playing: true`.
* Active queries: `POST /api/v1/games/:id/requests {type, params?}` queues a
  request (`type` matches `^[a-z0-9_.:-]{1,32}$`, params up to 1 KiB; 409
  `offline` if no device is online) and returns `{id, expires_in: 60}`. The game
  gets it as `{id, type, params}` in its next ping or sync reply and answers
  with `responses: [{id, ok?, data}]` (data up to 4 KiB).
  `GET /api/v1/games/:id/requests/:rid` returns `status` of `pending`, `sent`,
  `done` (with `ok` and `data`) or `expired`. Request types are defined by the
  game, e.g. `location`, `state`, or `screenshot` with `params.variant`.
* Screenshots take an optional `variant` string (for example `full` or
  `no_ui`, as produced by a renderer that can skip UI layers) which is stored and
  returned in the screenshot list.

## Aggregated stats

`GET /api/v1/games/:id/aggregate` returns community numbers for a game:
`{ok, available, players, computed_at, milestones: {id: percent done},
achievements: {id: percent unlocked}, stats: {id: {p25, median, p75, mean, sum, n}}}`.
Stats are computed per stat id whatever the unit, so timers (seconds) and
counters (count) both get a distribution, a mean and a community total.
A pack with `"community": false` turns this off for its game: the endpoint
answers `{ok, available: false, disabled: true}` without computing anything.

It is deliberately cheap and conservative:

* Computed lazily, only when someone asks, at most once per
  `RCOMP_AGG_TTL` seconds (default 3600) per game, and cached in SQLite. Concurrent
  requests share one computation, which yields to the event loop every 100
  players and samples at most 5000 players active in the last 90 days.
* Nothing is shown (`available: false`) below `RCOMP_AGG_MIN_PLAYERS` sharing
  players (default 5, minimum 2); a stat needs that many values too. No min or
  max is ever exposed.
* Players can opt out with `PATCH /api/v1/me {settings: {share_stats: false}}`
  (default from `RCOMP_AGG_DEFAULT_SHARE`, on unless set to 0).
* Undone secret milestones and achievements are left out unless spoilers are on.

## Storage budget

Defaults per user: 12 auto + 12 manual screenshots per game, at most 240 KiB
each (400 KiB more for a UI layer), and 16 MiB across all games. A typical 1280 px JPEG is 100 to 200 KiB, so a
user costs 2 to 16 MiB at the very most. A free 10 GB bucket therefore holds
well over a thousand heavy users; raise or lower the caps with the
`RCOMP_SHOT_*` variables. A shot may carry a UI layer, a mostly transparent
PNG stored as `<random>.ui.png` beside its `<random>.jpg` (columns `ui_key`,
`ui_bytes`, added on startup); it counts once against the per kind caps and
with both blobs against the byte cap. Evicted shots are deleted from the
bucket in the same request, both blobs. A startup sweeper removes blobs
without a database row and rows without a base blob, and clears a layer whose
blob is gone, so a crash between the two never leaks space. Unpairing keeps
screenshots; deleting the account deletes everything.

Album pictures are separate: at most `RCOMP_ALBUM_MAX_IMAGES` (64) per user per game,
each under the screenshot size limit, so a worst case is about 10 MiB per game and
typically a few hundred KiB. They are not part of the screenshot byte cap. The
sweeper also covers the `album/` prefix, and deleting the account deletes them.

## Reverse proxy

Terminate TLS in front, forward to the container, and set
`RCOMP_PUBLIC_URL=https://companion.example.com` and `RCOMP_TRUST_PROXY=1`. The
proxy must overwrite (not pass through) `X-Forwarded-For`. CORS is off; the PWA
is same origin. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` under https.

Responses carry a CSP, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
a `Permissions-Policy` that turns off camera, microphone and geolocation, HSTS
when the public URL is https, and `Cache-Control: no-store` on `/api` replies
that set nothing else.

The app's limits live in one process's memory: they reset on restart and do not
add up across replicas. The proxy should still:

* cap connections and request rate per IP (nginx `limit_conn`, `limit_req`), as
  a first line that never reaches Node;
* cap the body size a little above the largest upload (`client_max_body_size
  1m` is plenty with the default screenshot sizes);
* time out slow clients (`client_header_timeout`, `client_body_timeout`,
  `send_timeout`, around 15 to 30 s), and keep `proxy_read_timeout` above
  `RCOMP_REQUEST_TIMEOUT`;
* pass WebSocket upgrades on `/api/v1/games/*/live` with a long read timeout
  (the server pings every 25 s).

## Backups

All relational state is one SQLite file, `<data dir>/companion.db` (WAL mode),
or the Postgres database of `RCOMP_DATABASE_URL`. Back SQLite up with
`sqlite3 companion.db ".backup backup.db"` (safe while running) or copy the file
with its `-wal`/`-shm` siblings while stopped; Postgres with `pg_dump`. With the fs
driver also copy `blobs/`; with S3 the bucket is the backup. Keep
`session_secret` (or set `RCOMP_SESSION_SECRET`) if you want logins to survive
a restore.

### Moving from SQLite to Postgres

Stop the server, then copy the file into an empty Postgres database (one
transaction, row counts compared after) and start it again with
`RCOMP_DATABASE_URL` set:

```bash
RCOMP_DATABASE_URL=postgres://... node dist/src/migrate.js <data dir>/companion.db
```

Create the database with `--locale=C` (`POSTGRES_INITDB_ARGS`) so text sorts as in
SQLite. Transactions take one advisory lock, so they run one at a time as they
did on SQLite.

## Translations

A pack may hold `strings/<lang>.json` and `strings/<lang>.game.json` for `en`, `it`,
`fr`, `de`, `es`, `ja` (spec 4.2). `src/strings.ts` reads them with `pack.json` on
start and on `SIGHUP`, merges the `.game` file under the authored one per field,
drops unknown keys and non string values, and keeps the result, its body and a
content hash in memory (`PackRegistry.stringsFor`). A missing or malformed file
logs a warning (`pack <id>: strings ... ignored`) and is skipped; the pack always loads.

* `GET /api/v1/games/:id` carries `pack.strings`: `{ "<lang>": "/api/v1/packs/<id>/strings/<lang>?v=<hash>" }`, only for languages with a file.
* `GET /api/v1/packs/:id/strings/:lang` is public (like the pack files) and returns the merged
  `{catalogue, text}` JSON, 404 for an unknown pack or language. It sends `ETag: "<hash>"` and answers
  `If-None-Match` with 304. With `?v=<current hash>` it is `public, max-age=31536000, immutable`; without
  it or with a stale hash it is `no-cache`, so a changed file is picked up after `SIGHUP` even
  though other pack files cache for an hour. The raw files stay reachable under `/packs/<id>/strings/`.

## Packs

`packs/<game_id>/pack.json` per `docs/spec.md` section 4, served at
`/packs/<game_id>/...`. JSON files are `no-cache`, other files cache for an hour.
Reload after editing with `docker compose kill -s HUP companion` (or
`kill -HUP <pid>`). `packs/example` is a small fictional game to copy from;
its `icon-512.png` comes from `server/scripts/gen-icon.mjs`. It is
authoritative and shows labels, a breakdown stat, tiers and `play_time_stat`; the
tests copy it twice, once as is and once without the flag as the non
authoritative pack.
