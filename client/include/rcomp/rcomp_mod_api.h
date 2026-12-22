/* Function-pointer access to rcomp for mods and plugins that do not link the
 * library. The host executable must be built with RCOMP_EXPORT_SYMBOLS=ON.
 *
 *   rcomp_mod_api api;
 *   if (rcomp_mod_resolve(&api) == 0) api.set_stat_i64("kills", 12);
 */
#ifndef RCOMP_MOD_API_H
#define RCOMP_MOD_API_H

#if !defined(_WIN32) && !defined(_GNU_SOURCE)
#  define _GNU_SOURCE /* RTLD_DEFAULT on glibc; harmless if already included */
#endif
#include <string.h>

#include "rcomp.h"

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  include <windows.h>
#  define RC_MOD_SYM(name) ((void*)GetProcAddress(GetModuleHandleA(NULL), (name)))
#else
#  include <dlfcn.h>
#  define RC_MOD_SYM(name) dlsym(RTLD_DEFAULT, (name))
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef int (*rcomp_abi_version_fn)(void);
typedef const rcomp_transport* (*rcomp_builtin_transport_fn)(void);
typedef int (*rcomp_init_fn)(const rcomp_config* cfg);
typedef void (*rcomp_shutdown_fn)(void);
typedef int (*rcomp_pair_begin_fn)(void);
typedef int (*rcomp_pair_get_fn)(rcomp_pair_info* out);
typedef int (*rcomp_unpair_fn)(void);
typedef int (*rcomp_is_paired_fn)(void);
typedef int (*rcomp_define_category_fn)(const char* id, const char* title, int order);
typedef int (*rcomp_define_milestone_fn)(const char* id, const char* title, const char* desc, const char* category, int total, int secret, int order);
typedef int (*rcomp_define_stat_fn)(const char* id, const char* title, const char* unit, const char* category, int order);
typedef int (*rcomp_define_achievement_fn)(const char* id, const char* title, const char* desc, int gamerscore, int secret);
typedef int (*rcomp_set_milestone_fn)(const char* id, int done, int progress);
typedef int (*rcomp_set_stat_i64_fn)(const char* id, int64_t v);
typedef int (*rcomp_set_stat_f64_fn)(const char* id, double v);
typedef int (*rcomp_add_stat_i64_fn)(const char* id, int64_t delta);
typedef int (*rcomp_set_achievement_fn)(const char* id, int unlocked, int64_t unlocked_at);
typedef int (*rcomp_set_location_fn)(const char* map_id, double x, double y, const char* label);
typedef int (*rcomp_set_location_heading_fn)(const char* map_id, double x, double y, double heading, const char* label);
typedef int (*rcomp_set_actors_fn)(const rcomp_actor* actors, int count);
typedef int (*rcomp_set_flags_fn)(int first, const uint8_t* bits, int byte_count);
typedef int (*rcomp_set_inventory_fn)(const rcomp_item* items, int item_count, const rcomp_holder* holders, int holder_count);
typedef int (*rcomp_clear_inventory_fn)(void);
typedef int (*rcomp_set_album_fn)(const rcomp_album_entry* entries, int count);
typedef int (*rcomp_clear_album_fn)(void);
typedef int (*rcomp_album_wants_image_fn)(const char* key);
typedef int (*rcomp_submit_album_image_rgba_fn)(const char* key, const uint8_t* rgba, int w, int h, int stride);
typedef int (*rcomp_set_blob_fn)(const char* name, const void* data, size_t len);
typedef int (*rcomp_clear_blob_fn)(const char* name);
typedef int (*rcomp_set_relay_fn)(const char* name, const void* data, size_t len);
typedef int (*rcomp_clear_relay_fn)(const char* name);
typedef int (*rcomp_set_session_label_fn)(const char* label);
typedef int (*rcomp_set_variant_fn)(const char* variant);
typedef int (*rcomp_request_screenshot_fn)(int kind, const char* trigger, const char* caption);
typedef int (*rcomp_poll_capture_request_fn)(int* kind, char* trigger, size_t tlen, char* caption, size_t clen);
typedef int (*rcomp_submit_screenshot_rgba_fn)(const uint8_t* rgba, int w, int h, int stride, int kind, const char* trigger, const char* caption);
typedef int (*rcomp_qr_encode_fn)(const char* text, uint8_t* modules, int max_size, int* out_size);
typedef int (*rcomp_get_status_fn)(rcomp_status* out);

