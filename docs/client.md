# Game-side client (rcomp)

`client/` is a C11 static library with no UI and no input. A worker thread does
all network and disk I/O; every public call only updates in-memory state under
a mutex. The wire format and limits are in `spec.md`.

## Embedding

```cmake
add_subdirectory(recomp-companion/client)        # or FetchContent
target_link_libraries(mygame PRIVATE rcomp::rcomp)
```

Options: `RCOMP_EXPORT_SYMBOLS` (OFF; exports every `rcomp_*` from the host
executable for mods), `RCOMP_WITH_CURL` (AUTO; libcurl transport on POSIX, WinHTTP
is always used on Windows), `RCOMP_BUILD_TESTS` (ON only at top level),
`RCOMP_WERROR` (OFF). Without a built-in transport (for example Android without
libcurl) `rcomp_init` returns `RCOMP_ERR_NO_TRANSPORT` unless the config carries
a `transport`.

```c
#include <rcomp/rcomp.h>

rcomp_config cfg = {0};
cfg.struct_size  = sizeof cfg;
cfg.server_url   = "https://companion.example.com";   // http:// works for local dev
cfg.game_id      = "mygame";
cfg.game_version = "1.0.0";
cfg.platform     = "win-amd64";
cfg.data_dir     = "/path/to/save/companion";          // token + spool; NULL: none
rcomp_init(&cfg);

rcomp_define_stat("play_time", "Play time", "seconds", "general", 0);
rcomp_define_milestone("ch1_clear", "Chapter 1", "", "story", 0, 0, 10);
...
rcomp_set_stat_i64("play_time", seconds);   // cheap; only changes are sent
rcomp_set_milestone("ch1_clear", 1, 0);
rcomp_set_location("", 0, 0, "Harbor");   // map_id "" or NULL: label only
rcomp_set_location_heading("harbor", x, z, yaw, "Harbor"); // plus a facing
```

Definitions are sent on full syncs only, so define everything before pairing or
early after start; defining something new later triggers one more full sync.
Setting a value equal to the current one is a no-op, so calling setters every
frame is fine.

### Per-frame loop

Screenshots must be read on the thread that owns the renderer. The host polls:

```c
void on_frame(void) {
  int kind; char trigger[256], caption[256];
  if (rcomp_poll_capture_request(&kind, trigger, sizeof trigger, caption, sizeof caption)) {
    // read back the frame into RGBA8 (alpha ignored); negative stride = bottom-up rows
    rcomp_submit_screenshot_rgba(pixels, w, h, stride, kind, trigger, caption);
  }
}
```

Downscaling happens in `submit` (box filter, long edge <= 1280); JPEG encoding,
the 200 KiB ladder (q82 down to q42, then halving), the spool and the upload run
on the worker. Limits: 1 manual shot per 5 s (`RCOMP_ERR_RATE`), none on auto shots,
4 queued; shots need a paired device (`RCOMP_ERR_STATE` otherwise). The values in
the sync reply may lower `max_bytes`, `max_dim` and `max_ui_bytes`;
`auto_left`/`manual_left` are informational (the server evicts the oldest
instead of refusing).

A host that can render its UI apart submits both with
`rcomp_submit_screenshot_layers(rgba, stride, ui_rgba, ui_stride, w, h, ...)`
(ABI minor 7): the game image without the UI, and the UI alone in straight
alpha. The layer is scaled like the base and sent as a PNG of at most 400 KiB;
one over that is dropped and the shot goes up without it. A NULL `ui_rgba` is a
plain submit.

### Location heading (ABI minor 3)

`rcomp_set_location_heading(map_id, x, y, heading, label)` is
`rcomp_set_location` plus a facing in radians, the direction `(sin h, cos h)`
in the `(x, y)` space of the location (`RCOMP_ERR_ARG` if not finite).
`rcomp_set_location` means "no heading" and clears an earlier one. The
heading goes out in the sync `location` object, and a change of heading alone
counts as a change. Mods resolve it as the optional `set_location_heading`
(NULL on an older host).

### Actors and flags (ABI minor 5)

