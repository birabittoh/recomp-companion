# Server

Node >= 22.13 (24 recommended), TypeScript, [Hono](https://hono.dev) on
`@hono/node-server`, built-in `node:sqlite`. No native dependencies. One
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
2. OAuth2: add the redirect `<RCOMP_PUBLIC_URL>/auth/discord/callback`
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
| `RCOMP_DATA_DIR` | `./data` | SQLite file (`companion.db`), `session_secret`, fs blobs (`blobs/`). |
| `RCOMP_PACKS_DIR` | `../packs` | Folder of `<game_id>/pack.json`. Reloaded on `SIGHUP`. Invalid packs are logged and skipped. |
| `RCOMP_PWA_DIR` | empty | PWA build served at `/` with SPA fallback (not for `/api`, `/auth`, `/packs`). |
| `RCOMP_DISCORD_CLIENT_ID` / `_SECRET` | empty | Enable Discord login. |
| `RCOMP_SESSION_SECRET` | generated | HMAC key for cookies. If empty, generated once into `<data dir>/session_secret`. |
| `RCOMP_DEV_LOGIN` | `0` | `1` enables `/auth/dev/login`. |
| `RCOMP_TRUST_PROXY` | `0` | `1` reads the client IP from the last `X-Forwarded-For` hop for the rate limiters. Only enable behind a proxy that sets it. |
| `RCOMP_SHOT_MAX_BYTES` | `163840` | Largest accepted screenshot (decoded). |
| `RCOMP_SHOT_MAX_DIM` | `1280` | Largest accepted width or height. |
| `RCOMP_SHOT_MAX_AUTO` / `_MANUAL` | `12` / `12` | Kept per user per game and kind; oldest evicted. |
| `RCOMP_SHOT_USER_BYTES` | `8388608` | Per user cap across games; evicts oldest auto, then manual. |
| `RCOMP_SHOT_CLIENT_DIM` / `_BYTES` | `960` / `122880` | Values suggested to clients in the sync reply. |
| `RCOMP_BLOB_DRIVER` | `s3` if a bucket is set, else `fs` | Blob storage. |
| `RCOMP_S3_BUCKET`, `_REGION`, `_ENDPOINT` | empty, `auto`, empty | Any S3 compatible store (AWS, R2, MinIO, B2, RustFS). |
| `RCOMP_S3_FORCE_PATH_STYLE` | `0` | Set `1` for MinIO, RustFS and most self-hosted stores. |
| `RCOMP_S3_ACCESS_KEY` / `_SECRET_KEY` | empty | Falls back to the AWS credential chain when empty. |
| `RCOMP_S3_PROXY` | `1` | `1`: screenshot URLs point at the authenticated `/api/v1/screenshots/:id/raw`, which streams from S3 (for an S3 phones cannot reach). `0`: presigned GET URLs valid for 5 minutes (public S3; the S3 origin is added to the CSP `img-src`). |
| `RCOMP_S3_CREATE_BUCKET` | `0` | `1` creates the bucket at startup if missing. Otherwise the bucket must exist. |
| `RCOMP_AGG_MIN_PLAYERS` / `_TTL` / `_DEFAULT_SHARE` | `5` / `3600` / `1` | Aggregate stats privacy threshold, cache lifetime in seconds, default for the per-user `share_stats` setting. |
| `RCOMP_LOG_LEVEL` | `info` | `silent` disables logging. |

Hard limits that are not configurable: sync body 512 KiB, other JSON bodies
64 KiB, screenshot body about 4/3 of `RCOMP_SHOT_MAX_BYTES`, 6 uploads per
minute per device, 10 `pair/start` per minute per IP.

## Endpoints

Device endpoints and the web API follow `docs/spec.md`. Where the spec shows a
bare array the server wraps it in the usual envelope:

* `GET /api/v1/games` returns `{ok, games: [...]}`.
* `GET /api/v1/games/:id/screenshots` returns `{ok, screenshots: [...], quota}` with `quota` = `{max_auto, max_manual, auto_used, manual_used, user_bytes, user_bytes_max}`.
* `GET /api/v1/devices` returns `{ok, devices: [...]}`.
* `GET /api/v1/games/:id` returns `{ok, pack, catalogue, state, summary}`.
  `pack` is `{id, title, short_title, icon, base_url, theme, maps}` or `null`
  when the game has no pack. `?spoilers=1` (or the stored preference) returns
  secret entries in full, still with `secret: true`.
* `GET /api/v1/pair/:code` returns `{ok, device_name, platform, game_id,
  game_title, game_version, expires_in, claimed}`; `POST /api/v1/pair/claim`
  returns `{ok, device}`.
* `GET /api/v1/me` returns `{ok, user, settings: {spoilers}}`; `PATCH` takes
  `{settings: {spoilers: bool}}`. `DELETE /api/v1/me` erases the account.
* `state` in the games reply: `milestones`, `stats` (plain numbers),
  `achievements`, `location` (`{map_id, x, y, label?, updated_at}` or null;
  an empty `map_id` means a label-only location), `session`.
* `summary.percent` is `done / total` over milestones plus achievements, one
  decimal.

Error codes: `bad_request`, `bad_json`, `bad_id`, `unauthorized`, `unpaired`,
`forbidden`, `game_mismatch`, `not_found`, `expired`, `already_claimed`,
`too_large`, `too_many`, `quota_exceeded`, `rate_limited`, `bad_image`,
`bad_dimensions`, `bad_mime`, `bad_kind`, `discord_disabled`,
`storage_unavailable`.

Secret milestones and achievements keep their `id` (the PWA keys state by
it) but lose title and description until done, so pick opaque ids for them in
a pack.

## Presence, requests and live data

All traffic is initiated by the game, so nothing blocks the game thread: the
client's worker thread does every call, and the game only exposes cheap
snapshot callbacks.

* `POST /api/v1/device/ping {device_token, playing?, responses?}` is the
  heartbeat. It returns `{ok, requests, live, next_ping_in}`: `next_ping_in` is
  30 s normally and 3 s while a PWA is viewing the game or a request is waiting
  (`live: true`), so an unwatched game costs almost nothing. `sync` also accepts
  `responses` and returns `requests`, `live` and `next_ping_in`.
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

Defaults per user: 12 auto + 12 manual screenshots per game, at most 160 KiB
each, and 8 MiB across all games. A typical 960 px JPEG is 60 to 120 KiB, so a
user costs 2 to 8 MiB at the very most. A free 10 GB bucket therefore holds
well over a thousand heavy users; raise or lower the caps with the
`RCOMP_SHOT_*` variables. Evicted shots are deleted from the bucket in the same
request. A startup sweeper removes blobs without a database row and rows
without a blob, so a crash between the two never leaks space. Unpairing keeps
screenshots; deleting the account deletes everything.

## Reverse proxy

Terminate TLS in front, forward to the container, and set
`RCOMP_PUBLIC_URL=https://companion.example.com` and `RCOMP_TRUST_PROXY=1`. The
proxy must overwrite (not pass through) `X-Forwarded-For`. CORS is off; the PWA
is same origin. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` under https.

## Backups

All relational state is one SQLite file, `<data dir>/companion.db` (WAL mode).
Back it up with `sqlite3 companion.db ".backup backup.db"` (safe while running)
or copy the file with its `-wal`/`-shm` siblings while stopped. With the fs
driver also copy `blobs/`; with S3 the bucket is the backup. Keep
`session_secret` (or set `RCOMP_SESSION_SECRET`) if you want logins to survive
a restore.

## Packs

`packs/<game_id>/pack.json` per `docs/spec.md` section 4, served at
`/packs/<game_id>/...`. `pack.json` is `no-cache`, other files cache for an hour.
Reload after editing with `docker compose kill -s HUP companion` (or
`kill -HUP <pid>`). `packs/example` is a small fictional game to copy from;
its `icon-512.png` comes from `server/scripts/gen-icon.mjs`.