typedef int (*rcomp_abi_minor_fn)(void);
typedef int (*rcomp_request_screenshot_ex_fn)(int kind, const char* trigger, const char* caption, const char* variant);
typedef int (*rcomp_poll_capture_request_ex_fn)(int* kind, char* trigger, size_t tlen, char* caption, size_t clen, char* variant, size_t vlen);
typedef int (*rcomp_submit_screenshot_rgba_ex_fn)(const uint8_t* rgba, int w, int h, int stride, int kind, const char* trigger, const char* caption, const char* variant);
typedef int (*rcomp_set_request_handler_fn)(const char* type, rcomp_request_fn fn, void* user);
typedef int (*rcomp_respond_fn)(const char* request_id, int ok, const char* data_json);
typedef int (*rcomp_set_playing_fn)(int playing);
typedef int (*rcomp_get_live_fn)(int* live, int* playing);
typedef int (*rcomp_set_stat_breakdown_fn)(const char* id, const char* key, double value);
typedef int (*rcomp_add_stat_breakdown_fn)(const char* id, const char* key, double delta);
typedef int (*rcomp_fetch_catalogue_fn)(void);
typedef int (*rcomp_fetch_server_state_fn)(void);
typedef int (*rcomp_get_json_fn)(char* buf, size_t len, size_t* needed);
typedef int (*rcomp_get_catalogue_version_fn)(char* buf, size_t len);
typedef int (*rcomp_set_fetch_callback_fn)(rcomp_fetch_fn fn, void* user);
typedef int (*rcomp_get_ignored_fn)(int* milestones, int* stats, int* achievements);

typedef struct rcomp_mod_api {
  rcomp_abi_version_fn abi_version;
  rcomp_builtin_transport_fn builtin_transport;
  rcomp_init_fn init;
  rcomp_shutdown_fn shutdown;
  rcomp_pair_begin_fn pair_begin;
  rcomp_pair_get_fn pair_get;
  rcomp_unpair_fn unpair;
  rcomp_is_paired_fn is_paired;
  rcomp_define_category_fn define_category;
  rcomp_define_milestone_fn define_milestone;
  rcomp_define_stat_fn define_stat;
  rcomp_define_achievement_fn define_achievement;
  rcomp_set_milestone_fn set_milestone;
  rcomp_set_stat_i64_fn set_stat_i64;
  rcomp_set_stat_f64_fn set_stat_f64;
  rcomp_add_stat_i64_fn add_stat_i64;
  rcomp_set_achievement_fn set_achievement;
  rcomp_set_location_fn set_location;
  rcomp_set_session_label_fn set_session_label;
  rcomp_request_screenshot_fn request_screenshot;
  rcomp_poll_capture_request_fn poll_capture_request;
  rcomp_submit_screenshot_rgba_fn submit_screenshot_rgba;
  rcomp_qr_encode_fn qr_encode;
  rcomp_get_status_fn get_status;
  /* ABI minor 1: NULL when the host's rcomp is older, check before calling. */
  rcomp_abi_minor_fn abi_minor;
  rcomp_request_screenshot_ex_fn request_screenshot_ex;
  rcomp_poll_capture_request_ex_fn poll_capture_request_ex;
  rcomp_submit_screenshot_rgba_ex_fn submit_screenshot_rgba_ex;
  rcomp_set_request_handler_fn set_request_handler;
  rcomp_respond_fn respond;
  rcomp_set_playing_fn set_playing;
  rcomp_get_live_fn get_live;
  /* ABI minor 2: NULL when the host's rcomp is older, check before calling. */
  rcomp_set_stat_breakdown_fn set_stat_breakdown;
  rcomp_add_stat_breakdown_fn add_stat_breakdown;
  rcomp_fetch_catalogue_fn fetch_catalogue;
  rcomp_fetch_server_state_fn fetch_server_state;
  rcomp_get_json_fn get_catalogue_json;
  rcomp_get_json_fn get_server_state_json;
  rcomp_get_catalogue_version_fn get_catalogue_version;
  rcomp_set_fetch_callback_fn set_fetch_callback;
  rcomp_get_ignored_fn get_ignored;
  /* ABI minor 3: NULL on an older host. */
  rcomp_set_location_heading_fn set_location_heading;
  /* ABI minor 5: NULL on an older host. */
  rcomp_set_actors_fn set_actors;
  rcomp_set_flags_fn set_flags;
  /* ABI minor 6: NULL on an older host. */
  rcomp_set_variant_fn set_variant;
  /* ABI minor 8: NULL on an older host. */
  rcomp_set_inventory_fn set_inventory;
  rcomp_clear_inventory_fn clear_inventory;
  /* ABI minor 9: NULL on an older host. */
  rcomp_set_album_fn set_album;
  rcomp_clear_album_fn clear_album;
  rcomp_album_wants_image_fn album_wants_image;
  rcomp_submit_album_image_rgba_fn submit_album_image_rgba;
  /* ABI minor 10: NULL on an older host. */
  rcomp_set_blob_fn set_blob;
  rcomp_clear_blob_fn clear_blob;
  rcomp_set_relay_fn set_relay;
  rcomp_clear_relay_fn clear_relay;
} rcomp_mod_api;

/* Returns 0 when every symbol resolved and the ABI version matches. On
 * failure *out is zeroed, so check the result before calling through it. */