`rcomp_set_actors(const rcomp_actor* actors, int count)` replaces the list of
other moving things on the location's map (`rcomp_actor`: `id`, `x`, `y`,
`heading` with `has_heading`, `kind`, `label`; strings are copied, `kind` and
`label` may be NULL). Count 0 means "none here"; never calling it means "not
reported", which the PWA tells apart. At most 96 are kept; a missing or over
long id or a non finite number is `RCOMP_ERR_ARG`. It follows the live
location rules: copy under a short lock, no I/O, never blocks; a change marks
the live sample dirty and goes into the next `/device/live` body and the sync
`location`. `rcomp_set_location*` keeps the current actors.

`rcomp_set_flags(first, bits, byte_count)` publishes a bitset (bit i, least
significant first in each byte, is flag `first + i`; up to 4096 bytes, 0
clears) in the sync `state.flags`. It is not in the live stream, and only a
change marks the state dirty. Mods resolve both as the optional `set_actors`
and `set_flags` (NULL on an older host).

`rcomp_set_variant("console")` reports which release of the game is running
(`[a-z0-9_-]`, up to 16 chars; NULL or "" clears; `RCOMP_ERR_ARG` otherwise). It
is sent in the sync `session.variant`, is non blocking like the other setters
and only a change marks the state dirty. The server and PWA use it to hide
catalogue entries and maps meant for another release (spec §4.1). Call it once
after `rcomp_init`. Mods resolve it as the optional `set_variant` (minor 6).

Latency of a moving pin: a changed location marks the state dirty (it is
persisted by the next sync) and also goes into the live stream. Call it as often
as the host samples (the game does about 10 times a second); unchanged values
cost nothing, so only throttle by a sensible move or turn threshold.

### Inventory (ABI minor 8)

`rcomp_set_inventory(items, item_count, holders, holder_count)` replaces what the
loaded save holds. `rcomp_item` is `{id, count}`; `rcomp_holder` is `{holder,
slots, slot_count}` with the ids worn in slot order (`"0"` or `""` for empty).
Ids are `[a-z0-9_.:-]` up to 64 chars; at most 2048 items, 64 holders and 16
slots each, else `RCOMP_ERR_ARG`; items with a count below 1 are dropped. The
library sorts by id and keeps one canonical JSON text, so a host can call it on
every poll: an unchanged inventory is not a change, and a change only marks the
state dirty (no I/O, never blocks). It goes in the sync `state.inventory`, not in
the live stream. The acked copy is saved in `companion.json` like the other
acked sections, so a restart resends only a difference. `rcomp_clear_inventory()`
sends `inventory: null` (unknown). Mods resolve `set_inventory` and
`clear_inventory` (NULL on an older host).

### Album (ABI minor 9)

`rcomp_set_album(entries, count)` replaces the in-game album (`state.album`, spec
section 1). `rcomp_album_entry` is `{key, taken_at, fields, field_count}`: `key`
the host's stable id (`[a-z0-9_.:-]`, up to 64 chars, unique), `taken_at` Unix
seconds or 0, and up to 16 `rcomp_album_field {id, value}` numbers the game
reports per picture (unique ids like keys, finite). The library gives them no
meaning; the pack's album page (spec 4.3) labels, formats and hides them and
lets them drive effects on the picture. Entries are in display order, at most
64. Values are rounded to 0.01 before comparing, so call it on every poll: only
a visible change syncs.

```c
rcomp_album_field f[] = {{"quality", 0.82}, {"fade", 0.4}};
rcomp_album_entry e = {"p1_1234", taken_at, f, 2};
rcomp_set_album(&e, 1);
```
`rcomp_clear_album()` sends `album: null`.

Pictures are uploaded once per key. Ask first, read pixels only when told:

```c
if (rcomp_album_wants_image(key)) {
    /* read and convert the photograph to RGBA8 on the thread that owns it */
    rcomp_submit_album_image_rgba(key, rgba, w, h, stride);
}
```

`rcomp_album_wants_image` is 1 when the server has no picture for the key and none
is queued (0 when unpaired); keys the server reports missing in a sync reply
become 1 again. The submit may come from any thread: the image is downscaled to
the screenshot size limit (smaller ones keep their size), encoded as JPEG on the
worker, spooled to the data dir and uploaded at most every 5 s, also after being
offline. It returns `RCOMP_ERR_LIMIT` while 8 pictures wait, so submit the next
one on a later poll. Mods resolve `set_album`, `clear_album`, `album_wants_image`
and `submit_album_image_rgba` (NULL on an older host).

