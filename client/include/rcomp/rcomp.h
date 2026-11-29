/* rcomp: recomp-companion game-side client. See docs/spec.md section 6 and docs/client.md.
 *
 * Thread-safe. Public calls only touch in-memory state under a mutex; a worker
 * thread performs all network and disk I/O. Strings are UTF-8 and copied. */
#ifndef RCOMP_H
#define RCOMP_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define RCOMP_ABI_VERSION 1
#define RCOMP_VERSION_STRING "1.0.0"

#if defined(RCOMP_EXPORT_SYMBOLS)
#  if defined(_WIN32)
#    define RCOMP_API __declspec(dllexport)
#  else
#    define RCOMP_API __attribute__((visibility("default")))
#  endif
#else
#  define RCOMP_API
#endif

/* Errors are negative. */
#define RCOMP_OK 0
#define RCOMP_ERR_STATE (-1)       /* not initialised, already initialised, wrong state */
#define RCOMP_ERR_ARG (-2)         /* bad argument or id */
#define RCOMP_ERR_NOMEM (-3)
#define RCOMP_ERR_IO (-4)
#define RCOMP_ERR_LIMIT (-5)       /* too many definitions, buffer too small, image too large */
#define RCOMP_ERR_RATE (-6)        /* screenshot rate limit */
#define RCOMP_ERR_NO_TRANSPORT (-7)

#define RCOMP_SHOT_MANUAL 0
#define RCOMP_SHOT_AUTO 1

#define RCOMP_PAIR_NONE 0
#define RCOMP_PAIR_PENDING 1  /* code/url empty while the server is still being asked */
#define RCOMP_PAIR_PAIRED 2
#define RCOMP_PAIR_EXPIRED 3
#define RCOMP_PAIR_ERROR 4

#define RCOMP_LOG_DEBUG 0
#define RCOMP_LOG_INFO 1
#define RCOMP_LOG_WARN 2
#define RCOMP_LOG_ERROR 3

typedef struct rcomp_transport {
  /* Blocking POST of a JSON body; returns HTTP status (0 on transport error)
     and writes a malloc'd response body the library frees with free_body.
     Called from the worker thread only. */
  int (*post_json)(void* user, const char* url, const char* body, size_t len,
                   char** out_body, size_t* out_len);
  void (*free_body)(void* user, char* body);
  void* user;
} rcomp_transport;

typedef struct rcomp_config {
  uint32_t struct_size;      /* sizeof(rcomp_config) */
  const char* server_url;    /* "https://companion.example.com" */
  const char* game_id;
  const char* game_version;
  const char* platform;      /* "win-amd64", "android-arm64", ... */
  const char* device_name;   /* NULL: hostname */
  const char* data_dir;      /* writable; token + spool live here. NULL: no persistence */
  const rcomp_transport* transport; /* NULL: built-in (WinHTTP / libcurl) */
  void (*log)(void* user, int level, const char* msg); /* any thread; do not call rcomp from it */
  void* log_user;
  int shot_max_dim;          /* 0: 960 */
  int shot_max_bytes;        /* 0: 120 KiB */
} rcomp_config;

RCOMP_API int rcomp_abi_version(void);
/* The built-in transport (WinHTTP / libcurl), or NULL when none was compiled in.
   Lets a host wrap it, e.g. to use its own HTTPS client for https and this for http. */
RCOMP_API const rcomp_transport* rcomp_builtin_transport(void);
RCOMP_API int rcomp_init(const rcomp_config* cfg);
RCOMP_API void rcomp_shutdown(void);   /* flushes one last delta sync (2 s budget) */

/* pairing */
RCOMP_API int rcomp_pair_begin(void);  /* RCOMP_ERR_STATE when already paired */
typedef struct rcomp_pair_info {
  int state;
  char code[16];        /* "XXXX-XXXX" */
  char url[512];
  char user_name[128];  /* when PAIRED */
  int expires_in;       /* seconds left while PENDING */
} rcomp_pair_info;
RCOMP_API int rcomp_pair_get(rcomp_pair_info* out);
RCOMP_API int rcomp_unpair(void);
RCOMP_API int rcomp_is_paired(void);

/* definitions (runtime catalogue). ids match ^[a-z0-9_.:-]{1,64}$ */
RCOMP_API int rcomp_define_category(const char* id, const char* title, int order);
RCOMP_API int rcomp_define_milestone(const char* id, const char* title, const char* desc,
                                     const char* category, int total, int secret, int order);
RCOMP_API int rcomp_define_stat(const char* id, const char* title, const char* unit,
                                const char* category, int order);
RCOMP_API int rcomp_define_achievement(const char* id, const char* title, const char* desc,
                                       int gamerscore, int secret);

/* state */
RCOMP_API int rcomp_set_milestone(const char* id, int done, int progress);
RCOMP_API int rcomp_set_stat_i64(const char* id, int64_t v);
RCOMP_API int rcomp_set_stat_f64(const char* id, double v);
RCOMP_API int rcomp_add_stat_i64(const char* id, int64_t delta);
RCOMP_API int rcomp_set_achievement(const char* id, int unlocked, int64_t unlocked_at); /* 0: now */
/* map_id NULL or "": label-only location (games without maps). */
RCOMP_API int rcomp_set_location(const char* map_id, double x, double y, const char* label);
RCOMP_API int rcomp_set_session_label(const char* label);

/* screenshots: capture must happen on the host's render thread, so the host
   polls rcomp_poll_capture_request() each frame and, when it returns 1,
   reads back the frame and hands RGBA8 to rcomp_submit_screenshot_rgba.
   A negative stride means rows are stored bottom-up (first row in memory is
   the bottom row; |stride| is the pitch), as returned by glReadPixels. */
RCOMP_API int rcomp_request_screenshot(int kind, const char* trigger, const char* caption);
RCOMP_API int rcomp_poll_capture_request(int* kind, char* trigger, size_t tlen,
                                         char* caption, size_t clen);
RCOMP_API int rcomp_submit_screenshot_rgba(const uint8_t* rgba, int w, int h, int stride,
                                           int kind, const char* trigger, const char* caption);

/* QR helper for the host's pairing UI (nayuki qrcodegen, vendored).
   Writes size*size bytes row-major (1 = dark, no quiet zone) and sets
   *out_size. `modules` must hold max_size*max_size bytes. Returns
   RCOMP_ERR_LIMIT (with *out_size set) when the code needs a larger side. */
RCOMP_API int rcomp_qr_encode(const char* text, uint8_t* modules, int max_size, int* out_size);

/* status for an overlay */
typedef struct rcomp_status {
  int paired;
  int online;
  int64_t last_sync;     /* unix seconds of the last acknowledged sync, 0 if none */
  int pending_shots;
  int auto_left;         /* from the last sync reply, -1 unknown (informational) */
  int manual_left;
  char last_error[128];
} rcomp_status;
RCOMP_API int rcomp_get_status(rcomp_status* out);

#ifdef __cplusplus
}
#endif
#endif