static inline int rcomp_mod_resolve(rcomp_mod_api* out) {
  int missing = 0;
  void* sym;
  if (!out) return -1;
  memset(out, 0, sizeof(*out));
#define RC_MOD_BIND(field, name) \
  do { sym = RC_MOD_SYM(name); if (sym) memcpy(&(field), &sym, sizeof(sym)); else missing++; } while (0)
  RC_MOD_BIND(out->abi_version, "rcomp_abi_version");
  RC_MOD_BIND(out->builtin_transport, "rcomp_builtin_transport");
  RC_MOD_BIND(out->init, "rcomp_init");
  RC_MOD_BIND(out->shutdown, "rcomp_shutdown");
  RC_MOD_BIND(out->pair_begin, "rcomp_pair_begin");
  RC_MOD_BIND(out->pair_get, "rcomp_pair_get");
  RC_MOD_BIND(out->unpair, "rcomp_unpair");
  RC_MOD_BIND(out->is_paired, "rcomp_is_paired");
  RC_MOD_BIND(out->define_category, "rcomp_define_category");
  RC_MOD_BIND(out->define_milestone, "rcomp_define_milestone");
  RC_MOD_BIND(out->define_stat, "rcomp_define_stat");
  RC_MOD_BIND(out->define_achievement, "rcomp_define_achievement");
  RC_MOD_BIND(out->set_milestone, "rcomp_set_milestone");
  RC_MOD_BIND(out->set_stat_i64, "rcomp_set_stat_i64");
  RC_MOD_BIND(out->set_stat_f64, "rcomp_set_stat_f64");
  RC_MOD_BIND(out->add_stat_i64, "rcomp_add_stat_i64");
  RC_MOD_BIND(out->set_achievement, "rcomp_set_achievement");
  RC_MOD_BIND(out->set_location, "rcomp_set_location");
  RC_MOD_BIND(out->set_session_label, "rcomp_set_session_label");
  RC_MOD_BIND(out->request_screenshot, "rcomp_request_screenshot");
  RC_MOD_BIND(out->poll_capture_request, "rcomp_poll_capture_request");
  RC_MOD_BIND(out->submit_screenshot_rgba, "rcomp_submit_screenshot_rgba");
  RC_MOD_BIND(out->qr_encode, "rcomp_qr_encode");
  RC_MOD_BIND(out->get_status, "rcomp_get_status");
#undef RC_MOD_BIND
  /* Newer symbols are optional so an older host still resolves. */
#define RC_MOD_OPT(field, name) \
  do { sym = RC_MOD_SYM(name); if (sym) memcpy(&(field), &sym, sizeof(sym)); } while (0)
  RC_MOD_OPT(out->abi_minor, "rcomp_abi_minor");
  RC_MOD_OPT(out->request_screenshot_ex, "rcomp_request_screenshot_ex");
  RC_MOD_OPT(out->poll_capture_request_ex, "rcomp_poll_capture_request_ex");
  RC_MOD_OPT(out->submit_screenshot_rgba_ex, "rcomp_submit_screenshot_rgba_ex");
  RC_MOD_OPT(out->set_request_handler, "rcomp_set_request_handler");
  RC_MOD_OPT(out->respond, "rcomp_respond");
  RC_MOD_OPT(out->set_playing, "rcomp_set_playing");
  RC_MOD_OPT(out->get_live, "rcomp_get_live");
  RC_MOD_OPT(out->set_stat_breakdown, "rcomp_set_stat_breakdown");
  RC_MOD_OPT(out->add_stat_breakdown, "rcomp_add_stat_breakdown");
  RC_MOD_OPT(out->fetch_catalogue, "rcomp_fetch_catalogue");
  RC_MOD_OPT(out->fetch_server_state, "rcomp_fetch_server_state");
  RC_MOD_OPT(out->get_catalogue_json, "rcomp_get_catalogue_json");
  RC_MOD_OPT(out->get_server_state_json, "rcomp_get_server_state_json");
  RC_MOD_OPT(out->get_catalogue_version, "rcomp_get_catalogue_version");
  RC_MOD_OPT(out->set_fetch_callback, "rcomp_set_fetch_callback");
  RC_MOD_OPT(out->get_ignored, "rcomp_get_ignored");
  RC_MOD_OPT(out->set_location_heading, "rcomp_set_location_heading");
  RC_MOD_OPT(out->set_actors, "rcomp_set_actors");
  RC_MOD_OPT(out->set_flags, "rcomp_set_flags");
  RC_MOD_OPT(out->set_variant, "rcomp_set_variant");
  RC_MOD_OPT(out->set_inventory, "rcomp_set_inventory");
  RC_MOD_OPT(out->clear_inventory, "rcomp_clear_inventory");
  RC_MOD_OPT(out->set_album, "rcomp_set_album");
  RC_MOD_OPT(out->clear_album, "rcomp_clear_album");
  RC_MOD_OPT(out->album_wants_image, "rcomp_album_wants_image");
  RC_MOD_OPT(out->submit_album_image_rgba, "rcomp_submit_album_image_rgba");
  RC_MOD_OPT(out->set_blob, "rcomp_set_blob");
  RC_MOD_OPT(out->clear_blob, "rcomp_clear_blob");
  RC_MOD_OPT(out->set_relay, "rcomp_set_relay");
  RC_MOD_OPT(out->clear_relay, "rcomp_clear_relay");
#undef RC_MOD_OPT
  if (missing || out->abi_version() != RCOMP_ABI_VERSION) {
    memset(out, 0, sizeof(*out));
    return -1;
  }
  return 0;
}

#ifdef __cplusplus
}
#endif
#endif