### Blobs (ABI minor 10)

`rcomp_set_blob(name, data, len)` reports a binary document the pack reads values
out of on the server (`state.blobs`, spec 4.4), for example the save slot as the
game keeps it in memory. Names are `[a-z0-9_-]{1,32}`; at most 8 blobs and 128 KiB
together (`RCOMP_ERR_LIMIT`). The bytes are copied and hashed under the lock, with
no I/O, so a host can call it on every poll: unchanged bytes are no change. A
delta sync sends only the blobs that changed, base64, a full sync all of them.
`rcomp_clear_blob(name)` sends `null` and the server drops it. Blobs stay out of
`companion.json` and of the built-in `state` answer. Mods resolve `set_blob` and
`clear_blob` (NULL on an older host).

`rcomp_set_relay` / `rcomp_clear_relay` (ABI minor 12, spec 4.4a) do the same for a
document the server only passes on to the player's app and never stores, such as what
the game's mods add. A sync has its SHA-256; the bytes go up when a reply asks for them,
that is when the server's owner approved it and no other game has sent it yet. One not
approved is logged with its hash and left in `<data_dir>/relay_<name>.bin`.
Mods resolve `set_relay` and `clear_relay`.

Live stream (ABI minor 4): while the ping or sync reply says `watching`, a
separate thread sends the newest location to `/api/v1/device/live` (see the
spec, 3.8). The setters only copy the sample into a small slot under its own
mutex, with no I/O and no wait for the network or the sync worker. The thread
sends one request at a time, at most 10 a second, coalesced to the newest
sample, with a 3 s timeout, and backs off 1, 2, 5, 10, 30 s after a failure. A
hung request never delays sync, and shutdown cancels it (`abort_live`) and waits
at most 100 ms. Hosts can supply `post_json_timed` and `abort_live` in
`rcomp_config` (read only when `struct_size` covers them) for a per call
timeout and cancellation; otherwise the built-in transport (with
`rcomp_builtin_post_timed` for plain http) or `post_json` is used.

### Cloud saves

A game with one save uses `rcomp_save_set_local`, `rcomp_save_claim`, `rcomp_save_take` and
`rcomp_save_get_status`. One with several slots calls `rcomp_save_set_slots(n)` right after
`rcomp_init` and then the `rcomp_save_slot_*` calls for each slot; its pack sets
`cloud_save.slots`. The bytes reported for a save must always be the same for the same save (an
archive needs a fixed order and no times), as they are what tells saves apart. When the state is
`RCOMP_SAVE_NEWER`, ask the player before installing the server's save, and call `rcomp_save_keep`
(one save only) if they keep theirs. The rules are in spec section 6.

### Presence, requests and screenshot variants (ABI 1.1)

`RCOMP_ABI_MINOR` is 15 (`rcomp_abi_minor()`); `RCOMP_ABI_VERSION` stays 1
because every addition is a new function. The worker pings
`/api/v1/device/ping` every `next_ping_in` seconds from the last ping or sync
reply (30 by default, 3 while `live`); a sync reply counts as a heartbeat, so a
busy game pings only when idle. Nothing is sent while unpaired. While `live`
(a PWA is watching) a delta sync also follows at the fast cadence instead of
waiting out `next_sync_in`. Ping failures back off like sync (15 s doubling to
5 min) on their own counter.

* `rcomp_set_playing(int)`: tell the library when the game is in gameplay (1,
  the default) or in menus and loading (0). It rides on the next ping and
  triggers one immediately, and keeps the synced `session.playing` in step.
* `rcomp_server_time_ms(int64_t* ms)`: the server's time now, from the `now` of the
  replies (ABI 1.15). Use it for a moment the app counts from; the app gets the same
  time from `useServerOffset` (`pwa/src/clock.ts`).
* `rcomp_get_live(int* live, int* playing)`: `rcomp_status` has no size field,
  so its layout stays frozen and the new values come from here.
* Requests arrive as `{id, type, params}` and run on the worker thread. Built in:
  `state` (the in-memory state as JSON, at most 4000 bytes: it falls back to
  stats, location and session, then to location and session only), `location`
  (`{location, session}`), and `screenshot` (queues a manual capture with
  trigger `remote` and `params.variant`, answers `{shot_id}` once uploaded, or
  `{error}` with `unpaired`, `rate_limited`, `busy`, `bad_variant`, `rejected`,
  `dropped` or `timeout` after 45 s). Anything else is answered
  `{"error":"unsupported"}`.
* `rcomp_set_request_handler(type, fn, user)` adds a host handler (it overrides a
  built-in of the same name; NULL `fn` removes it). It runs on the worker
  thread, so it must not block and must not touch game state that needs the game
  thread: answer from a snapshot, or queue the work for the game thread and call
  `rcomp_respond(request_id, ok, data_json)` later from any thread. The id and
  params strings are only valid during the call. An answer is one JSON value of
  at most 4000 bytes (larger gives `RCOMP_ERR_LIMIT` and an `ok:false`
  `{"error":"too_large"}` answer; invalid JSON gives `RCOMP_ERR_ARG`). Answers
  trigger an immediate ping and go out at most 10 per call; the server expires
  a request after 60 s.
* Variants: `rcomp_request_screenshot_ex`, `rcomp_poll_capture_request_ex` (also
  returns the requested variant) and `rcomp_submit_screenshot_rgba_ex` carry a
  host-defined `^[a-z0-9_-]{1,16}$` string into the upload as `"variant"`. For
  a remote request the host captures what `variant` asks for (for example
  `no_ui` without UI layers) and submits it with the same trigger and variant.

```c
static void on_loc(void* u, const char* id, const char* type, const char* params) {
  rcomp_respond(id, 1, "{\"chapter\":3}");        // or later, from the game thread
}
rcomp_set_request_handler("chapter", on_loc, NULL);
...
while (rcomp_poll_capture_request_ex(&kind, trig, sizeof trig, cap, sizeof cap, var, sizeof var))
  capture_and_submit(kind, trig, cap, var);      // render thread, as before
```

Mods get the same functions as optional members of `rcomp_mod_api` (NULL when the
host's rcomp is older); `rcomp_mod_resolve` still only requires the original set.

### Breakdowns, catalogue and server state (ABI 1.2)

```c
int rcomp_set_stat_breakdown(const char* id, const char* key, double value);
int rcomp_add_stat_breakdown(const char* id, const char* key, double delta);
int rcomp_fetch_catalogue(void);
int rcomp_fetch_server_state(void);
int rcomp_get_catalogue_json(char* buf, size_t len, size_t* needed);
int rcomp_get_server_state_json(char* buf, size_t len, size_t* needed);
int rcomp_get_catalogue_version(char* buf, size_t len);
typedef void (*rcomp_fetch_fn)(void* user, int what /* 0 catalogue, 1 state */, int ok);
int rcomp_set_fetch_callback(rcomp_fetch_fn fn, void* user);
int rcomp_get_ignored(int* milestones, int* stats, int* achievements);
```

* **Breakdown stats** (spec 8.2) hold one number per key, for example time per
  area. `key` is `name` or `group/name` (at most one `/`, for example
  `replay/harbor`); each part must match the id regex. A stat id is either
  scalar (`rcomp_set_stat_*`) or a breakdown: mixing the two on one id returns
  `RCOMP_ERR_ARG`. At most 1000 keys per stat (`RCOMP_ERR_LIMIT`). `add` starts
  an unseen key at 0. A full sync sends the whole object, a delta only the keys
  that changed. Breakdowns are cached in `companion.json` like other state.
* **Time zone**: every sync body carries `tz_offset_min` (minutes east of UTC),
  recomputed per sync so DST changes follow (`GetDynamicTimeZoneInformation` on
  Windows, `localtime_r` against `gmtime_r` on POSIX and Android).
* **Catalogue and state**: `rcomp_fetch_*` are asynchronous and need a pairing
  (`RCOMP_ERR_STATE` otherwise); the worker POSTs `/api/v1/device/catalogue` or
  `/state`. The getters copy the last reply (a JSON object, unredacted catalogue
  or `{ok, state}`) and return `RCOMP_ERR_STATE` until one arrived. When `len` is
  too small they return `RCOMP_ERR_LIMIT` and set `*needed` to the length
  including the NUL; a NULL `buf` just queries it:

  ```c
  size_t need = 0;
  rcomp_get_catalogue_json(NULL, 0, &need);
  char* json = malloc(need);
  if (rcomp_get_catalogue_json(json, need, &need) == RCOMP_OK) use(json);
  ```
* The fetch callback runs on the worker thread after every attempt, with no
  library lock held (the getters are safe inside it); it must not block or call
  `rcomp_shutdown`. It may be set before `rcomp_init`.
* `catalogue_version` arrives in sync and ping replies. Once a catalogue is held
  (fetched or loaded from the cache), a different version makes the client refetch
  it by itself and fire the callback; a failed refetch retries with backoff. The
  last catalogue is cached in `<data_dir>/catalogue.json` and loaded at init, so
  `rcomp_get_catalogue_json` and `rcomp_get_catalogue_version` work offline right
  after start. Server state is user data and is not cached; it is dropped on
  unpair.
* **Ignored counts**: for an authoritative pack the server drops keys that are not
  in the pack and reports `ignored` in the sync reply. `rcomp_get_ignored` returns
  the counts from the last successful sync (a delta that resends nothing unknown
  reads 0 again); a non-zero reply is also logged at info.

**Authoritative packs and mods.** A game whose pack is authoritative should keep
`RCOMP_EXPORT_SYMBOLS` OFF. With it ON every `rcomp_*` function is exported from
the executable, so any mod can report milestones and stats; the server then only
discards what the pack does not list, it cannot tell real progress from a mod's.
Mods get the new functions as optional members of `rcomp_mod_api` (NULL when the
host's rcomp is older).

### Pairing UI

The host draws it. `rcomp_pair_begin()`, then poll `rcomp_pair_get()`:
`RCOMP_PAIR_PENDING` with an empty `code` means the server is still being asked;
with a code, show `info.code` (`XXXX-XXXX`) and the QR of `info.url`:

```c
uint8_t mod[64 * 64]; int n;
if (rcomp_qr_encode(info.url, mod, 64, &n) == RCOMP_OK)  // n*n bytes, 1 = dark
  /* draw with a 4 module quiet zone */;
```

`rcomp_get_status()` feeds a status line (paired, online, last sync, queue).
`rcomp_unpair()` also cancels a pending pairing.

### Mods

Build the host with `RCOMP_EXPORT_SYMBOLS=ON`; a mod without a link dependency does:

```c
#include <rcomp/rcomp_mod_api.h>
rcomp_mod_api api;
if (rcomp_mod_resolve(&api) == 0) api.set_stat_i64("kills", n);
```

`rcomp_mod_resolve` returns nonzero (and zeroes `api`) when a symbol is missing
or `rcomp_abi_version()` differs from the header's `RCOMP_ABI_VERSION`.

### Custom transports

Fill `cfg.transport` with `post_json` (blocking, returns the HTTP status, 0 on
transport failure, response body malloc-style, freed through `free_body`). It is
called from the worker thread only. `rcomp_builtin_transport()` returns the
built-in one so a host can wrap it.

### Persistence and behaviour

`<data_dir>/companion.json` holds the device token, install id and the last
acknowledged state; `<data_dir>/catalogue.json` the last fetched catalogue; `<data_dir>/spool/` holds at most 4 unsent shots (atomic
temp + rename). The first sync after start is full (cached state is merged in, so
an unset key is not wiped), then deltas every `next_sync_in` seconds only when
something changed; failures back off to 5 minutes and force a full resync. A 401
drops the token. `rcomp_shutdown()` flushes one delta within 2 s. Spooled shots
keep their variant and UI layer across restarts; a spool file holds both.

## ReXGlue adapter (`adapters/rexglue/`)

`rcomp_rexglue` is only configured when `rex::runtime` exists, so add it after
the SDK is found:

```cmake
add_subdirectory(recomp-companion/adapters/rexglue)   # also pulls in client/
if(TARGET rcomp_rexglue)
  target_link_libraries(mygame PRIVATE rcomp::rexglue)
endif()
```

It does items 1 to 3 of `spec.md` section 7: an ImGui pairing and status dialog
(QR drawn with `ImDrawList` on desktop, code, status, Pair/Unpair, an "Open in
browser" button: full width and instead of the QR on Android, secondary below the
QR on desktop when SDL_OpenURL is available or `open_url` is set; the URL text
is never shown), the `rex::net::HttpPostJson` transport (https; http URLs
fall back to the built-in transport), achievement mirroring from
`AchievementManager`, and frame capture through `Presenter::CaptureGuestOutput`.

```cpp
#include <rcomp/rexglue.h>

rcomp::rexglue::Options o;
o.server_url = "https://companion.example.com";
o.game_id = "nocturne";
o.game_version = "1.0";
o.data_dir = (user_dir / "companion").string();
companion = std::make_unique<rcomp::rexglue::Companion>(o);
// drive it like rex::system::IModPlugin:
//   OnCreateDialogs(drawer)      registers the binds and the dialog
//   OnModuleLaunched(runtime)    mirrors achievements, hooks unlocks
//   OnFrame()                    once per frame, on a thread that may capture
//   OnShutdown()
```

Defaults: screenshot on `F12` and on gamepad `Back+RB` (View + right bumper),
dialog on `F11`. The SDK's bind registry takes a single key per bind (no
Shift+F12 chords), so the dialog has its own key; set a string empty to skip it.
Binds are cvars, so players can rebind them in the settings overlay.

Text: every user-visible string lives in `Options::strings` (`rcomp::rexglue::Strings`,
English defaults) with `{name}` placeholders such as `{user}` and `{n}` that the adapter
substitutes, so translations may reorder them. `Companion::SetStrings()` swaps the set at
runtime (thread safe, used on the next draw). The window id stays `###rcomp_companion`
whatever the title; the host's ImGui font must cover the glyphs it supplies.

Achievements: on launch every title achievement is defined and mirrored. An unlock
sets the achievement and requests an auto screenshot (`achievement:<id>`,
"Unlocked: <name>"). Because some hosts do not fire the unlock callback on every
path, `poll_achievements` (default on, `achievement_poll_hz` 2) also diffs the
unlocked set from `OnFrame`. The first poll after start is a baseline and never
shoots; call `ResetAchievementBaseline()` after the guest loads a save so restored
unlocks are not shot. The callback and the poll share one set, so an id is shot at
most once.

Hosts with their own renderer (one that draws without the SDK presenter) set
`Options::capture`, a function filling a `CapturedFrame` (RGBA8 pointer, size,
stride) on the render thread; the Presenter path is then not used.

Only a syntax and object compile against the SDK headers has been done; it has
not been linked into a running game.

## Integration sketches

**(a) A ReXGlue title (NocturneRecomp).** Its `NocturnerecompApp` derives from
`rex::ReXApp` and already forwards `OnCreateDialogs`. Own a `Companion` in the app,
construct it with the title's user data dir, call `OnCreateDialogs(drawer)` from the
override, `OnModuleLaunched(runtime_.get())` after the module launches, `OnFrame()`
from a per-frame watcher (the title already registers pollers with the drawer in
`OnCreateDialogs`) and `OnShutdown()` from teardown. Game state goes through the C
API from existing hooks, for example `rcomp_set_milestone` in a chapter hook and
`rcomp_set_stat_i64` from a periodic timer reading guest memory.

**(b) An NDS recompilation.** Not ReXGlue: it has its own runner and
frame presentation, so use `client/` directly.
1. Link `rcomp::rcomp`; call `rcomp_init` at startup with `data_dir` next to the
   settings file, `platform` from the build target, and on Android a transport
   built on the runner's own HTTP (libcurl is usually absent there).
2. In the runner's present path, after the two screens are composed into a host
   buffer, call `on_frame()` as above with that buffer (or a stacked copy of both
   screens). Use the host's pixel format conversion if the buffer is not RGBA8.
3. Draw the pairing screen in the runner's menu (QR from `rcomp_qr_encode`), and
   bind a key and a pad combo to `rcomp_request_screenshot(RCOMP_SHOT_MANUAL, ...)`.
4. Feed progress from the recompiled game hooks (`src/hooks/*.cpp` style): read the
   save structure on save, map flags to `rcomp_set_milestone`, quest counters to
   `rcomp_set_stat_i64`, the map and position to `rcomp_set_location`. Call
   `rcomp_shutdown` on exit.

**(c) Any other engine.** Same four steps: `rcomp_init` once with a writable
`data_dir`; define the catalogue and keep calling setters from wherever the game
knows its progress; poll `rcomp_poll_capture_request` from the render thread and
submit RGBA8; build a pairing screen from `rcomp_pair_get` and `rcomp_qr_encode`.
Engines in C# or Rust can bind the flat C ABI directly.
