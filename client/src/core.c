/* Public API, state, sync, pairing and the worker thread.
 * One translation unit so exporting the public symbols from a host
 * executable pulls in everything with a single reference. */
#include <ctype.h>
#include <inttypes.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "internal.h"
#include "platform.h"
#include "qrcodegen/qrcodegen.h"

#define RC_MAXQ RC_SPOOL_MAX
#define RC_MAX_CAT 64
#define RC_MAX_MS 2000
#define RC_MAX_STAT 500
#define RC_MAX_ACH 500
#define RC_SYNC_DEFAULT_MS 15000
#define RC_SHOT_GAP_MS 10000 /* server allows 6 uploads per minute */
#define RC_SHOT_UI_BYTES (400 * 1024) /* default UI layer PNG budget */
#define RC_FINAL_FLUSH_MS 2000
#define RC_PING_DEFAULT_S 30
#define RC_MAX_RESP 32
#define RC_RESP_PER_CALL 10  /* server limit per ping or sync */
#define RC_RESP_MAX_DATA 4000 /* server caps the whole {ok,data} at 4096 */
#define RC_RESP_TTL_MS 90000
#define RC_SHOT_REQ_TIMEOUT_MS 45000
#define RC_MAX_HANDLERS 16
#define RC_MAX_BD_KEYS 1000
#define RC_FETCH_CAT 1
#define RC_FETCH_STATE 2
#define RC_LIVE_TIMEOUT_MS 3000
#define RC_LIVE_MIN_GAP_MS 100

/* ---- small helpers ---- */

typedef struct {
  void* p;
  int n, cap;
} vec;

static void* vec_add(vec* v, size_t esz) {
  if (v->n == v->cap) {
    int nc = v->cap ? v->cap * 2 : 16;
    void* np = realloc(v->p, (size_t)nc * esz);
    if (!np) return NULL;
    v->p = np;
    v->cap = nc;
  }
  void* e = (char*)v->p + (size_t)v->n * esz;
  memset(e, 0, esz);
  v->n++;
  return e;
}

/* Every element starts with its char id[] key. */
static void* vec_find(const vec* v, size_t esz, const char* id) {
  for (int i = 0; i < v->n; i++) {
    char* e = (char*)v->p + (size_t)i * esz;
    if (strcmp(e, id) == 0) return e;
  }
  return NULL;
}

#define VEC_AT(T, v, i) (&((T*)(v).p)[i])

static void cpy(char* dst, size_t cap, const char* src) {
  size_t n = src ? strlen(src) : 0;
  if (n >= cap) {
    n = cap - 1;
    while (n > 0 && ((unsigned char)src[n] & 0xC0) == 0x80) n--; /* do not split UTF-8 */
  }
  if (n) memcpy(dst, src, n);
  dst[n] = 0;
}

static int valid_id(const char* id) {
  size_t n = id ? strlen(id) : 0;
  if (n < 1 || n > 64) return 0;
  for (size_t i = 0; i < n; i++) {
    char c = id[i];
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == ':' || c == '-'))
      return 0;
  }
  return 1;
}

/* ---- state ---- */

typedef struct { char id[65]; char title[129]; int order; } cat_def;
typedef struct {
  char id[65], title[129], desc[513], category[65];
  int total, secret, order;
} ms_def;
typedef struct { char id[65], title[129], unit[17], category[65]; int order; } stat_def;
typedef struct { char id[65], title[129], desc[513]; int gamerscore, secret; } ach_def;

typedef struct { int done, progress; int64_t at; } ms_v;
typedef struct { char id[65]; ms_v cur, ack; int ack_valid; } ms_st;
typedef struct { int isf; int64_t i; double f; } stat_v;
/* One key of a breakdown stat; "group/key" when grouped. */
typedef struct { char key[130]; double cur, ack; int ack_valid; } bd_ent;
typedef struct {
  char id[65];
  stat_v cur, ack;
  int ack_valid;
  int isbd; /* breakdown stats use bd instead of cur/ack */
  bd_ent* bd;
  int nbd, cbd;
} stat_st;
typedef struct { int unlocked; int64_t at; } ach_v;
typedef struct { char id[65]; ach_v cur, ack; int ack_valid; } ach_st;
#define RC_MAX_ACTORS 96
#define RC_MAX_FLAG_BYTES 4096
#define RC_MAX_INV_ITEMS 2048
#define RC_MAX_INV_HOLDERS 64
#define RC_MAX_INV_SLOTS 16
#define RC_MAX_ALBUM 64
#define RC_MAX_AKEYS 128  /* uploaded keys remembered, oldest forgotten first */
#define RC_MAXA 8         /* album images waiting to upload */
#define RC_MAX_BLOBS 8
#define RC_MAX_BLOB_BYTES (128 * 1024) /* all blobs together */
#define RC_ALBUM_GAP_MS 5000
typedef struct { char id[33]; double x, y, heading; int has_heading; char kind[17]; char label[65]; } act_v;
typedef struct {
  char map_id[65];
  double x, y;
  int has_heading;
  double heading;
  char label[129];
  int has_actors; /* set once rcomp_set_actors was called, even with none */
  int nact;
  act_v act[RC_MAX_ACTORS]; /* other moving things on the same map */
} loc_v;
typedef struct { int first, n; uint8_t bits[RC_MAX_FLAG_BYTES]; } flags_v;
typedef struct { int playing; char label[129]; char variant[17]; } sess_v;

enum { ITEM_RAW, ITEM_ENCODING, ITEM_READY };
typedef struct {
  unsigned id;
  int state;
  rc_shot s;
  uint8_t* rgb;
  uint8_t* ui_rgba; /* optional UI layer at rw x rh, straight alpha */
  int rw, rh;
  char path[400];
} qitem;

/* A named binary document (spec 4.4). set: 0 unset, 1 value, 2 cleared (sends null).
   A restart begins with a full sync, so what was acked is not kept on disk. ack_data is
   what the server has, to send only what changed in it; NULL when not known. */
typedef struct {
  char name[33];
  uint8_t* data;
  size_t n;
  uint64_t hash, ack_hash;
  uint8_t* ack_data;
  size_t ack_n;
  int set, ack_valid, ack_null;
  /* In state.relay (spec 4.4a) by its SHA-256; the bytes only when a reply asks for them. */
  int relay, relay_send, relay_refused;
  char sha[65];
} blob_st;

/* One album picture on its way to the server. */
typedef struct {
  unsigned id;
  int state;
  char key[65];
  int64_t taken_at;
  uint8_t* rgb; /* ITEM_RAW, at w x h */
  int w, h;
  uint8_t* jpg; /* ITEM_READY */
  size_t jpg_len;
  char path[400];
} aitem;

typedef struct {
  int kind;
  char trigger[256], caption[256], variant[20];
  char req_id[40]; /* set for remote requests, which answer when uploaded */
} creq_t;

typedef struct {
  char id[40];
  int ok;
  char* data; /* malloc'd JSON value */
  int64_t at;
} resp_t;

/* A remote screenshot request waiting for capture and upload. */
enum { SREQ_WAIT, SREQ_GRANTED, SREQ_SUBMITTED };
typedef struct {
  char id[40], variant[20];
  int state;
  unsigned item_id;
  int64_t deadline;
} sreq_t;

typedef struct {
  char type[40];
  rcomp_request_fn fn;
  void* user;
} handler_t;

static handler_t HND[RC_MAX_HANDLERS]; /* guarded by MU; survives init/shutdown */
static int NHND;

static rcomp_fetch_fn FETCH_FN; /* guarded by MU; survives init/shutdown */
static void* FETCH_USER;

static rc_mutex MU = RC_MUTEX_INIT;
static rc_cond CV = RC_COND_INIT;

static struct G {
  int inited, stopping, worker_done, abandoned;
  rc_thread th;

  char server_url[256], game_id[65], game_version[64], platform[64], device_name[128];
  char data_dir[400], spool_dir[420], file_path[420], cat_path[420];
  int persist;
  rcomp_transport tp;
  void (*log)(void*, int, const char*);
  void* log_user;
  int cfg_max_dim, cfg_max_bytes, max_dim, max_bytes, max_ui_bytes;

  char token[96], install_id[40];
  int persist_req;

  int pair_state, pair_req, unpair_req;
  char pair_code[16], pair_code_raw[16], pair_secret[80], pair_url[512], user_name[128];
  int64_t pair_expires_ms, next_poll_at;
  int poll_ms;
  char unpair_token[96];

  vec cats, mdefs, sdefs, adefs;
  vec ms, stats, achs;
  loc_v loc, loc_ack;
  int loc_set, loc_ack_valid;
  flags_v flags, flags_ack;
  int flags_set, flags_ack_valid;
  /* Canonical inventory object text. inv_set: 0 unset, 1 value, 2 cleared (sends null). */
  char *inv, *inv_ack;
  int inv_set, inv_ack_valid;
  /* Same for the album array text. */
  char *alb, *alb_ack;
  int alb_set, alb_ack_valid;
  blob_st blobs[RC_MAX_BLOBS];
  int nblobs;
  int blob_patch; /* the server takes patches */
  char akeys[RC_MAX_AKEYS][65]; /* keys the server holds an image for */
  int nakeys;
  aitem aq[RC_MAXA];
  int naq;
  unsigned next_aitem_id;
  int64_t next_aupload_at;
  sess_v sess, sess_ack;
  int sess_set, sess_ack_valid;
  int dirty, need_full;

  int64_t next_sync_at, next_upload_at, last_sync_mono;
  int next_sync_ms, fail;

  int playing, live, ping_now, pfail, resp_inflight;
  int64_t next_ping_at;
  int next_ping_ms;
  /* The server's time less rc_mono_ms(), right to within half of clock_rtt. */
  int64_t clock_off, clock_rtt;
  int clock_set;
  resp_t resp[RC_MAX_RESP];
  int nresp;
  sreq_t sreq[RC_MAXQ];
  int nsreq;

  qitem q[RC_MAXQ];
  int nq;
  unsigned next_item_id;
  creq_t creq[RC_MAXQ];
  int ncreq;
  int64_t last_shot[2];
  int grants[2];
  char trash[16][400];
  int ntrash;

  /* catalogue and server state as last fetched (raw reply bodies) */
  char* cat_json;
  size_t cat_len;
  char cat_ver[24];
  char* st_json;
  size_t st_len;
  char srv_cat_ver[24], auto_ver[24];
  int fetch_req, fetch_fail, cat_persist_req;
  int64_t next_fetch_at;
  int ign_ms, ign_st, ign_ach;

  int online;
  int64_t last_sync;
  int auto_left, manual_left;
  char last_error[128];
} G;

static char* dupstr(const char* s) {
  size_t n = strlen(s);
  char* p = (char*)malloc(n + 1);
  if (p) memcpy(p, s, n + 1);
  return p;
}

static void free_state(void) {
  for (int i = 0; i < G.stats.n; i++) free(VEC_AT(stat_st, G.stats, i)->bd);
  free(G.ms.p);
  free(G.stats.p);
  free(G.achs.p);
  free(G.cat_json);
  free(G.st_json);
  free(G.inv);
  free(G.inv_ack);
  free(G.alb);
  free(G.alb_ack);
  for (int i = 0; i < G.nblobs; i++) {
    free(G.blobs[i].data);
    free(G.blobs[i].ack_data);
  }
  for (int i = 0; i < G.naq; i++) {
    free(G.aq[i].rgb);
    free(G.aq[i].jpg);
  }
}

static void logmsg(int level, const char* fmt, ...) {
  char msg[256];
  va_list ap;
  if (!G.log) return;
  va_start(ap, fmt);
  vsnprintf(msg, sizeof(msg), fmt, ap);
  va_end(ap);
  G.log(G.log_user, level, msg);
}

static void set_error(const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(G.last_error, sizeof(G.last_error), fmt, ap);
  va_end(ap);
}

static int ms_eq(const ms_v* a, const ms_v* b) { return a->done == b->done && a->progress == b->progress && a->at == b->at; }
static int stat_eq(const stat_v* a, const stat_v* b) {
  return a->isf == b->isf && (a->isf ? a->f == b->f : a->i == b->i);
}
static int ach_eq(const ach_v* a, const ach_v* b) { return a->unlocked == b->unlocked && a->at == b->at; }
static int act_eq(const act_v* a, const act_v* b) {
  return a->x == b->x && a->y == b->y && a->has_heading == b->has_heading && (!a->has_heading || a->heading == b->heading) &&
         strcmp(a->id, b->id) == 0 && strcmp(a->kind, b->kind) == 0 && strcmp(a->label, b->label) == 0;
}
static int flags_eq(const flags_v* a, const flags_v* b) {
  return a->first == b->first && a->n == b->n && memcmp(a->bits, b->bits, (size_t)a->n) == 0;
}
static int loc_eq(const loc_v* a, const loc_v* b) {
  if (a->nact != b->nact || a->has_actors != b->has_actors) return 0;
  for (int i = 0; i < a->nact; i++)
    if (!act_eq(&a->act[i], &b->act[i])) return 0;
  return a->x == b->x && a->y == b->y && a->has_heading == b->has_heading && (!a->has_heading || a->heading == b->heading) &&
         strcmp(a->map_id, b->map_id) == 0 && strcmp(a->label, b->label) == 0;
}
static int sess_eq(const sess_v* a, const sess_v* b) { return a->playing == b->playing && strcmp(a->label, b->label) == 0 && strcmp(a->variant, b->variant) == 0; }

static void trash_path(const char* path) {
  if (!path[0]) return;
  if (G.ntrash < 16) snprintf(G.trash[G.ntrash++], 400, "%s", path);
  else rc_file_remove(path);
}

static void sreq_item_gone(unsigned item_id, const char* why);

static void item_remove(int idx) {
  qitem* it = &G.q[idx];
  sreq_item_gone(it->id, "dropped");
  free(it->s.jpg);
  free(it->s.ui_png);
  free(it->rgb);
  free(it->ui_rgba);
  trash_path(it->path);
  memmove(&G.q[idx], &G.q[idx + 1], (size_t)(G.nq - idx - 1) * sizeof(qitem));
  G.nq--;
  memset(&G.q[G.nq], 0, sizeof(qitem));
}

static int item_find(unsigned id) {
  for (int i = 0; i < G.nq; i++)
    if (G.q[i].id == id) return i;
  return -1;
}

/* ---- JSON building (lock held) ---- */

enum { M_FULL, M_DELTA, M_ACKED };

static void emit_group(rc_buf* b, int* first, const char* name, rc_buf* members, int always) {
  if (!always && !members->len) {
    rc_buf_free(members);
    return;
  }
  if (!*first) rc_buf_putc(b, ',');
  *first = 0;
  rc_buf_json_str(b, name);
  rc_buf_puts(b, ":{");
  if (members->len) rc_buf_append(b, members->p, members->len);
  rc_buf_putc(b, '}');
  rc_buf_free(members);
}

/* ,"actors":[...] for a location or live body; nothing when empty. */
static void emit_actors(rc_buf* b, const loc_v* v) {
  if (!v->has_actors) return;
  rc_buf_puts(b, ",\"actors\":[");
  for (int i = 0; i < v->nact; i++) {
    const act_v* a = &v->act[i];
    if (i) rc_buf_putc(b, ',');
    rc_buf_puts(b, "{\"id\":");
    rc_buf_json_str(b, a->id);
    rc_buf_puts(b, ",\"x\":");
    rc_buf_json_f64(b, a->x);
    rc_buf_puts(b, ",\"y\":");
    rc_buf_json_f64(b, a->y);
    if (a->has_heading) {
      rc_buf_puts(b, ",\"heading\":");
      rc_buf_json_f64(b, a->heading);
    }
    if (a->kind[0]) {
      rc_buf_puts(b, ",\"kind\":");
      rc_buf_json_str(b, a->kind);
    }
    if (a->label[0]) {
      rc_buf_puts(b, ",\"label\":");
      rc_buf_json_str(b, a->label);
    }
    rc_buf_putc(b, '}');
  }
  rc_buf_putc(b, ']');
}

static void member_key(rc_buf* g, const char* id) {
  if (g->len) rc_buf_putc(g, ',');
  rc_buf_json_str(g, id);
  rc_buf_putc(g, ':');
}

enum { GRP_MS = 1, GRP_ST = 2, GRP_AC = 4, GRP_ALL = 7 };

/* What changed in a blob since the server got it (spec 4.4):
   {"from":"<hash of what it has>","patch":[offset,"<base64>",...]}. 0 when the whole is as good. */
static int emit_blob_patch(rc_buf* out, const blob_st* e) {
  enum { GAP = 16 }; /* unchanged bytes cheaper to send than a new piece */
  size_t used = 0, n = e->n;
  int first = 1;
  char sha[65];
  rc_buf b;
  if (!G.blob_patch || !e->ack_valid || e->ack_null || !e->ack_data || e->ack_n != n) return 0;
  rc_sha256_hex(e->ack_data, n, sha);
  rc_buf_init(&b);
  rc_buf_printf(&b, "{\"from\":\"%.16s\",\"patch\":[", sha);
  for (size_t i = 0; i < n;) {
    size_t end, stop;
    char* tmp;
    if (e->data[i] == e->ack_data[i]) {
      i++;
      continue;
    }
    end = i + 1;
    for (stop = end; stop < n && stop - end < GAP; stop++)
      if (e->data[stop] != e->ack_data[stop]) end = stop + 1;
    used += end - i + GAP;
    if (used > n / 2 || !(tmp = (char*)malloc(rc_b64_encoded_len(end - i) + 1))) {
      rc_buf_free(&b);
      return 0;
    }
    rc_b64_encode(e->data + i, end - i, tmp); /* no NUL */
    rc_buf_printf(&b, "%s%zu,\"", first ? "" : ",", i);
    rc_buf_append(&b, tmp, rc_b64_encoded_len(end - i));
    rc_buf_putc(&b, '"');
    free(tmp);
    first = 0;
    i = end;
  }
  rc_buf_puts(&b, "]}");
  if (b.oom || first) {
    rc_buf_free(&b);
    return 0;
  }
  rc_buf_append(out, b.p, b.len);
  rc_buf_free(&b);
  return 1;
}

static void emit_state_ex(rc_buf* b, int mode, int commit, int groups) {
  int first = 1;
  int full = mode == M_FULL;
  rc_buf g;
  rc_buf_putc(b, '{');

  rc_buf_init(&g);
  for (int i = 0; i < G.ms.n; i++) {
    ms_st* e = VEC_AT(ms_st, G.ms, i);
    int sel = (groups & GRP_MS) && (full || (mode == M_ACKED ? e->ack_valid : (!e->ack_valid || !ms_eq(&e->cur, &e->ack))));
    if (!sel) continue;
    const ms_v* v = mode == M_ACKED ? &e->ack : &e->cur;
    member_key(&g, e->id);
    rc_buf_printf(&g, "{\"done\":%s,\"progress\":%d,\"at\":", v->done ? "true" : "false", v->progress);
    rc_buf_json_i64(&g, v->at);
    rc_buf_putc(&g, '}');
    if (commit && mode != M_ACKED) {
      e->ack = e->cur;
      e->ack_valid = 1;
    }
  }
  emit_group(b, &first, "milestones", &g, full && (groups & GRP_MS));

  rc_buf_init(&g);
  for (int i = 0; i < G.stats.n; i++) {
    stat_st* e = VEC_AT(stat_st, G.stats, i);
    if (e->isbd) {
      rc_buf kb;
      if (!(groups & GRP_ST)) continue;
      rc_buf_init(&kb);
      for (int k = 0; k < e->nbd; k++) {
        bd_ent* be = &e->bd[k];
        int ksel = full || (mode == M_ACKED ? be->ack_valid : (!be->ack_valid || be->cur != be->ack));
        if (!ksel) continue;
        member_key(&kb, be->key);
        rc_buf_json_f64(&kb, mode == M_ACKED ? be->ack : be->cur);
        if (commit && mode != M_ACKED) {
          be->ack = be->cur;
          be->ack_valid = 1;
        }
      }
      if (kb.len) {
        member_key(&g, e->id);
        rc_buf_putc(&g, '{');
        rc_buf_append(&g, kb.p, kb.len);
        rc_buf_putc(&g, '}');
      }
      rc_buf_free(&kb);
      continue;
    }
    int sel = (groups & GRP_ST) && (full || (mode == M_ACKED ? e->ack_valid : (!e->ack_valid || !stat_eq(&e->cur, &e->ack))));
    if (!sel) continue;
    const stat_v* v = mode == M_ACKED ? &e->ack : &e->cur;
    member_key(&g, e->id);
    if (v->isf) rc_buf_json_f64(&g, v->f);
    else rc_buf_json_i64(&g, v->i);
    if (commit && mode != M_ACKED) {
      e->ack = e->cur;
      e->ack_valid = 1;
    }
  }
  emit_group(b, &first, "stats", &g, full && (groups & GRP_ST));

  rc_buf_init(&g);
  for (int i = 0; i < G.achs.n; i++) {
    ach_st* e = VEC_AT(ach_st, G.achs, i);
    int sel = (groups & GRP_AC) && (full || (mode == M_ACKED ? e->ack_valid : (!e->ack_valid || !ach_eq(&e->cur, &e->ack))));
    if (!sel) continue;
    const ach_v* v = mode == M_ACKED ? &e->ack : &e->cur;
    member_key(&g, e->id);
    rc_buf_printf(&g, "{\"unlocked\":%s,\"at\":", v->unlocked ? "true" : "false");
    rc_buf_json_i64(&g, v->at);
    rc_buf_putc(&g, '}');
    if (commit && mode != M_ACKED) {
      e->ack = e->cur;
      e->ack_valid = 1;
    }
  }
  emit_group(b, &first, "achievements", &g, full && (groups & GRP_AC));

  {
    int has = mode == M_ACKED ? G.loc_ack_valid : G.loc_set;
    const loc_v* v = mode == M_ACKED ? &G.loc_ack : &G.loc;
    if (has && (mode != M_DELTA || !G.loc_ack_valid || !loc_eq(&G.loc, &G.loc_ack))) {
      if (!first) rc_buf_putc(b, ',');
      first = 0;
      rc_buf_puts(b, "\"location\":{\"map_id\":");
      rc_buf_json_str(b, v->map_id);
      rc_buf_puts(b, ",\"x\":");
      rc_buf_json_f64(b, v->x);
      rc_buf_puts(b, ",\"y\":");
      rc_buf_json_f64(b, v->y);
      if (v->has_heading) {
        rc_buf_puts(b, ",\"heading\":");
        rc_buf_json_f64(b, v->heading);
      }
      rc_buf_puts(b, ",\"label\":");
      rc_buf_json_str(b, v->label);
      emit_actors(b, v);
      rc_buf_putc(b, '}');
      if (commit && mode != M_ACKED) {
        G.loc_ack = G.loc;
        G.loc_ack_valid = 1;
      }
    }
  }
  {
    int has = mode == M_ACKED ? G.flags_ack_valid : G.flags_set;
    const flags_v* v = mode == M_ACKED ? &G.flags_ack : &G.flags;
    if (has && (mode != M_DELTA || !G.flags_ack_valid || !flags_eq(&G.flags, &G.flags_ack))) {
      size_t n = rc_b64_encoded_len((size_t)v->n);
      char* tmp = (char*)malloc(n + 1);
      if (!tmp) {
        b->oom = 1;
      } else {
        rc_b64_encode(v->bits, (size_t)v->n, tmp);
        if (!first) rc_buf_putc(b, ',');
        first = 0;
        rc_buf_printf(b, "\"flags\":{\"first\":%d,\"bits\":\"", v->first);
        rc_buf_append(b, tmp, n);
        rc_buf_puts(b, "\"}");
        free(tmp);
        if (commit && mode != M_ACKED) {
          G.flags_ack = G.flags;
          G.flags_ack_valid = 1;
        }
      }
    }
  }
  if (G.inv_set) {
    int has = mode == M_ACKED ? (G.inv_ack_valid && G.inv_ack != NULL) : 1;
    const char* v = mode == M_ACKED ? G.inv_ack : (G.inv_set == 1 ? G.inv : NULL);
    const char* acked = G.inv_ack_valid ? G.inv_ack : NULL;
    int same = G.inv_ack_valid && ((!v && !acked) || (v && acked && strcmp(v, acked) == 0));
    if (has && (mode != M_DELTA || !same)) {
      if (!first) rc_buf_putc(b, ',');
      first = 0;
      rc_buf_puts(b, "\"inventory\":");
      rc_buf_puts(b, v ? v : "null");
      if (commit && mode != M_ACKED) {
        char* keep = v ? dupstr(v) : NULL;
        if (!v || keep) {
          free(G.inv_ack);
          G.inv_ack = keep;
          G.inv_ack_valid = 1;
        }
      }
    }
  }
  if (G.alb_set) {
    int has = mode == M_ACKED ? (G.alb_ack_valid && G.alb_ack != NULL) : 1;
    const char* v = mode == M_ACKED ? G.alb_ack : (G.alb_set == 1 ? G.alb : NULL);
    const char* acked = G.alb_ack_valid ? G.alb_ack : NULL;
    int same = G.alb_ack_valid && ((!v && !acked) || (v && acked && strcmp(v, acked) == 0));
    if (has && (mode != M_DELTA || !same)) {
      if (!first) rc_buf_putc(b, ',');
      first = 0;
      rc_buf_puts(b, "\"album\":");
      rc_buf_puts(b, v ? v : "null");
      if (commit && mode != M_ACKED) {
        char* keep = v ? dupstr(v) : NULL;
        if (!v || keep) {
          free(G.alb_ack);
          G.alb_ack = keep;
          G.alb_ack_valid = 1;
        }
      }
    }
  }
  /* Blobs go only in syncs: never in companion.json nor in a request's answer. */
  for (int relay = 0; relay < 2 && commit && mode != M_ACKED; relay++) {
    int any = 0;
    for (int i = 0; i < G.nblobs; i++) {
      blob_st* e = &G.blobs[i];
      int same = e->ack_valid && (e->set == 2 ? e->ack_null : !e->ack_null && e->ack_hash == e->hash);
      char* tmp = NULL;
      size_t n = 0;
      rc_buf patch;
      int patched;
      if (e->relay != relay || !e->set || (mode == M_DELTA && same)) continue;
      rc_buf_init(&patch);
      patched = !relay && e->set == 1 && mode == M_DELTA && emit_blob_patch(&patch, e);
      if (patched) {
        /* below */
      } else if (e->set == 1 && relay) {
        n = 64;
        if (!(tmp = dupstr(e->sha))) {
          b->oom = 1;
          continue;
        }
      } else if (e->set == 1) {
        n = rc_b64_encoded_len(e->n);
        if (!(tmp = (char*)malloc(n + 1))) {
          b->oom = 1;
          continue;
        }
        rc_b64_encode(e->data, e->n, tmp);
      }
      if (!any) {
        if (!first) rc_buf_putc(b, ',');
        first = 0;
        rc_buf_puts(b, relay ? "\"relay\":{" : "\"blobs\":{");
      } else {
        rc_buf_putc(b, ',');
      }
      any = 1;
      rc_buf_json_str(b, e->name);
      rc_buf_putc(b, ':');
      if (patched) {
        rc_buf_append(b, patch.p, patch.len);
      } else if (tmp) {
        rc_buf_putc(b, '"');
        rc_buf_append(b, tmp, n);
        rc_buf_putc(b, '"');
        free(tmp);
      } else {
        rc_buf_puts(b, "null");
      }
      rc_buf_free(&patch);
      free(e->ack_data);
      e->ack_data = NULL;
      if (!relay && e->set == 1 && (e->ack_data = (uint8_t*)malloc(e->n ? e->n : 1)) != NULL) {
        memcpy(e->ack_data, e->data, e->n);
        e->ack_n = e->n;
      }
      e->ack_valid = 1;
      e->ack_null = e->set == 2;
      e->ack_hash = e->hash;
    }
    if (any) rc_buf_putc(b, '}');
  }
  {
    int has = mode == M_ACKED ? G.sess_ack_valid : G.sess_set;
    const sess_v* v = mode == M_ACKED ? &G.sess_ack : &G.sess;
    if (has && (mode != M_DELTA || !G.sess_ack_valid || !sess_eq(&G.sess, &G.sess_ack))) {
      if (!first) rc_buf_putc(b, ',');
      first = 0;
      rc_buf_printf(b, "\"session\":{\"playing\":%s,\"label\":", v->playing ? "true" : "false");
      rc_buf_json_str(b, v->label);
      if (v->variant[0]) {
        rc_buf_puts(b, ",\"variant\":");
        rc_buf_json_str(b, v->variant);
      }
      rc_buf_putc(b, '}');
      if (commit && mode != M_ACKED) {
        G.sess_ack = G.sess;
        G.sess_ack_valid = 1;
      }
    }
  }
  rc_buf_putc(b, '}');
}

static void emit_state(rc_buf* b, int mode, int commit) { emit_state_ex(b, mode, commit, GRP_ALL); }

static void emit_defs(rc_buf* b) {
  rc_buf_puts(b, "{\"categories\":[");
  for (int i = 0; i < G.cats.n; i++) {
    const cat_def* d = VEC_AT(cat_def, G.cats, i);
    if (i) rc_buf_putc(b, ',');
    rc_buf_puts(b, "{\"id\":");
    rc_buf_json_str(b, d->id);
    rc_buf_puts(b, ",\"title\":");
    rc_buf_json_str(b, d->title);
    rc_buf_printf(b, ",\"order\":%d}", d->order);
  }
  rc_buf_puts(b, "],\"milestones\":[");
  for (int i = 0; i < G.mdefs.n; i++) {
    const ms_def* d = VEC_AT(ms_def, G.mdefs, i);
    if (i) rc_buf_putc(b, ',');
    rc_buf_puts(b, "{\"id\":");
    rc_buf_json_str(b, d->id);
    rc_buf_puts(b, ",\"title\":");
    rc_buf_json_str(b, d->title);
    rc_buf_puts(b, ",\"description\":");
    rc_buf_json_str(b, d->desc);
    rc_buf_puts(b, ",\"category\":");
    rc_buf_json_str(b, d->category);
    rc_buf_printf(b, ",\"total\":%d,\"secret\":%s,\"order\":%d}", d->total, d->secret ? "true" : "false", d->order);
  }
  rc_buf_puts(b, "],\"stats\":[");
  for (int i = 0; i < G.sdefs.n; i++) {
    const stat_def* d = VEC_AT(stat_def, G.sdefs, i);
    if (i) rc_buf_putc(b, ',');
    rc_buf_puts(b, "{\"id\":");
    rc_buf_json_str(b, d->id);
    rc_buf_puts(b, ",\"title\":");
    rc_buf_json_str(b, d->title);
    rc_buf_puts(b, ",\"unit\":");
    rc_buf_json_str(b, d->unit);
    rc_buf_puts(b, ",\"category\":");
    rc_buf_json_str(b, d->category);
    rc_buf_printf(b, ",\"order\":%d}", d->order);
  }
  rc_buf_puts(b, "],\"achievements\":[");
  for (int i = 0; i < G.adefs.n; i++) {
    const ach_def* d = VEC_AT(ach_def, G.adefs, i);
    if (i) rc_buf_putc(b, ',');
    rc_buf_puts(b, "{\"id\":");
    rc_buf_json_str(b, d->id);
    rc_buf_puts(b, ",\"title\":");
    rc_buf_json_str(b, d->title);
    rc_buf_puts(b, ",\"description\":");
    rc_buf_json_str(b, d->desc);
    rc_buf_printf(b, ",\"gamerscore\":%d,\"secret\":%s}", d->gamerscore, d->secret ? "true" : "false");
  }
  rc_buf_puts(b, "]}");
}

static void resp_free(resp_t* r) {
  free(r->data);
  r->data = NULL;
}

/* Appends `,"responses":[...]` for the oldest queued answers; the worker
   removes them only once the server acknowledged the call. Lock held. */
static void emit_responses(rc_buf* b) {
  int64_t now = rc_mono_ms();
  int n = 0;
  while (G.nresp > 0 && now - G.resp[0].at > RC_RESP_TTL_MS) { /* the server has expired it */
    resp_free(&G.resp[0]);
    memmove(&G.resp[0], &G.resp[1], (size_t)(G.nresp - 1) * sizeof(resp_t));
    G.nresp--;
  }
  G.resp_inflight = 0;
  for (int i = 0; i < G.nresp && n < RC_RESP_PER_CALL; i++, n++) {
    rc_buf_puts(b, n ? "," : ",\"responses\":[");
    rc_buf_puts(b, "{\"id\":");
    rc_buf_json_str(b, G.resp[i].id);
    rc_buf_printf(b, ",\"ok\":%s,\"data\":", G.resp[i].ok ? "true" : "false");
    rc_buf_puts(b, G.resp[i].data);
    rc_buf_putc(b, '}');
  }
  if (n) rc_buf_putc(b, ']');
  G.resp_inflight = n;
}

static void resp_ack(void) {
  int n = G.resp_inflight;
  if (n > G.nresp) n = G.nresp;
  for (int i = 0; i < n; i++) resp_free(&G.resp[i]);
  memmove(&G.resp[0], &G.resp[n], (size_t)(G.nresp - n) * sizeof(resp_t));
  G.nresp -= n;
  G.resp_inflight = 0;
  if (G.nresp) G.ping_now = 1; /* more than one call's worth */
}

static void build_sync_locked(int full, rc_buf* b) {
  rc_buf_puts(b, "{\"device_token\":");
  rc_buf_json_str(b, G.token);
  rc_buf_puts(b, ",\"game_id\":");
  rc_buf_json_str(b, G.game_id);
  rc_buf_puts(b, ",\"game_version\":");
  rc_buf_json_str(b, G.game_version);
  rc_buf_printf(b, ",\"full\":%s", full ? "true" : "false");
  rc_buf_printf(b, ",\"tz_offset_min\":%d", rc_tz_offset_min());
  if (full) {
    rc_buf_puts(b, ",\"definitions\":");
    emit_defs(b);
  }
  rc_buf_puts(b, ",\"state\":");
  emit_state(b, full ? M_FULL : M_DELTA, 1);
  emit_responses(b);
  rc_buf_putc(b, '}');
  G.dirty = 0;
}

int rc__build_sync(int full, rc_buf* out) {
  rc_lock(&MU);
  if (!G.inited) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  build_sync_locked(full, out);
  rc_unlock(&MU);
  return out->oom ? RCOMP_ERR_NOMEM : RCOMP_OK;
}

/* ---- persistence ---- */

/* "key" or "group/key", each part a valid id. */
static int bd_valid_key(const char* key) {
  const char* slash;
  char grp[66];
  size_t n;
  if (!key) return 0;
  slash = strchr(key, '/');
  if (!slash) return valid_id(key);
  n = (size_t)(slash - key);
  if (n < 1 || n > 64 || strchr(slash + 1, '/')) return 0;
  memcpy(grp, key, n);
  grp[n] = 0;
  return valid_id(grp) && valid_id(slash + 1);
}

static int bd_grow(stat_st* e) {
  if (e->nbd < e->cbd) return 1;
  int nc = e->cbd ? e->cbd * 2 : 8;
  bd_ent* np = (bd_ent*)realloc(e->bd, (size_t)nc * sizeof(bd_ent));
  if (!np) return 0;
  e->bd = np;
  e->cbd = nc;
  return 1;
}

static void load_state(const rj* st) {
  const rj* grp;
  if (!st) return;
  if ((grp = rj_get(st, "milestones")) && grp->t == RJ_OBJ) {
    for (size_t i = 0; i < grp->n; i++) {
      const rj* k = &grp->kids[i];
      ms_st* e;
      if (!valid_id(k->key) || G.ms.n >= RC_MAX_MS || !(e = (ms_st*)vec_add(&G.ms, sizeof(ms_st)))) continue;
      cpy(e->id, sizeof(e->id), k->key);
      e->cur.done = rj_bool(k, "done", 0);
      e->cur.progress = (int)rj_int(k, "progress", 0);
      e->cur.at = rj_int(k, "at", 0);
      e->ack = e->cur;
      e->ack_valid = 1;
    }
  }
  if ((grp = rj_get(st, "stats")) && grp->t == RJ_OBJ) {
    for (size_t i = 0; i < grp->n; i++) {
      const rj* k = &grp->kids[i];
      stat_st* e;
      if ((k->t != RJ_NUM && k->t != RJ_OBJ) || !valid_id(k->key) || G.stats.n >= RC_MAX_STAT ||
          !(e = (stat_st*)vec_add(&G.stats, sizeof(stat_st))))
        continue;
      if (k->t == RJ_OBJ) {
        cpy(e->id, sizeof(e->id), k->key);
        e->isbd = 1;
        for (size_t j = 0; j < k->n && e->nbd < RC_MAX_BD_KEYS; j++) {
          const rj* kv = &k->kids[j];
          if (kv->t != RJ_NUM || !bd_valid_key(kv->key) || !bd_grow(e)) continue;
          bd_ent* be = &e->bd[e->nbd++];
          cpy(be->key, sizeof(be->key), kv->key);
          be->cur = be->ack = kv->num;
          be->ack_valid = 1;
        }
        if (!e->nbd) { /* nothing usable */
          free(e->bd);
          G.stats.n--;
        }
        continue;
      }
      cpy(e->id, sizeof(e->id), k->key);
      e->cur.isf = !k->is_int;
      e->cur.i = k->i;
      e->cur.f = k->num;
      e->ack = e->cur;
      e->ack_valid = 1;
    }
  }
  if ((grp = rj_get(st, "achievements")) && grp->t == RJ_OBJ) {
    for (size_t i = 0; i < grp->n; i++) {
      const rj* k = &grp->kids[i];
      ach_st* e;
      if (!valid_id(k->key) || G.achs.n >= RC_MAX_ACH || !(e = (ach_st*)vec_add(&G.achs, sizeof(ach_st)))) continue;
      cpy(e->id, sizeof(e->id), k->key);
      e->cur.unlocked = rj_bool(k, "unlocked", 0);
      e->cur.at = rj_int(k, "at", 0);
      e->ack = e->cur;
      e->ack_valid = 1;
    }
  }
  if ((grp = rj_get(st, "location")) && grp->t == RJ_OBJ) {
    cpy(G.loc.map_id, sizeof(G.loc.map_id), rj_str(grp, "map_id", ""));
    cpy(G.loc.label, sizeof(G.loc.label), rj_str(grp, "label", ""));
    G.loc.x = rj_num(grp, "x", 0);
    G.loc.y = rj_num(grp, "y", 0);
    G.loc.has_heading = rj_get(grp, "heading") != NULL;
    G.loc.heading = rj_num(grp, "heading", 0);
    G.loc_set = G.loc_ack_valid = 1;
    G.loc_ack = G.loc;
  }
  if ((grp = rj_get(st, "inventory")) && grp->t == RJ_OBJ) {
    rc_buf ib;
    rc_buf_init(&ib);
    rj_dump(grp, &ib);
    if (!ib.oom) {
      G.inv = dupstr(rc_buf_cstr(&ib));
      G.inv_ack = dupstr(rc_buf_cstr(&ib));
      if (G.inv && G.inv_ack) G.inv_set = G.inv_ack_valid = 1;
    }
    rc_buf_free(&ib);
  }
  if ((grp = rj_get(st, "album")) && grp->t == RJ_ARR) {
    rc_buf ab;
    rc_buf_init(&ab);
    rj_dump(grp, &ab);
    if (!ab.oom) {
      G.alb = dupstr(rc_buf_cstr(&ab));
      G.alb_ack = dupstr(rc_buf_cstr(&ab));
      if (G.alb && G.alb_ack) G.alb_set = G.alb_ack_valid = 1;
    }
    rc_buf_free(&ab);
  }
  if ((grp = rj_get(st, "session")) && grp->t == RJ_OBJ) {
    G.sess.playing = rj_bool(grp, "playing", 0);
    cpy(G.sess.label, sizeof(G.sess.label), rj_str(grp, "label", ""));
    cpy(G.sess.variant, sizeof(G.sess.variant), rj_str(grp, "variant", ""));
    G.sess_set = G.sess_ack_valid = 1;
    G.sess_ack = G.sess;
  }
}

static void load_companion_file(void) {
  uint8_t* data = NULL;
  size_t len = 0;
  rj* j;
  if (!G.persist || rc_file_read(G.file_path, &data, &len) != 0) return;
  j = rj_parse((const char*)data, len);
  free(data);
  if (!j) return;
  cpy(G.install_id, sizeof(G.install_id), rj_str(j, "install_id", ""));
  /* A token is only valid for the server and game it was issued for. */
  if (strcmp(rj_str(j, "server_url", ""), G.server_url) == 0 && strcmp(rj_str(j, "game_id", ""), G.game_id) == 0) {
    cpy(G.token, sizeof(G.token), rj_str(j, "device_token", ""));
    cpy(G.user_name, sizeof(G.user_name), rj_str(j, "user_name", ""));
    load_state(rj_get(j, "state"));
    {
      const rj* ak = rj_get(j, "album_images");
      if (ak && ak->t == RJ_ARR)
        for (size_t i = 0; i < ak->n && G.nakeys < RC_MAX_AKEYS; i++)
          if (ak->kids[i].t == RJ_STR && valid_id(ak->kids[i].s)) cpy(G.akeys[G.nakeys++], 65, ak->kids[i].s);
    }
  }
  rj_free(j);
}

/* catalogue.json: {"server_url","game_id","catalogue":<last fetched reply>} */
static void load_catalogue_cache(void) {
  uint8_t* data = NULL;
  size_t len = 0;
  rj* j;
  const rj* c;
  rc_buf b;
  if (!G.persist || rc_file_read(G.cat_path, &data, &len) != 0) return;
  j = rj_parse((const char*)data, len);
  free(data);
  if (!j) return;
  c = rj_get(j, "catalogue");
  if (c && c->t == RJ_OBJ && strcmp(rj_str(j, "server_url", ""), G.server_url) == 0 &&
      strcmp(rj_str(j, "game_id", ""), G.game_id) == 0) {
    rc_buf_init(&b);
    rj_dump(c, &b);
    if (!b.oom && b.len) {
      G.cat_json = b.p;
      G.cat_len = b.len;
      cpy(G.cat_ver, sizeof(G.cat_ver), rj_str(c, "version", ""));
    } else {
      rc_buf_free(&b);
    }
  }
  rj_free(j);
}

static void build_companion_locked(rc_buf* b) {
  rc_buf_puts(b, "{\"v\":1,\"install_id\":");
  rc_buf_json_str(b, G.install_id);
  rc_buf_puts(b, ",\"server_url\":");
  rc_buf_json_str(b, G.server_url);
  rc_buf_puts(b, ",\"game_id\":");
  rc_buf_json_str(b, G.game_id);
  rc_buf_puts(b, ",\"device_token\":");
  rc_buf_json_str(b, G.token);
  rc_buf_puts(b, ",\"user_name\":");
  rc_buf_json_str(b, G.user_name);
  rc_buf_puts(b, ",\"state\":");
  emit_state(b, M_ACKED, 0);
  rc_buf_puts(b, ",\"album_images\":[");
  for (int i = 0; i < G.nakeys; i++) {
    if (i) rc_buf_putc(b, ',');
    rc_buf_json_str(b, G.akeys[i]);
  }
  rc_buf_puts(b, "]}\n");
}

/* ---- network helpers (no lock held) ---- */

typedef struct {
  int status;
  char* body;
  size_t len;
  rj* json;
  int ok;
  int64_t sent, rtt; /* rc_mono_ms() at the call, and the ms it took */
} reply;

static void do_post(const char* path, const char* body, size_t len, reply* r) {
  char url[400];
  memset(r, 0, sizeof(*r));
  snprintf(url, sizeof(url), "%s%s", G.server_url, path);
  r->sent = rc_mono_ms();
  r->status = G.tp.post_json(G.tp.user, url, body, len, &r->body, &r->len);
  r->rtt = rc_mono_ms() - r->sent;
  if (r->status < 0) r->status = 0;
  if (r->body && r->len) r->json = rj_parse(r->body, r->len);
  r->ok = r->status >= 200 && r->status < 300 && rj_bool(r->json, "ok", 1);
}

static void reply_free(reply* r) {
  rj_free(r->json);
  if (r->body) {
    if (G.tp.free_body) G.tp.free_body(G.tp.user, r->body);
    else free(r->body);
  }
  memset(r, 0, sizeof(*r));
}

static int64_t backoff_ms_for(int fails) {
  int n = fails < 1 ? 1 : fails;
  int64_t ms = (int64_t)RC_SYNC_DEFAULT_MS << (n > 5 ? 5 : n - 1);
  return ms > 300000 ? 300000 : ms;
}

static int64_t backoff_ms(void) { return backoff_ms_for(G.fail); }

/* ---- live location stream ----
 * Its own thread, mutex and sample slot, so the game thread never waits on
 * the network or on the sync worker: a setter copies the newest sample under
 * LMU (no I/O under it) and the thread coalesces to it. Lock order is MU then
 * LMU; the live thread never takes MU. The state is static (not in G) so a
 * thread left behind by a slow shutdown never touches freed memory. */
static rc_mutex LMU = RC_MUTEX_INIT;
static rc_cond LCV = RC_COND_INIT;
typedef int (*live_post_fn)(void*, const char*, const char*, size_t, int, char**, size_t*);
static struct {
  int running, stop; /* thread alive / asked to exit */
  int calling;       /* inside the transport, which may use host state */
  int watching, have, fail;
  int64_t next_at;
  loc_v loc;
  char url[420], token[96];
  rcomp_transport tp;
  live_post_fn timed;
  void (*abort_fn)(void*);
} LV;

static const int LIVE_BACKOFF_MS[] = {1000, 2000, 5000, 10000, 30000};

static void live_build(const loc_v* l, const char* token, rc_buf* b) {
  rc_buf_puts(b, "{\"device_token\":");
  rc_buf_json_str(b, token);
  rc_buf_puts(b, ",\"map_id\":");
  rc_buf_json_str(b, l->map_id);
  rc_buf_puts(b, ",\"x\":");
  rc_buf_json_f64(b, l->x);
  rc_buf_puts(b, ",\"y\":");
  rc_buf_json_f64(b, l->y);
  if (l->has_heading) {
    rc_buf_puts(b, ",\"heading\":");
    rc_buf_json_f64(b, l->heading);
  }
  rc_buf_puts(b, ",\"label\":");
  rc_buf_json_str(b, l->label);
  emit_actors(b, l);
  rc_buf_putc(b, '}');
}

static void live_thread(void* arg) {
  (void)arg;
  rc_lock(&LMU);
  while (!LV.stop) {
    int64_t now = rc_mono_ms();
    if (!(LV.watching && LV.token[0] && LV.have) || now < LV.next_at) {
      int w = (LV.watching && LV.have && LV.next_at > now) ? (int)(LV.next_at - now) : 500;
      rc_cond_wait_ms(&LCV, &LMU, w < 1 ? 1 : w > 500 ? 500 : w);
      continue;
    }
    {
      loc_v l = LV.loc;
      rcomp_transport tp = LV.tp;
      live_post_fn timed = LV.timed;
      char url[440], token[96];
      rc_buf b;
      char* out = NULL;
      size_t olen = 0;
      int status, watching = 0, ok;
      LV.have = 0;
      LV.calling = 1;
      snprintf(url, sizeof(url), "%s/api/v1/device/live", LV.url);
      snprintf(token, sizeof(token), "%s", LV.token);
      rc_buf_init(&b);
      live_build(&l, token, &b);
      rc_unlock(&LMU);
      if (timed) status = timed(tp.user, url, b.p, b.len, RC_LIVE_TIMEOUT_MS, &out, &olen);
      else if (tp.post_json == rc_builtin_post) status = rc_builtin_post_ms(url, b.p, b.len, RC_LIVE_TIMEOUT_MS, &out, &olen);
      else status = tp.post_json(tp.user, url, b.p, b.len, &out, &olen);
      ok = status >= 200 && status < 300;
      if (ok && out && olen) {
        rj* j = rj_parse(out, olen);
        ok = rj_bool(j, "ok", 1);
        watching = rj_bool(j, "watching", 0);
        rj_free(j);
      }
      if (out) {
        if (tp.free_body) tp.free_body(tp.user, out);
        else free(out);
      }
      rc_buf_free(&b);
      rc_lock(&LMU);
      LV.calling = 0;
      rc_cond_broadcast(&LCV);
      now = rc_mono_ms();
      if (ok) {
        LV.fail = 0;
        LV.next_at = now + RC_LIVE_MIN_GAP_MS;
        LV.watching = watching && LV.watching;
      } else {
        int n = LV.fail++;
        LV.next_at = now + LIVE_BACKOFF_MS[n > 4 ? 4 : n];
        LV.watching = 0; /* resumes when a ping or sync says so again */
      }
    }
  }
  LV.running = 0;
  rc_cond_broadcast(&LCV);
  rc_unlock(&LMU);
}

/* MU held. Mirrors the token and the server's watching hint into LV. */
static void live_refresh_locked(int watching) {
  rc_lock(&LMU);
  if (strcmp(LV.token, G.token) != 0) {
    snprintf(LV.token, sizeof(LV.token), "%s", G.token);
    LV.fail = 0;
    LV.next_at = 0;
  }
  if (watching && !LV.watching && G.loc_set) { /* first sample right away */
    LV.loc = G.loc;
    LV.have = 1;
  }
  LV.watching = watching && G.token[0];
  if (LV.watching) rc_cond_broadcast(&LCV);
  rc_unlock(&LMU);
}

/* MU held, called by the location setters. */
static void live_push_locked(const loc_v* l) {
  rc_lock(&LMU);
  LV.loc = *l;
  LV.have = 1;
  if (LV.watching) rc_cond_broadcast(&LCV);
  rc_unlock(&LMU);
}

/* MU held. Starts the thread, or revives one a slow shutdown left running. */
static void live_start_locked(const rcomp_config* c, const rcomp_transport* tp) {
  rc_thread th;
  int ext = c->struct_size >= offsetof(rcomp_config, abort_live) + sizeof(c->abort_live);
  rc_lock(&LMU);
  LV.stop = 0;
  LV.watching = LV.have = LV.fail = 0;
  LV.next_at = 0;
  LV.token[0] = 0;
  snprintf(LV.url, sizeof(LV.url), "%s", G.server_url);
  LV.tp = *tp;
  LV.timed = ext ? c->post_json_timed : NULL;
  LV.abort_fn = ext ? c->abort_live : NULL;
  if (!LV.running) {
    LV.running = 1;
    if (rc_thread_start(&th, live_thread, NULL) == 0) rc_thread_detach(&th);
    else LV.running = 0; /* no live stream; sync still works */
  }
  rc_unlock(&LMU);
}

/* No lock held. Cancels the call in flight and waits for it to leave the
 * transport, since the host may free it after shutdown. The abort is sticky,
 * so this is normally quick; the timeout bounds it otherwise. */
static void live_stop(void) {
  void (*ab)(void*);
  void* user;
  rc_lock(&LMU);
  LV.stop = 1;
  LV.watching = 0;
  ab = LV.abort_fn;
  user = LV.tp.user;
  rc_cond_broadcast(&LCV);
  rc_unlock(&LMU);
  if (ab) ab(user);
  rc_lock(&LMU);
  {
    int64_t deadline = rc_mono_ms() + RC_LIVE_TIMEOUT_MS + 500;
    while (LV.calling && rc_mono_ms() < deadline) rc_cond_wait_ms(&LCV, &LMU, 20);
  }
  rc_unlock(&LMU);
}

/* ---- presence, requests and responses (lock held unless noted) ---- */

static int shot_gap_ms(int kind) { return kind == RCOMP_SHOT_AUTO ? 0 : 5000; }

/* Lock held. */
static int shot_rate_ok(int kind, int64_t now) { return now - G.last_shot[kind] >= shot_gap_ms(kind); }

static int valid_variant(const char* v) {
  size_t n = v ? strlen(v) : 0;
  if (n > 16) return 0;
  for (size_t i = 0; i < n; i++) {
    char c = v[i];
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-')) return 0;
  }
  return 1;
}

static int respond_locked(const char* id, int ok, const char* data, size_t dlen) {
  int rc = RCOMP_OK;
  resp_t* r;
  if (G.nresp >= RC_MAX_RESP) return RCOMP_ERR_LIMIT;
  if (dlen > RC_RESP_MAX_DATA) {
    ok = 0;
    data = "{\"error\":\"too_large\"}";
    dlen = strlen(data);
    rc = RCOMP_ERR_LIMIT;
  }
  r = &G.resp[G.nresp];
  memset(r, 0, sizeof(*r));
  r->data = (char*)malloc(dlen + 1);
  if (!r->data) return RCOMP_ERR_NOMEM;
  memcpy(r->data, data, dlen);
  r->data[dlen] = 0;
  cpy(r->id, sizeof(r->id), id);
  r->ok = ok != 0;
  r->at = rc_mono_ms();
  G.nresp++;
  G.ping_now = 1; /* deliver without waiting for the cadence */
  rc_cond_broadcast(&CV);
  return rc;
}

static void respond_err(const char* id, const char* why) {
  char d[64];
  snprintf(d, sizeof(d), "{\"error\":\"%s\"}", why);
  respond_locked(id, 0, d, strlen(d));
}

static void sreq_remove(int i) {
  memmove(&G.sreq[i], &G.sreq[i + 1], (size_t)(G.nsreq - i - 1) * sizeof(sreq_t));
  G.nsreq--;
}

static void sreq_fail(int i, const char* why) {
  char id[40];
  snprintf(id, sizeof(id), "%s", G.sreq[i].id);
  for (int k = 0; k < G.ncreq; k++) /* not captured yet: drop the capture too */
    if (strcmp(G.creq[k].req_id, id) == 0) {
      memmove(&G.creq[k], &G.creq[k + 1], (size_t)(G.ncreq - k - 1) * sizeof(creq_t));
      G.ncreq--;
      break;
    }
  sreq_remove(i);
  respond_err(id, why);
}

static void sreq_item_gone(unsigned item_id, const char* why) {
  for (int i = 0; i < G.nsreq; i++)
    if (G.sreq[i].state == SREQ_SUBMITTED && G.sreq[i].item_id == item_id) {
      sreq_fail(i, why);
      return;
    }
}

static void sreq_complete(unsigned item_id, const char* shot_id) {
  for (int i = 0; i < G.nsreq; i++)
    if (G.sreq[i].state == SREQ_SUBMITTED && G.sreq[i].item_id == item_id) {
      rc_buf b;
      char id[40];
      snprintf(id, sizeof(id), "%s", G.sreq[i].id);
      sreq_remove(i);
      rc_buf_init(&b);
      rc_buf_puts(&b, "{\"shot_id\":");
      rc_buf_json_str(&b, shot_id);
      rc_buf_putc(&b, '}');
      respond_locked(id, 1, rc_buf_cstr(&b), b.len);
      rc_buf_free(&b);
      return;
    }
}

static void sreq_expire(int64_t now) {
  for (int i = 0; i < G.nsreq;)
    if (now >= G.sreq[i].deadline) sreq_fail(i, "timeout");
    else i++;
}

static void sreq_fail_all(const char* why) {
  while (G.nsreq) sreq_fail(0, why);
}

/* ---- built-in request types ---- */

static void builtin_state(const char* id) {
  static const int masks[3] = {GRP_ALL, GRP_ST, 0}; /* shrink until it fits */
  rc_buf b;
  for (int i = 0; i < 3; i++) {
    rc_buf_init(&b);
    emit_state_ex(&b, M_FULL, 0, masks[i]);
    if (b.len <= RC_RESP_MAX_DATA || i == 2) break;
    rc_buf_free(&b);
  }
  if (b.oom) respond_err(id, "nomem");
  else respond_locked(id, 1, rc_buf_cstr(&b), b.len);
  rc_buf_free(&b);
}

static void builtin_location(const char* id) {
  rc_buf b;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"location\":");
  if (G.loc_set) {
    rc_buf_puts(&b, "{\"map_id\":");
    rc_buf_json_str(&b, G.loc.map_id);
    rc_buf_puts(&b, ",\"x\":");
    rc_buf_json_f64(&b, G.loc.x);
    rc_buf_puts(&b, ",\"y\":");
    rc_buf_json_f64(&b, G.loc.y);
    if (G.loc.has_heading) {
      rc_buf_puts(&b, ",\"heading\":");
      rc_buf_json_f64(&b, G.loc.heading);
    }
    rc_buf_puts(&b, ",\"label\":");
    rc_buf_json_str(&b, G.loc.label);
    emit_actors(&b, &G.loc);
    rc_buf_putc(&b, '}');
  } else {
    rc_buf_puts(&b, "null");
  }
  rc_buf_printf(&b, ",\"session\":{\"playing\":%s,\"label\":", G.playing ? "true" : "false");
  rc_buf_json_str(&b, G.sess.label);
  if (G.sess.variant[0]) {
    rc_buf_puts(&b, ",\"variant\":");
    rc_buf_json_str(&b, G.sess.variant);
  }
  rc_buf_puts(&b, "}}");
  if (b.oom) respond_err(id, "nomem");
  else respond_locked(id, 1, rc_buf_cstr(&b), b.len);
  rc_buf_free(&b);
}

static void builtin_screenshot(const char* id, const rj* params) {
  const char* variant = rj_str(params, "variant", "");
  int64_t now = rc_mono_ms();
  creq_t* c;
  sreq_t* q;
  if (!G.token[0]) {
    respond_err(id, "unpaired");
    return;
  }
  if (!valid_variant(variant)) {
    respond_err(id, "bad_variant");
    return;
  }
  if (G.ncreq >= RC_MAXQ || G.nsreq >= RC_MAXQ) {
    respond_err(id, "busy");
    return;
  }
  if (!shot_rate_ok(RCOMP_SHOT_MANUAL, now)) {
    respond_err(id, "rate_limited");
    return;
  }
  c = &G.creq[G.ncreq++];
  memset(c, 0, sizeof(*c));
  c->kind = RCOMP_SHOT_MANUAL;
  cpy(c->trigger, sizeof(c->trigger), "remote");
  cpy(c->variant, sizeof(c->variant), variant);
  cpy(c->req_id, sizeof(c->req_id), id);
  q = &G.sreq[G.nsreq++];
  memset(q, 0, sizeof(*q));
  cpy(q->id, sizeof(q->id), id);
  cpy(q->variant, sizeof(q->variant), variant);
  q->state = SREQ_WAIT;
  q->deadline = now + RC_SHOT_REQ_TIMEOUT_MS;
  G.last_shot[RCOMP_SHOT_MANUAL] = now;
}

/* Runs one request on the worker. May drop the lock around a host handler. */
static void dispatch_request(const rj* req) {
  char id[40], type[40];
  rc_buf params;
  rcomp_request_fn fn = NULL;
  void* user = NULL;
  const rj* pn = rj_get(req, "params");
  cpy(id, sizeof(id), rj_str(req, "id", ""));
  cpy(type, sizeof(type), rj_str(req, "type", ""));
  if (!id[0] || !type[0] || strlen(rj_str(req, "id", "")) >= sizeof(id)) return;
  for (int i = 0; i < NHND; i++)
    if (strcmp(HND[i].type, type) == 0) {
      fn = HND[i].fn;
      user = HND[i].user;
    }
  if (fn) {
    rc_buf_init(&params);
    if (pn) rj_dump(pn, &params);
    else rc_buf_puts(&params, "{}");
    rc_unlock(&MU);
    fn(user, id, type, rc_buf_cstr(&params));
    rc_lock(&MU);
    rc_buf_free(&params);
    return;
  }
  if (strcmp(type, "state") == 0) builtin_state(id);
  else if (strcmp(type, "location") == 0) builtin_location(id);
  else if (strcmp(type, "screenshot") == 0) builtin_screenshot(id, pn);
  else respond_err(id, "unsupported");
}

/* One the server does not take is left in data_dir, for its owner to look at. */
static void relay_refused(blob_st* e) {
  char path[460];
  e->relay_refused = 1;
  if (G.persist) {
    snprintf(path, sizeof(path), "%s/relay_%s.bin", G.data_dir, e->name);
    if (rc_file_write_atomic(path, e->data, e->n) != 0) snprintf(path, sizeof(path), "(not written)");
  } else {
    snprintf(path, sizeof(path), "(no data_dir)");
  }
  logmsg(RCOMP_LOG_WARN, "relay %s: not approved by this server, sha256 %s", e->name, e->sha);
  logmsg(RCOMP_LOG_WARN, "relay %s: its data is in %s", e->name, path);
}

/* `relay` in a reply has what becomes of each relayed document. One the server does
   not know of (it restarted, or did not hear from us for long) is named again. `blob_patch`: it
   takes a blob as what changed in it. */
static void relay_check(const rj* json) {
  const rj* all = rj_get(json, "relay");
  G.blob_patch = rj_bool(json, "blob_patch", 0);
  if (!all || all->t != RJ_OBJ) return; /* a server without them */
  for (int i = 0; i < G.nblobs; i++) {
    blob_st* e = &G.blobs[i];
    const char* s = rj_str(all, e->name, "");
    if (!e->relay || !e->set || !e->ack_valid) continue;
    if (!*s) {
      e->ack_valid = 0;
      G.dirty = 1;
      continue;
    }
    /* Changed since it was named: the reply is about the one before. */
    if (e->set != 1 || e->ack_null || e->ack_hash != e->hash) continue;
    e->relay_send = strcmp(s, "send") == 0;
    if (strcmp(s, "refused") != 0) e->relay_refused = 0;
    else if (!e->relay_refused) relay_refused(e);
  }
}

static void drop_token_locked(const char* why);

static int find_relay(void) {
  for (int i = 0; i < G.nblobs; i++)
    if (G.blobs[i].relay_send) return i;
  return -1;
}

/* A failed one is asked for again by the next reply. */
static void do_relay(int idx) {
  blob_st* e = &G.blobs[idx];
  size_t n = rc_b64_encoded_len(e->n);
  char* tmp = (char*)malloc(n + 1);
  rc_buf b;
  reply r;
  e->relay_send = 0;
  if (!tmp) return;
  rc_b64_encode(e->data, e->n, tmp);
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, G.token);
  rc_buf_puts(&b, ",\"name\":");
  rc_buf_json_str(&b, e->name);
  rc_buf_puts(&b, ",\"data\":\"");
  rc_buf_append(&b, tmp, n);
  rc_buf_puts(&b, "\"}");
  free(tmp);
  rc_unlock(&MU);
  do_post("/api/v1/device/relay", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  G.online = r.status > 0;
  if (r.status == 401) drop_token_locked("unpaired by server");
  else if (!r.ok) logmsg(RCOMP_LOG_WARN, "relay failed: HTTP %d", r.status);
  reply_free(&r);
}

void rc__relay_reply(const char* json) {
  rj* j = rj_parse(json, strlen(json));
  rc_lock(&MU);
  relay_check(j);
  rc_unlock(&MU);
  rj_free(j);
}

/* `now` in a reply is the server's time in Unix ms, taken at some moment of the call: the quickest
   call tells it best. One that cannot agree with it means a clock has moved (sleep): it starts over. */
#define RC_CLOCK_RTT_MS 2000 /* a slower call does not tell the time */
static void clock_take(const rj* json, int64_t sent, int64_t rtt) {
  int64_t server = rj_int(json, "now", 0), off, apart;
  if (server <= 0 || rtt < 0 || rtt > RC_CLOCK_RTT_MS) return;
  off = server - (sent + rtt / 2);
  apart = off > G.clock_off ? off - G.clock_off : G.clock_off - off;
  /* 50: the steps of the clocks themselves. */
  if (G.clock_set && rtt > G.clock_rtt && apart <= (rtt + G.clock_rtt) / 2 + 50) return;
  G.clock_off = off;
  G.clock_rtt = rtt;
  G.clock_set = 1;
}

void rc__clock_reply(const char* json, int64_t sent, int64_t rtt) {
  rj* j = rj_parse(json, strlen(json));
  rc_lock(&MU);
  clock_take(j, sent, rtt);
  rc_unlock(&MU);
  rj_free(j);
}

/* Reads requests, live and next_ping_in from a ping or sync reply. */
static void process_live(const rj* json) {
  const rj* reqs = rj_get(json, "requests");
  int64_t now = rc_mono_ms();
  int next;
  G.live = rj_bool(json, "live", 0);
  next = (int)rj_int(json, "next_ping_in", G.live ? 3 : RC_PING_DEFAULT_S);
  G.next_ping_ms = (next < 1 ? 1 : next > 300 ? 300 : next) * 1000;
  G.next_ping_at = now + G.next_ping_ms;
  /* Watched: let a delta sync follow at the fast cadence too. */
  if (G.live && G.fail == 0 && G.last_sync_mono && G.next_sync_at > G.last_sync_mono + G.next_ping_ms)
    G.next_sync_at = G.last_sync_mono + G.next_ping_ms;
  live_refresh_locked(rj_bool(json, "watching", 0));
  relay_check(json);
  if (reqs && reqs->t == RJ_ARR)
    for (size_t i = 0; i < reqs->n && !G.stopping; i++) dispatch_request(&reqs->kids[i]);
}

static void drop_token_locked(const char* why) {
  G.token[0] = 0;
  G.user_name[0] = 0;
  G.live = 0;
  live_refresh_locked(0);
  free(G.st_json);
  G.st_json = NULL;
  G.st_len = 0;
  sreq_fail_all("unpaired");
  if (G.pair_state == RCOMP_PAIR_PAIRED) G.pair_state = RCOMP_PAIR_NONE;
  G.persist_req = 1;
  set_error("%s", why);
}

/* ---- worker actions (lock held on entry and exit) ---- */

static void flush_trash(void) {
  while (G.ntrash > 0) {
    char p[400];
    snprintf(p, sizeof(p), "%s", G.trash[--G.ntrash]);
    rc_unlock(&MU);
    rc_file_remove(p);
    rc_lock(&MU);
  }
}

static void do_persist(void) {
  rc_buf b;
  G.persist_req = 0;
  if (!G.persist) return;
  rc_buf_init(&b);
  build_companion_locked(&b);
  rc_unlock(&MU);
  if (!b.oom && rc_file_write_atomic(G.file_path, b.p, b.len) != 0) logmsg(RCOMP_LOG_WARN, "cannot write %s", G.file_path);
  rc_buf_free(&b);
  rc_lock(&MU);
}

static void do_unpair(void) {
  rc_buf b;
  reply r;
  char tok[96];
  snprintf(tok, sizeof(tok), "%s", G.unpair_token);
  G.unpair_req = 0;
  G.unpair_token[0] = 0;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, tok);
  rc_buf_putc(&b, '}');
  rc_unlock(&MU);
  do_post("/api/v1/device/unpair", b.p, b.len, &r); /* best effort */
  reply_free(&r);
  rc_buf_free(&b);
  rc_lock(&MU);
}

static void format_code(const char* raw, char* out, size_t cap) {
  if (strlen(raw) == 8 && cap >= 10) snprintf(out, cap, "%.4s-%s", raw, raw + 4);
  else cpy(out, cap, raw);
}

static void do_pair_start(void) {
  rc_buf b;
  reply r;
  G.pair_req = 0;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"game_id\":");
  rc_buf_json_str(&b, G.game_id);
  rc_buf_puts(&b, ",\"game_version\":");
  rc_buf_json_str(&b, G.game_version);
  rc_buf_puts(&b, ",\"platform\":");
  rc_buf_json_str(&b, G.platform);
  rc_buf_puts(&b, ",\"device_name\":");
  rc_buf_json_str(&b, G.device_name);
  rc_buf_puts(&b, ",\"client_version\":");
  rc_buf_json_str(&b, RCOMP_VERSION_STRING);
  rc_buf_puts(&b, ",\"install_id\":");
  rc_buf_json_str(&b, G.install_id);
  rc_buf_putc(&b, '}');
  rc_unlock(&MU);
  do_post("/api/v1/device/pair/start", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  if (G.pair_state != RCOMP_PAIR_PENDING || G.pair_req) { /* superseded meanwhile */
    reply_free(&r);
    return;
  }
  const char* code = rj_str(r.json, "pair_code", "");
  const char* secret = rj_str(r.json, "pair_secret", "");
  if (r.ok && *code && *secret) {
    int64_t now = rc_mono_ms();
    cpy(G.pair_code_raw, sizeof(G.pair_code_raw), code);
    format_code(code, G.pair_code, sizeof(G.pair_code));
    cpy(G.pair_secret, sizeof(G.pair_secret), secret);
    cpy(G.pair_url, sizeof(G.pair_url), rj_str(r.json, "pair_url", ""));
    int exp = (int)rj_int(r.json, "expires_in", 600);
    int poll = (int)rj_int(r.json, "poll_interval", 3);
    G.pair_expires_ms = now + (int64_t)(exp > 0 ? exp : 600) * 1000;
    G.poll_ms = (poll < 1 ? 1 : poll > 30 ? 30 : poll) * 1000;
    G.next_poll_at = now + G.poll_ms;
    G.online = 1;
    logmsg(RCOMP_LOG_INFO, "pairing code %s", G.pair_code);
  } else {
    G.pair_state = RCOMP_PAIR_ERROR;
    G.online = r.status > 0;
    set_error("pair start failed (HTTP %d)", r.status);
    logmsg(RCOMP_LOG_WARN, "pair start failed: HTTP %d", r.status);
  }
  reply_free(&r);
}

static void cs_paired(void);

static void do_pair_poll(void) {
  rc_buf b;
  reply r;
  char secret[80];
  snprintf(secret, sizeof(secret), "%s", G.pair_secret);
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"pair_code\":");
  rc_buf_json_str(&b, G.pair_code_raw);
  rc_buf_puts(&b, ",\"pair_secret\":");
  rc_buf_json_str(&b, secret);
  rc_buf_putc(&b, '}');
  G.next_poll_at = rc_mono_ms() + G.poll_ms;
  rc_unlock(&MU);
  do_post("/api/v1/device/pair/poll", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  if (G.pair_state != RCOMP_PAIR_PENDING || strcmp(secret, G.pair_secret) != 0) {
    reply_free(&r);
    return;
  }
  G.online = r.status > 0;
  if (r.status == 404) {
    G.pair_state = RCOMP_PAIR_EXPIRED;
    G.pair_secret[0] = 0;
  } else if (r.ok) {
    const char* st = rj_str(r.json, "status", "");
    const char* tok = rj_str(r.json, "device_token", "");
    if (strcmp(st, "claimed") == 0 && *tok) {
      const rj* user = rj_get(r.json, "user");
      cpy(G.token, sizeof(G.token), tok);
      cpy(G.user_name, sizeof(G.user_name), rj_str(user, "name", ""));
      G.pair_state = RCOMP_PAIR_PAIRED;
      G.pair_secret[0] = 0;
      G.need_full = 1;
      G.fail = G.pfail = 0;
      G.next_sync_at = 0;
      G.persist_req = 1;
      cs_paired();
      logmsg(RCOMP_LOG_INFO, "paired as %s", G.user_name);
    } else if (strcmp(st, "expired") == 0) {
      G.pair_state = RCOMP_PAIR_EXPIRED;
      G.pair_secret[0] = 0;
    }
  } else {
    set_error("pair poll failed (HTTP %d)", r.status);
  }
  reply_free(&r);
}

static int find_raw(void) {
  for (int i = 0; i < G.nq; i++)
    if (G.q[i].state == ITEM_RAW) return i;
  return -1;
}

static void do_encode(int idx) {
  qitem* it = &G.q[idx];
  uint8_t* rgb = it->rgb;
  unsigned id = it->id;
  uint8_t* ui_rgba = it->ui_rgba;
  int w = it->rw, h = it->rh, max_bytes = G.max_bytes, max_ui_bytes = G.max_ui_bytes;
  rc_shot meta = it->s;
  it->rgb = NULL;
  it->ui_rgba = NULL;
  it->state = ITEM_ENCODING;
  rc_unlock(&MU);

  uint8_t* jpg = NULL;
  size_t len = 0;
  int ow = 0, oh = 0;
  char path[400] = "";
  uint8_t* png = NULL;
  size_t png_len = 0;
  int rc = rc_jpeg_fit(rgb, w, h, max_bytes, &jpg, &len, &ow, &oh);
  free(rgb);
  if (rc == RCOMP_OK && ui_rgba) {
    /* The JPEG may have been halved to fit; the layer follows it. */
    uint8_t* fitted = ui_rgba;
    if (ow != w || oh != h) {
      fitted = (uint8_t*)malloc((size_t)ow * (size_t)oh * 4);
      if (fitted && rc_downscale_rgba(ui_rgba, w, h, w * 4, ow, oh, fitted) != RCOMP_OK) {
        free(fitted);
        fitted = NULL;
      }
    }
    if (fitted && rc_png_encode(fitted, ow, oh, &png, &png_len) == RCOMP_OK && png_len > (size_t)max_ui_bytes) {
      free(png);
      png = NULL;
      png_len = 0;
    }
    if (fitted != ui_rgba) free(fitted);
    if (!png) logmsg(RCOMP_LOG_WARN, "screenshot UI layer dropped: over the %d byte budget", max_ui_bytes);
  }
  free(ui_rgba);
  if (rc == RCOMP_OK && G.persist) {
    meta.jpg = jpg;
    meta.jpg_len = len;
    meta.ui_png = png;
    meta.ui_png_len = png_len;
    meta.w = ow;
    meta.h = oh;
    if (rc_spool_write(G.spool_dir, &meta, id, path, sizeof(path)) != 0) path[0] = 0;
  }
  rc_lock(&MU);
  idx = item_find(id);
  if (idx < 0 || rc != RCOMP_OK) {
    free(jpg);
    free(png);
    if (path[0]) rc_file_remove(path);
    if (idx >= 0) item_remove(idx);
    if (rc != RCOMP_OK) logmsg(RCOMP_LOG_WARN, "screenshot does not fit the budget (%d)", rc);
    return;
  }
  it = &G.q[idx];
  it->s.jpg = jpg;
  it->s.jpg_len = len;
  it->s.ui_png = png;
  it->s.ui_png_len = png_len;
  it->s.w = ow;
  it->s.h = oh;
  snprintf(it->path, sizeof(it->path), "%s", path);
  it->state = ITEM_READY;
}

static void note_catalogue_version(const rj* json);

/* ---- album images (lock held unless noted) ---- */

static int akey_find(const char* key) {
  for (int i = 0; i < G.nakeys; i++)
    if (strcmp(G.akeys[i], key) == 0) return i;
  return -1;
}

static int akey_forget(const char* key) {
  int i = akey_find(key);
  if (i < 0) return 0;
  memmove(G.akeys[i], G.akeys[i + 1], (size_t)(G.nakeys - i - 1) * sizeof(G.akeys[0]));
  G.nakeys--;
  return 1;
}

static void akey_remember(const char* key) {
  if (akey_find(key) >= 0) return;
  if (G.nakeys >= RC_MAX_AKEYS) akey_forget(G.akeys[0]);
  cpy(G.akeys[G.nakeys++], 65, key);
}

static int aitem_find_key(const char* key) {
  for (int i = 0; i < G.naq; i++)
    if (strcmp(G.aq[i].key, key) == 0) return i;
  return -1;
}

static int aitem_find(unsigned id) {
  for (int i = 0; i < G.naq; i++)
    if (G.aq[i].id == id) return i;
  return -1;
}

static void aitem_remove(int idx) {
  aitem* it = &G.aq[idx];
  free(it->rgb);
  free(it->jpg);
  trash_path(it->path);
  memmove(&G.aq[idx], &G.aq[idx + 1], (size_t)(G.naq - idx - 1) * sizeof(aitem));
  G.naq--;
  memset(&G.aq[G.naq], 0, sizeof(aitem));
}

/* Spool file: one JSON header line, then the JPEG. */
static int aspool_write(const aitem* it, char* path_out, size_t cap) {
  rc_buf b;
  char path[460];
  int rc;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"key\":");
  rc_buf_json_str(&b, it->key);
  rc_buf_puts(&b, ",\"taken_at\":");
  rc_buf_json_i64(&b, it->taken_at);
  rc_buf_printf(&b, ",\"w\":%d,\"h\":%d}\n", it->w, it->h);
  rc_buf_append(&b, it->jpg, it->jpg_len);
  snprintf(path, sizeof(path), "%s/album_%08u.alb", G.spool_dir, it->id);
  rc = b.oom ? -1 : rc_file_write_atomic(path, b.p, b.len);
  rc_buf_free(&b);
  if (rc == 0) cpy(path_out, cap, path);
  return rc;
}

typedef struct {
  char names[RC_MAXA + 8][64];
  int n;
} anames;

static void acollect(void* user, const char* name) {
  anames* l = (anames*)user;
  size_t n = strlen(name);
  if (l->n < RC_MAXA + 8 && n > 4 && n < 63 && strcmp(name + n - 4, ".alb") == 0) strcpy(l->names[l->n++], name);
}

static int acmp(const void* a, const void* b) { return strcmp((const char*)a, (const char*)b); }

/* At init: pictures spooled by an earlier run go back in the queue. */
static void aspool_load(void) {
  anames* l = (anames*)calloc(1, sizeof(*l));
  if (!l) return;
  if (rc_dir_foreach(G.spool_dir, acollect, l) == 0) {
    qsort(l->names, (size_t)l->n, sizeof(l->names[0]), acmp);
    for (int i = 0; i < l->n; i++) {
      char path[500];
      uint8_t* data = NULL;
      size_t len = 0;
      const uint8_t* nl;
      rj* h;
      int ok = 0;
      snprintf(path, sizeof(path), "%s/%s", G.spool_dir, l->names[i]);
      if (rc_file_read(path, &data, &len) == 0 && (nl = (const uint8_t*)memchr(data, '\n', len)) != NULL &&
          (h = rj_parse((const char*)data, (size_t)(nl - data))) != NULL) {
        const char* key = rj_str(h, "key", "");
        size_t body = len - (size_t)(nl + 1 - data);
        if (valid_id(key) && body >= 4 && G.naq < RC_MAXA && aitem_find_key(key) < 0) {
          aitem* it = &G.aq[G.naq];
          memset(it, 0, sizeof(*it));
          it->jpg = (uint8_t*)malloc(body);
          if (it->jpg) {
            memcpy(it->jpg, nl + 1, body);
            it->jpg_len = body;
            it->id = G.next_aitem_id++;
            it->state = ITEM_READY;
            cpy(it->key, sizeof(it->key), key);
            it->taken_at = rj_int(h, "taken_at", 0);
            it->w = (int)rj_int(h, "w", 0);
            it->h = (int)rj_int(h, "h", 0);
            cpy(it->path, sizeof(it->path), path);
            G.naq++;
            ok = 1;
          }
        }
        rj_free(h);
      }
      free(data);
      if (!ok) rc_file_remove(path);
    }
  }
  free(l);
}

static int find_araw(void) {
  for (int i = 0; i < G.naq; i++)
    if (G.aq[i].state == ITEM_RAW) return i;
  return -1;
}

static int find_aready(void) {
  for (int i = 0; i < G.naq; i++)
    if (G.aq[i].state == ITEM_READY) return i;
  return -1;
}

static void do_aencode(int idx) {
  aitem* it = &G.aq[idx];
  unsigned id = it->id;
  uint8_t* rgb = it->rgb;
  int w = it->w, h = it->h, max_bytes = G.max_bytes;
  aitem meta = *it;
  uint8_t* jpg = NULL;
  size_t len = 0;
  int ow = 0, oh = 0, rc;
  char path[400] = "";
  it->rgb = NULL;
  it->state = ITEM_ENCODING;
  rc_unlock(&MU);
  rc = rc_jpeg_fit(rgb, w, h, max_bytes, &jpg, &len, &ow, &oh);
  free(rgb);
  if (rc == RCOMP_OK && G.persist) {
    meta.jpg = jpg;
    meta.jpg_len = len;
    meta.w = ow;
    meta.h = oh;
    if (aspool_write(&meta, path, sizeof(path)) != 0) path[0] = 0;
  }
  rc_lock(&MU);
  idx = aitem_find(id);
  if (idx < 0 || rc != RCOMP_OK) {
    free(jpg);
    if (path[0]) rc_file_remove(path);
    if (idx >= 0) aitem_remove(idx);
    if (rc != RCOMP_OK) logmsg(RCOMP_LOG_WARN, "album image does not fit the budget (%d)", rc);
    return;
  }
  it = &G.aq[idx];
  it->jpg = jpg;
  it->jpg_len = len;
  it->w = ow;
  it->h = oh;
  snprintf(it->path, sizeof(it->path), "%s", path);
  it->state = ITEM_READY;
}

static void do_aupload(int idx) {
  aitem* it = &G.aq[idx];
  unsigned id = it->id;
  char key[65];
  int w = it->w, h = it->h;
  size_t n = rc_b64_encoded_len(it->jpg_len);
  char* tmp = (char*)malloc(n + 1);
  rc_buf b;
  reply r;
  if (!tmp) {
    G.next_aupload_at = rc_mono_ms() + 5000;
    return;
  }
  rc_b64_encode(it->jpg, it->jpg_len, tmp);
  cpy(key, sizeof(key), it->key);
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, G.token);
  rc_buf_puts(&b, ",\"key\":");
  rc_buf_json_str(&b, key);
  rc_buf_printf(&b, ",\"mime\":\"image/jpeg\",\"width\":%d,\"height\":%d,\"data\":\"", w, h);
  rc_buf_append(&b, tmp, n);
  rc_buf_puts(&b, "\"}");
  free(tmp);
  rc_unlock(&MU);
  if (b.oom) memset(&r, 0, sizeof(r));
  else do_post("/api/v1/device/album_image", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  {
    int64_t now = rc_mono_ms();
    int i = aitem_find(id);
    G.online = r.status > 0 || b.oom;
    if (r.status == 401) {
      drop_token_locked("unpaired by server");
    } else if (r.ok) {
      akey_remember(key);
      G.persist_req = 1;
      if (i >= 0) aitem_remove(i);
      G.next_aupload_at = now + RC_ALBUM_GAP_MS;
      logmsg(RCOMP_LOG_DEBUG, "album image uploaded");
    } else if (r.status == 400 || r.status == 403 || r.status == 404 || r.status == 413) {
      if (i >= 0) aitem_remove(i);
      set_error("album image rejected (HTTP %d)", r.status);
      logmsg(RCOMP_LOG_WARN, "album image rejected: HTTP %d", r.status);
    } else {
      G.next_aupload_at = now + (r.status == 429 ? 60000 : 15000);
      set_error("album image upload failed (HTTP %d)", r.status);
    }
  }
  reply_free(&r);
}

static void do_sync(int final) {
  rc_buf b;
  reply r;
  int full = G.need_full;
  int use_builtin = final && G.tp.post_json == rc_builtin_post;
  rc_buf_init(&b);
  build_sync_locked(full, &b);
  rc_unlock(&MU);
  if (use_builtin) rc_builtin_set_timeout_ms(RC_FINAL_FLUSH_MS - 200);
  do_post("/api/v1/device/sync", b.p, b.len, &r);
  if (use_builtin) rc_builtin_set_timeout_ms(15000);
  rc_lock(&MU);
  int64_t now = rc_mono_ms();
  G.online = r.status > 0;
  if (r.status == 401) {
    drop_token_locked("unpaired by server");
    logmsg(RCOMP_LOG_WARN, "device token rejected, unpaired");
  } else if (r.ok) {
    const rj* sh = rj_get(r.json, "screenshots");
    int next = (int)rj_int(r.json, "next_sync_in", RC_SYNC_DEFAULT_MS / 1000);
    G.next_sync_ms = (next < 1 ? 1 : next > 300 ? 300 : next) * 1000;
    G.next_sync_at = now + G.next_sync_ms;
    G.need_full = 0;
    G.fail = 0;
    G.last_sync = rc_unix_time();
    G.last_sync_mono = now;
    resp_ack();
    clock_take(r.json, r.sent, r.rtt);
    process_live(r.json);
    note_catalogue_version(r.json);
    {
      const rj* ms = rj_get(rj_get(r.json, "album"), "missing");
      if (ms && ms->t == RJ_ARR)
        for (size_t i = 0; i < ms->n; i++)
          if (ms->kids[i].t == RJ_STR && akey_forget(ms->kids[i].s)) G.persist_req = 1;
    }
    {
      const rj* ig = rj_get(r.json, "ignored");
      G.ign_ms = (int)rj_int(ig, "milestones", 0);
      G.ign_st = (int)rj_int(ig, "stats", 0);
      G.ign_ach = (int)rj_int(ig, "achievements", 0);
      if (G.ign_ms || G.ign_st || G.ign_ach)
        logmsg(RCOMP_LOG_INFO, "server ignored %d milestones, %d stats, %d achievements", G.ign_ms, G.ign_st,
               G.ign_ach);
    }
    if (sh) {
      G.auto_left = (int)rj_int(sh, "auto_left", -1);
      G.manual_left = (int)rj_int(sh, "manual_left", -1);
      int mb = (int)rj_int(sh, "max_bytes", 0), md = (int)rj_int(sh, "max_dim", 0);
      int mu = (int)rj_int(sh, "max_ui_bytes", 0);
      G.max_bytes = mb > 0 && mb < G.cfg_max_bytes ? mb : G.cfg_max_bytes;
      G.max_ui_bytes = mu > 0 && mu < RC_SHOT_UI_BYTES ? mu : RC_SHOT_UI_BYTES;
      G.max_dim = md > 0 && md < G.cfg_max_dim ? md : G.cfg_max_dim;
    }
    G.persist_req = 1;
    logmsg(RCOMP_LOG_DEBUG, "sync ok (%s, %zu bytes)", full ? "full" : "delta", b.len);
  } else {
    G.fail++;
    G.need_full = 1; /* acks were optimistic; resend everything */
    G.next_sync_at = now + backoff_ms();
    set_error("sync failed (HTTP %d)", r.status);
    logmsg(RCOMP_LOG_WARN, "sync failed: HTTP %d", r.status);
    if (r.status >= 400 && r.status < 500 && r.status != 429) resp_ack(); /* would be rejected again */
  }
  reply_free(&r);
  rc_buf_free(&b);
}

static void do_ping(void) {
  rc_buf b;
  reply r;
  G.ping_now = 0;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, G.token);
  rc_buf_printf(&b, ",\"playing\":%s", G.playing ? "true" : "false");
  emit_responses(&b);
  rc_buf_putc(&b, '}');
  rc_unlock(&MU);
  do_post("/api/v1/device/ping", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  int64_t now = rc_mono_ms();
  G.online = r.status > 0;
  if (r.status == 401) {
    drop_token_locked("unpaired by server");
    logmsg(RCOMP_LOG_WARN, "device token rejected, unpaired");
  } else if (r.ok) {
    G.pfail = 0;
    resp_ack();
    clock_take(r.json, r.sent, r.rtt);
    process_live(r.json);
    note_catalogue_version(r.json);
  } else {
    G.pfail++;
    G.next_ping_at = now + backoff_ms_for(G.pfail);
    set_error("ping failed (HTTP %d)", r.status);
    logmsg(RCOMP_LOG_WARN, "ping failed: HTTP %d", r.status);
    if (r.status >= 400 && r.status < 500 && r.status != 429) resp_ack();
  }
  reply_free(&r);
}

static void call_fetch_cb(int what, int ok) {
  rcomp_fetch_fn fn = FETCH_FN;
  void* user = FETCH_USER;
  if (!fn) return;
  rc_unlock(&MU);
  fn(user, what, ok);
  rc_lock(&MU);
}

static void do_fetch(int what) {
  rc_buf b;
  reply r;
  int ok = 0;
  G.fetch_req &= ~(what == 0 ? RC_FETCH_CAT : RC_FETCH_STATE);
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, G.token);
  rc_buf_putc(&b, '}');
  rc_unlock(&MU);
  do_post(what == 0 ? "/api/v1/device/catalogue" : "/api/v1/device/state", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  G.online = r.status > 0;
  if (r.status == 401) {
    drop_token_locked("unpaired by server");
    logmsg(RCOMP_LOG_WARN, "device token rejected, unpaired");
  } else if (r.ok && r.body && r.len) {
    char* copy = (char*)malloc(r.len + 1);
    if (copy) {
      memcpy(copy, r.body, r.len);
      copy[r.len] = 0;
      if (what == 0) {
        free(G.cat_json);
        G.cat_json = copy;
        G.cat_len = r.len;
        cpy(G.cat_ver, sizeof(G.cat_ver), rj_str(r.json, "version", ""));
        G.cat_persist_req = 1;
      } else {
        free(G.st_json);
        G.st_json = copy;
        G.st_len = r.len;
      }
      G.fetch_fail = 0;
      ok = 1;
    }
  }
  if (!ok) {
    G.next_fetch_at = rc_mono_ms() + backoff_ms_for(++G.fetch_fail);
    G.auto_ver[0] = 0; /* let the next version check retry */
    set_error("%s fetch failed (HTTP %d)", what == 0 ? "catalogue" : "state", r.status);
    logmsg(RCOMP_LOG_WARN, "%s fetch failed: HTTP %d", what == 0 ? "catalogue" : "state", r.status);
  }
  reply_free(&r);
  call_fetch_cb(what, ok);
}

static void do_persist_catalogue(void) {
  rc_buf b;
  G.cat_persist_req = 0;
  if (!G.persist || !G.cat_json) return;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"server_url\":");
  rc_buf_json_str(&b, G.server_url);
  rc_buf_puts(&b, ",\"game_id\":");
  rc_buf_json_str(&b, G.game_id);
  rc_buf_puts(&b, ",\"catalogue\":");
  rc_buf_append(&b, G.cat_json, G.cat_len);
  rc_buf_puts(&b, "}\n");
  rc_unlock(&MU);
  if (!b.oom && rc_file_write_atomic(G.cat_path, b.p, b.len) != 0) logmsg(RCOMP_LOG_WARN, "cannot write %s", G.cat_path);
  rc_buf_free(&b);
  rc_lock(&MU);
}

/* Remembers the server's catalogue version and refetches when it moved away
   from the one we hold. Called from sync and ping replies, lock held. */
static void note_catalogue_version(const rj* json) {
  const char* v = rj_str(json, "catalogue_version", NULL);
  if (!v || !*v) return;
  cpy(G.srv_cat_ver, sizeof(G.srv_cat_ver), v);
  if (G.cat_json && strcmp(G.srv_cat_ver, G.cat_ver) != 0 && strcmp(G.srv_cat_ver, G.auto_ver) != 0 &&
      rc_mono_ms() >= G.next_fetch_at) {
    cpy(G.auto_ver, sizeof(G.auto_ver), G.srv_cat_ver);
    G.fetch_req |= RC_FETCH_CAT;
    logmsg(RCOMP_LOG_INFO, "catalogue version changed to %s, refetching", G.srv_cat_ver);
  }
}

static int find_ready(void) {
  for (int i = 0; i < G.nq; i++)
    if (G.q[i].state == ITEM_READY) return i;
  return -1;
}

static void do_upload(int idx) {
  qitem* it = &G.q[idx];
  rc_shot s = it->s;
  unsigned id = it->id;
  rc_buf b;
  reply r;
  s.jpg = (uint8_t*)malloc(it->s.jpg_len);
  if (!s.jpg) {
    G.next_upload_at = rc_mono_ms() + 5000;
    return;
  }
  memcpy(s.jpg, it->s.jpg, it->s.jpg_len);
  s.ui_png = NULL;
  if (it->s.ui_png && it->s.ui_png_len) {
    s.ui_png = (uint8_t*)malloc(it->s.ui_png_len);
    if (!s.ui_png) {
      free(s.jpg);
      G.next_upload_at = rc_mono_ms() + 5000;
      return;
    }
    memcpy(s.ui_png, it->s.ui_png, it->s.ui_png_len);
  }
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, G.token);
  rc_buf_puts(&b, ",\"kind\":");
  rc_buf_json_str(&b, s.kind == RCOMP_SHOT_AUTO ? "auto" : "manual");
  rc_buf_puts(&b, ",\"trigger\":");
  rc_buf_json_str(&b, s.trigger);
  rc_buf_puts(&b, ",\"caption\":");
  rc_buf_json_str(&b, s.caption);
  if (s.variant[0]) {
    rc_buf_puts(&b, ",\"variant\":");
    rc_buf_json_str(&b, s.variant);
  }
  rc_buf_puts(&b, ",\"taken_at\":");
  rc_buf_json_i64(&b, s.taken_at);
  rc_buf_printf(&b, ",\"mime\":\"image/jpeg\",\"width\":%d,\"height\":%d,\"data\":\"", s.w, s.h);
  {
    size_t n = rc_b64_encoded_len(s.jpg_len);
    char* tmp = (char*)malloc(n + 1);
    if (tmp) {
      rc_b64_encode(s.jpg, s.jpg_len, tmp);
      rc_buf_append(&b, tmp, n);
      free(tmp);
    } else {
      b.oom = 1;
    }
  }
  rc_buf_puts(&b, "\"");
  if (s.ui_png) {
    size_t n = rc_b64_encoded_len(s.ui_png_len);
    char* tmp = (char*)malloc(n + 1);
    rc_buf_puts(&b, ",\"ui_mime\":\"image/png\",\"ui_data\":\"");
    if (tmp) {
      rc_b64_encode(s.ui_png, s.ui_png_len, tmp);
      rc_buf_append(&b, tmp, n);
      free(tmp);
    } else {
      b.oom = 1;
    }
    rc_buf_puts(&b, "\"");
  }
  rc_buf_puts(&b, "}");
  free(s.jpg);
  free(s.ui_png);
  rc_unlock(&MU);
  if (b.oom) memset(&r, 0, sizeof(r));
  else do_post("/api/v1/device/screenshot", b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  int64_t now = rc_mono_ms();
  G.online = r.status > 0 || b.oom;
  if (r.status == 401) {
    drop_token_locked("unpaired by server");
  } else if (r.ok) {
    int i;
    sreq_complete(id, rj_str(r.json, "id", ""));
    i = item_find(id);
    if (i >= 0) item_remove(i);
    G.next_upload_at = now + RC_SHOT_GAP_MS;
    logmsg(RCOMP_LOG_DEBUG, "screenshot uploaded");
  } else if (r.status == 400 || r.status == 403 || r.status == 404 || r.status == 413) {
    int i;
    sreq_item_gone(id, "rejected");
    i = item_find(id);
    if (i >= 0) item_remove(i);
    set_error("screenshot rejected (HTTP %d)", r.status);
    logmsg(RCOMP_LOG_WARN, "screenshot rejected: HTTP %d", r.status);
  } else {
    G.fail++;
    G.next_upload_at = now + (r.status == 429 ? 60000 : backoff_ms());
    set_error("screenshot upload failed (HTTP %d)", r.status);
  }
  reply_free(&r);
}

static uint64_t blob_hash(const uint8_t* p, size_t n);

/* ---- cloud save (spec 4.6) ----
 * The host reports its save file (rcomp_save_set_local) when it loads it and each time it writes
 * it, and says when the game loads it into play (rcomp_save_claim). The worker compares it with
 * the server's head and does one of: upload it as the new head, keep it as a backup, download the
 * head for the host to install (rcomp_save_take). cloud_save.json keeps the revision the local file
 * was last equal to (base), and the hash of the last save this device wrote while it was playing
 * the save (owned): a file that changed since the base is uploaded over a newer head only if it is
 * one of those and was written after the head. A lock file keeps a second process on the same
 * data_dir out. A game with several slots (rcomp_save_set_slots) has all of this per slot, except
 * the playing: the player picks where each save goes, so there the last one written wins.
 * All of CS is guarded by MU. */

#define RC_SAVE_CHECK_MS 20000
#define RC_SAVE_MAX (4 * 1024 * 1024)
#define RC_SAVE_FLUSH_MS 4000 /* extra shutdown budget for a save waiting to go up */

enum { CS_NONE, CS_HEAD, CS_CLAIM, CS_PUT, CS_FORCE, CS_BACKUP, CS_GET };

/* One save: the game's only one, or one of its slots. */
typedef struct cs_slot {
  int local_known;
  /* the host's save: local_n 0 is "no save here" */
  uint8_t* local;
  size_t local_n;
  uint64_t local_h;
  int64_t local_at;
  /* persisted */
  int64_t base_rev;
  uint64_t base_h, owned_h;
  /* this run */
  int intent, claim_req, holding, elsewhere, resolved;
  uint64_t backed_h;
  char other[128];
  /* the server's head as last seen */
  int head_none;
  int64_t head_rev, head_at;
  int64_t keep_rev; /* the head the player turned down for the save here; 0: none */
  uint64_t head_h;
  char head_name[128];
  int holder_other;
  /* a downloaded head waiting for the host */
  uint8_t* take;
  size_t take_n;
  int64_t take_rev, taken_rev; /* taken: handed to the host, waiting for its set_local */
  uint64_t take_h;
  int64_t hold_until; /* this save alone was refused or did not decode */
} cs_slot;

static struct CS {
  int on, locked, unavailable;
  intptr_t lock;
  char path[420];
  int nslots; /* over 1: a head per slot, no holder */
  int persist_req;
  int64_t next_at, next_check;
  int fail;
  cs_slot s[RCOMP_SAVE_SLOTS_MAX];
} CS = {.lock = -1, .nslots = 1};

static uint64_t hex64(const char* s) {
  uint64_t v = 0;
  for (int i = 0; i < 16 && s[i]; i++) {
    char c = s[i];
    v = v << 4 | (uint64_t)(c >= 'a' ? c - 'a' + 10 : c >= 'A' ? c - 'A' + 10 : c - '0');
  }
  return v;
}

static void cs_reset(void) {
  for (int i = 0; i < RCOMP_SAVE_SLOTS_MAX; i++) {
    free(CS.s[i].local);
    free(CS.s[i].take);
  }
  rc_file_unlock(CS.lock);
  memset(&CS, 0, sizeof(CS));
  CS.lock = -1;
  CS.nslots = 1;
}

static void cs_load_slot(cs_slot* s, const rj* j) {
  s->base_rev = rj_int(j, "base_rev", 0);
  s->base_h = hex64(rj_str(j, "base_hash", ""));
  s->owned_h = hex64(rj_str(j, "owned_hash", ""));
}

static void cs_load(void) {
  uint8_t* data = NULL;
  size_t len = 0;
  rj* j;
  if (rc_file_read(CS.path, &data, &len) != 0) return;
  j = rj_parse((const char*)data, len);
  free(data);
  if (!j) return;
  if (strcmp(rj_str(j, "server_url", ""), G.server_url) == 0 && strcmp(rj_str(j, "game_id", ""), G.game_id) == 0) {
    const rj* a = rj_get(j, "slots");
    cs_load_slot(&CS.s[0], j);
    for (size_t i = 0; a && a->t == RJ_ARR && i < a->n; i++) {
      int64_t k = rj_int(&a->kids[i], "slot", 0);
      if (k > 0 && k < RCOMP_SAVE_SLOTS_MAX) cs_load_slot(&CS.s[k], &a->kids[i]);
    }
  }
  rj_free(j);
}

static void cs_persist_slot(rc_buf* b, const cs_slot* s) {
  rc_buf_printf(b, ",\"base_rev\":%" PRId64 ",\"base_hash\":\"%016" PRIx64 "\",\"owned_hash\":\"%016" PRIx64 "\"", s->base_rev,
                s->base_h, s->owned_h);
}

static void cs_persist(void) {
  rc_buf b;
  char path[420];
  CS.persist_req = 0;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"server_url\":");
  rc_buf_json_str(&b, G.server_url);
  rc_buf_puts(&b, ",\"game_id\":");
  rc_buf_json_str(&b, G.game_id);
  cs_persist_slot(&b, &CS.s[0]);
  if (CS.nslots > 1) {
    rc_buf_puts(&b, ",\"slots\":[");
    for (int i = 1; i < CS.nslots; i++) {
      rc_buf_printf(&b, "%s{\"slot\":%d", i > 1 ? "," : "", i);
      cs_persist_slot(&b, &CS.s[i]);
      rc_buf_putc(&b, '}');
    }
    rc_buf_putc(&b, ']');
  }
  rc_buf_puts(&b, "}\n");
  snprintf(path, sizeof(path), "%s", CS.path);
  rc_unlock(&MU);
  if (!b.oom && rc_file_write_atomic(path, b.p, b.len) != 0) logmsg(RCOMP_LOG_WARN, "cannot write %s", path);
  rc_buf_free(&b);
  rc_lock(&MU);
}

/* The server knows this device by a new name: what it said about the old one is void, and a save
   being played is claimed again. */
static void cs_paired(void) {
  for (int i = 0; i < RCOMP_SAVE_SLOTS_MAX; i++) {
    cs_slot* s = &CS.s[i];
    free(s->take);
    s->take = NULL;
    s->take_n = 0;
    s->take_rev = s->taken_rev = s->keep_rev = 0;
    s->backed_h = 0;
    s->holding = s->elsewhere = s->resolved = 0;
    s->claim_req = s->intent;
    s->hold_until = 0;
  }
  CS.unavailable = 0;
  CS.next_at = 0;
}

/* A local save not seen by the server that may still win over a newer head: written by this
   device while it played the save. A save never synced loses to the head there is (and is kept
   as a backup): the first device to upload sets the save the others start from. */
static int cs_owned(const cs_slot* s) { return CS.nslots > 1 || (s->owned_h && s->local_h == s->owned_h); }

/* The save here changed since it was the head's, after the head was written: the head is another
   save, but not a newer one. */
static int cs_local_newer(const cs_slot* s) {
  return s->local_n && !s->head_none && s->local_h != s->base_h && s->local_h != s->head_h && s->local_at > s->head_at;
}

/* What the file and the head as last seen call for: an upload, a download or nothing. */
static int cs_transfer(const cs_slot* s) {
  int clean;
  if (s->head_none) return s->local_n ? CS_PUT : CS_NONE;
  if (s->local_n && s->local_h == s->head_h) return CS_NONE;
  clean = !s->local_n || s->local_h == s->base_h;
  if (s->head_rev == s->base_rev && !clean && (s->holding || !s->holder_other)) return CS_PUT;
  if (clean && s->head_rev == s->base_rev) return CS_NONE;
  if (cs_local_newer(s) && cs_owned(s) && !s->elsewhere) return CS_FORCE;
  if (!clean && s->backed_h != s->local_h) return CS_BACKUP;
  if (s->taken_rev == s->head_rev) return CS_NONE;
  return s->take_rev == s->head_rev && s->take ? CS_NONE : CS_GET;
}

/* The next request and the save it is for, from what is known. */
static int cs_next(int64_t now, cs_slot** out) {
  int a = CS_NONE;
  for (int i = 0; i < CS.nslots; i++) {
    *out = &CS.s[i];
    if (CS.s[i].local_known && (!CS.s[i].resolved || now >= CS.next_check)) return CS_HEAD;
  }
  for (int i = 0; i < CS.nslots && a == CS_NONE; i++) {
    cs_slot* s = &CS.s[i];
    if (!s->local_known || now < s->hold_until) continue;
    a = s->claim_req ? CS_CLAIM : cs_transfer(s);
    *out = s;
  }
  return a;
}

/* A reply's head and holder. */
static void cs_apply_head(cs_slot* s, const rj* json) {
  const rj* h = rj_get(json, "head");
  const rj* o = rj_get(json, "holder");
  int mine;
  s->resolved = 1;
  if (!h || h->t != RJ_OBJ) {
    s->head_none = 1;
    s->head_rev = 0;
    s->head_h = 0;
  } else {
    s->head_none = 0;
    s->head_rev = rj_int(h, "rev", 0);
    s->head_h = hex64(rj_str(h, "hash", ""));
    s->head_at = rj_int(h, "saved_at", 0);
    cpy(s->head_name, sizeof(s->head_name), rj_str(h, "device_name", ""));
  }
  if (!s->head_none && s->head_rev == s->base_rev && s->head_h != s->base_h) {
    /* The same number, another save: the base is of another account. */
    s->base_rev = 0;
    s->base_h = s->owned_h = 0;
    CS.persist_req = 1;
  }
  mine = o && o->t == RJ_OBJ && rj_bool(o, "mine", 0);
  s->holder_other = o && o->t == RJ_OBJ && !mine;
  if (s->holding && !mine) {
    /* Another device loaded the save: what this one saves from now on is a backup. */
    s->elsewhere = 1;
    s->intent = 0;
    cpy(s->other, sizeof(s->other), s->holder_other ? rj_str(o, "device_name", "") : "");
    logmsg(RCOMP_LOG_INFO, "cloud save: now played on %s", s->other[0] ? s->other : "another device");
  }
  s->holding = mine;
  if (mine) s->elsewhere = 0;
  if (s->local_n && !s->head_none && s->local_h == s->head_h && (s->base_rev != s->head_rev || s->base_h != s->head_h)) {
    s->base_rev = s->head_rev;
    s->base_h = s->head_h;
    CS.persist_req = 1;
  }
  if (s->take && (s->head_none || s->take_rev != s->head_rev)) {
    free(s->take);
    s->take = NULL;
    s->take_n = 0;
  }
}

/* The reply about every slot; one it leaves out has no head. */
static void cs_apply_heads(const rj* json) {
  const rj* a = rj_get(json, "slots");
  for (int i = 0; i < CS.nslots; i++) {
    const rj* e = NULL;
    for (size_t k = 0; a && a->t == RJ_ARR && k < a->n; k++)
      if (rj_int(&a->kids[k], "slot", -1) == i) e = &a->kids[k];
    if (CS.s[i].local_known) cs_apply_head(&CS.s[i], e);
  }
}

static void cs_step(cs_slot* s, int action) {
  rc_buf b;
  reply r;
  int heads = action == CS_HEAD && CS.nslots > 1;
  const char* path = heads ? "/api/v1/device/save/heads" : "/api/v1/device/save/head";
  uint8_t* data = NULL;
  size_t n = 0;
  uint64_t sent_h = s->local_h;
  int64_t want = s->head_rev;
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"device_token\":");
  rc_buf_json_str(&b, G.token);
  if (CS.nslots > 1 && !heads) rc_buf_printf(&b, ",\"slot\":%d", (int)(s - CS.s));
  rc_buf_printf(&b, ",\"base_rev\":%" PRId64, s->base_rev);
  if (action == CS_CLAIM) {
    path = "/api/v1/device/save/claim";
    if (s->local_n) rc_buf_printf(&b, ",\"hash\":\"%016" PRIx64 "\"", s->local_h);
  } else if (action == CS_GET) {
    path = "/api/v1/device/save/get";
    rc_buf_printf(&b, ",\"rev\":%" PRId64, want);
  } else if (action == CS_PUT || action == CS_FORCE || action == CS_BACKUP) {
    path = "/api/v1/device/save/put";
    n = s->local_n;
    rc_buf_printf(&b, ",\"saved_at\":%" PRId64 ",\"as\":\"%s\"%s,\"data\":\"", s->local_at, action == CS_BACKUP ? "backup" : "head",
                  action == CS_FORCE ? ",\"force\":true" : "");
    data = (uint8_t*)malloc(rc_b64_encoded_len(n) + 1);
    if (data) {
      size_t m = rc_b64_encode(s->local, n, (char*)data);
      rc_buf_append(&b, data, m);
    }
    rc_buf_puts(&b, "\"");
  }
  rc_buf_putc(&b, '}');
  free(data);
  rc_unlock(&MU);
  if (b.oom) memset(&r, 0, sizeof(r));
  else do_post(path, b.p, b.len, &r);
  rc_buf_free(&b);
  rc_lock(&MU);
  int64_t now = rc_mono_ms();
  if (!CS.on) {
    reply_free(&r);
    return;
  }
  if (r.status == 401) {
    drop_token_locked("unpaired by server");
  } else if (r.status == 404 && strcmp(rj_str(r.json, "error", ""), "no_cloud_save") == 0) {
    if (!CS.unavailable) logmsg(RCOMP_LOG_INFO, "cloud save: not offered by the server");
    CS.unavailable = 1;
    CS.next_at = now + 600000;
  } else if (r.ok || r.status == 409) {
    CS.fail = 0;
    CS.unavailable = 0;
    if (heads) cs_apply_heads(r.json);
    else if (action != CS_GET) cs_apply_head(s, r.json);
    if (action == CS_HEAD) CS.next_check = now + RC_SAVE_CHECK_MS;
    if (action == CS_CLAIM) {
      s->claim_req = 0;
      if (!rj_bool(r.json, "granted", 0) && s->keep_rev && s->keep_rev == s->head_rev) {
        logmsg(RCOMP_LOG_INFO, "cloud save: playing the save kept here");
      } else if (!rj_bool(r.json, "granted", 0)) {
        s->intent = 0; /* the game runs an older save than the head */
        logmsg(RCOMP_LOG_INFO, "cloud save: a newer save is on the server");
      }
    }
    if ((action == CS_PUT || action == CS_FORCE) && r.ok && sent_h == s->local_h) {
      s->base_rev = rj_int(r.json, "rev", s->base_rev);
      s->base_h = sent_h;
      CS.persist_req = 1;
      logmsg(RCOMP_LOG_INFO, "cloud save: uploaded revision %" PRId64, s->base_rev);
    }
    if (action == CS_BACKUP && r.ok) {
      s->backed_h = sent_h;
      logmsg(RCOMP_LOG_INFO, "cloud save: kept this save as backup revision %" PRId64, rj_int(r.json, "rev", 0));
    }
    if (action == CS_GET && r.ok) {
      const char* enc = rj_str(r.json, "data", "");
      size_t sl = strlen(enc);
      uint8_t* bytes = (uint8_t*)malloc(sl / 4 * 3 + 3);
      size_t bn = bytes ? rc_b64_decode(enc, sl, bytes) : 0;
      if (bytes && bn && blob_hash(bytes, bn) == hex64(rj_str(r.json, "hash", ""))) {
        free(s->take);
        s->take = bytes;
        s->take_n = bn;
        s->take_rev = rj_int(r.json, "rev", want);
        s->take_h = blob_hash(bytes, bn);
        logmsg(RCOMP_LOG_INFO, "cloud save: revision %" PRId64 " from %s is ready", s->take_rev, rj_str(r.json, "device_name", "?"));
      } else {
        free(bytes);
        s->hold_until = now + 60000;
        logmsg(RCOMP_LOG_WARN, "cloud save: revision %" PRId64 " did not decode", want);
      }
    }
  } else if (CS.nslots > 1 && !heads && (r.status == 400 || r.status == 404 || r.status == 413)) {
    /* Refused for what it is: the other slots go on. */
    s->hold_until = now + 600000;
    logmsg(RCOMP_LOG_WARN, "cloud save: slot %d refused (HTTP %d)", (int)(s - CS.s), r.status);
  } else {
    CS.fail++;
    CS.next_at = now + backoff_ms_for(CS.fail);
    logmsg(RCOMP_LOG_WARN, "cloud save: HTTP %d", r.status);
  }
  reply_free(&r);
}

/* An upload the final flush should make and its save, or CS_NONE. Lock held. */
static int cs_pending(cs_slot** out) {
  if (!CS.on || CS.locked || !G.token[0]) return CS_NONE;
  for (int i = 0; i < CS.nslots; i++) {
    cs_slot* s = &CS.s[i];
    int a;
    if (!s->resolved || !s->local_n || s->hold_until > rc_mono_ms()) continue;
    a = cs_transfer(s);
    *out = s;
    if (a == CS_PUT || a == CS_FORCE || a == CS_BACKUP) return a;
  }
  return CS_NONE;
}

/* One request when one is due: 1 when it did something. Lock held. */
static int cs_work(int64_t now) {
  cs_slot* s = NULL;
  int a;
  if (CS.persist_req && CS.on) {
    cs_persist();
    return 1;
  }
  if (!CS.on || CS.locked || !G.token[0] || now < CS.next_at) return 0;
  a = cs_next(now, &s);
  if (a == CS_NONE) return 0;
  cs_step(s, a);
  return 1;
}

static void worker_main(void* arg) {
  (void)arg;
  rc_lock(&MU);
  while (!G.stopping) {
    int64_t now = rc_mono_ms();
    int idx;
    if (G.ntrash) {
      flush_trash();
      continue;
    }
    if (G.persist_req) {
      do_persist();
      continue;
    }
    if (G.cat_persist_req) {
      do_persist_catalogue();
      continue;
    }
    if (G.unpair_req) {
      do_unpair();
      continue;
    }
    if (G.pair_req) {
      do_pair_start();
      continue;
    }
    if (G.pair_state == RCOMP_PAIR_PENDING && G.pair_secret[0]) {
      if (now > G.pair_expires_ms) {
        G.pair_state = RCOMP_PAIR_EXPIRED;
        G.pair_secret[0] = 0;
        continue;
      }
      if (now >= G.next_poll_at) {
        do_pair_poll();
        continue;
      }
    }
    if ((idx = find_raw()) >= 0) {
      do_encode(idx);
      continue;
    }
    if ((idx = find_araw()) >= 0) {
      do_aencode(idx);
      continue;
    }
    if (G.token[0]) {
      sreq_expire(now);
      if (G.fetch_req) {
        do_fetch(G.fetch_req & RC_FETCH_CAT ? 0 : 1);
        continue;
      }
      if (now >= G.next_sync_at && (G.need_full || G.dirty)) {
        do_sync(0);
        continue;
      }
      if (cs_work(now)) continue;
      if (now >= G.next_ping_at || (G.ping_now && !G.pfail)) {
        do_ping();
        continue;
      }
      if ((idx = find_relay()) >= 0) {
        do_relay(idx);
        continue;
      }
      if (now >= G.next_upload_at && (idx = find_ready()) >= 0) {
        do_upload(idx);
        continue;
      }
      if (now >= G.next_aupload_at && (idx = find_aready()) >= 0) {
        do_aupload(idx);
        continue;
      }
    }
    rc_cond_wait_ms(&CV, &MU, 200);
  }

  /* Final flush: spool unfinished shots, then one delta within the budget. */
  {
    int idx;
    while ((idx = find_raw()) >= 0) do_encode(idx);
    while ((idx = find_araw()) >= 0) do_aencode(idx);
    /* A save written as the game closes goes up first, with a budget of its own. */
    cs_slot* sl = NULL;
    int up = cs_pending(&sl);
    int64_t until = rc_mono_ms() + RC_SAVE_FLUSH_MS - 200;
    int builtin = G.tp.post_json == rc_builtin_post;
    while (up != CS_NONE) {
      int64_t left = until - rc_mono_ms();
      if (left < 200) break;
      if (builtin) rc_builtin_set_timeout_ms((int)left);
      cs_step(sl, up);
      sl->hold_until = INT64_MAX; /* one try each */
      up = cs_pending(&sl);
    }
    if (builtin) rc_builtin_set_timeout_ms(15000);
    if (CS.persist_req) cs_persist();
    if (G.token[0] && (G.need_full || G.dirty)) do_sync(1);
    if (G.persist_req) do_persist();
    if (G.cat_persist_req) do_persist_catalogue();
    flush_trash();
  }
  G.worker_done = 1;
  rc_cond_broadcast(&CV);
  if (G.abandoned) { /* shutdown gave up waiting; nobody will join us */
    for (int i = 0; i < G.nq; i++) {
      free(G.q[i].s.jpg);
      free(G.q[i].s.ui_png);
      free(G.q[i].rgb);
      free(G.q[i].ui_rgba);
    }
    free(G.cats.p); free(G.mdefs.p); free(G.sdefs.p); free(G.adefs.p);
    for (int i = 0; i < G.nresp; i++) resp_free(&G.resp[i]);
    free_state();
    G.inited = 0;
  }
  rc_unlock(&MU);
}

/* ---- public API ---- */

int rcomp_abi_version(void) { return RCOMP_ABI_VERSION; }
int rcomp_abi_minor(void) { return RCOMP_ABI_MINOR; }
const rcomp_transport* rcomp_builtin_transport(void) { return rc_builtin_transport(); }
int rcomp_builtin_post_timed(const char* url, const char* body, size_t len, int timeout_ms, char** out_body, size_t* out_len) {
  return rc_builtin_post_ms(url, body, len, timeout_ms, out_body, out_len);
}

int rcomp_init(const rcomp_config* cfg) {
  rcomp_config c;
  size_t sz;
  const rcomp_transport* tp;
  size_t ulen;
  if (!cfg || cfg->struct_size < offsetof(rcomp_config, shot_max_bytes) + sizeof(int)) return RCOMP_ERR_ARG;
  memset(&c, 0, sizeof(c));
  sz = cfg->struct_size < sizeof(c) ? cfg->struct_size : sizeof(c);
  memcpy(&c, cfg, sz);
  if (!c.server_url || !c.game_id || !valid_id(c.game_id)) return RCOMP_ERR_ARG;
  if (strncmp(c.server_url, "http://", 7) != 0 && strncmp(c.server_url, "https://", 8) != 0) return RCOMP_ERR_ARG;
  ulen = strlen(c.server_url);
  if (ulen >= sizeof(G.server_url)) return RCOMP_ERR_ARG;
  tp = c.transport;
  if (tp && !tp->post_json) return RCOMP_ERR_ARG;
  if (!tp) tp = rc_builtin_transport();
  if (!tp) return RCOMP_ERR_NO_TRANSPORT;

  rc_lock(&MU);
  if (G.inited) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  memset(&G, 0, sizeof(G));
  cs_reset();
  G.tp = *tp;
  G.log = c.log;
  G.log_user = c.log_user;
  cpy(G.server_url, sizeof(G.server_url), c.server_url);
  for (size_t n = strlen(G.server_url); n > 0 && G.server_url[n - 1] == '/'; n--) G.server_url[n - 1] = 0;
  cpy(G.game_id, sizeof(G.game_id), c.game_id);
  cpy(G.game_version, sizeof(G.game_version), c.game_version ? c.game_version : "");
  cpy(G.platform, sizeof(G.platform), c.platform ? c.platform : "unknown");
  if (c.device_name && *c.device_name) cpy(G.device_name, sizeof(G.device_name), c.device_name);
  else rc_hostname(G.device_name, sizeof(G.device_name));
  if (!G.device_name[0]) cpy(G.device_name, sizeof(G.device_name), "unknown");
  G.cfg_max_dim = G.max_dim = c.shot_max_dim > 0 ? c.shot_max_dim : 1280;
  G.cfg_max_bytes = G.max_bytes = c.shot_max_bytes > 0 ? c.shot_max_bytes : 200 * 1024;
  G.max_ui_bytes = RC_SHOT_UI_BYTES;
  G.next_sync_ms = RC_SYNC_DEFAULT_MS;
  G.auto_left = G.manual_left = -1;
  G.last_shot[0] = G.last_shot[1] = -1000000;
  G.next_item_id = 1;
  G.next_aitem_id = 1;
  G.need_full = 1;
  G.playing = 1;
  G.next_ping_ms = RC_PING_DEFAULT_S * 1000;

  if (c.data_dir && *c.data_dir && strlen(c.data_dir) < sizeof(G.data_dir) - 20) {
    cpy(G.data_dir, sizeof(G.data_dir), c.data_dir);
    snprintf(G.spool_dir, sizeof(G.spool_dir), "%s/spool", G.data_dir);
    snprintf(G.file_path, sizeof(G.file_path), "%s/companion.json", G.data_dir);
    snprintf(G.cat_path, sizeof(G.cat_path), "%s/catalogue.json", G.data_dir);
    G.persist = rc_mkdir_p(G.spool_dir) == 0;
    if (!G.persist) logmsg(RCOMP_LOG_WARN, "data_dir not writable, running without persistence");
  }
  load_companion_file();
  load_catalogue_cache();
  if (!G.install_id[0]) {
    uint8_t raw[16];
    if (rc_random(raw, sizeof(raw)) != 0) {
      int64_t t = rc_unix_time() ^ rc_mono_ms();
      memcpy(raw, &t, sizeof(t));
      memcpy(raw + 8, &t, sizeof(t));
    }
    for (int i = 0; i < 16; i++) snprintf(G.install_id + i * 2, 3, "%02x", raw[i]);
    G.persist_req = 1;
  }
  if (G.token[0]) {
    G.pair_state = RCOMP_PAIR_PAIRED;
    G.next_sync_at = G.next_ping_at = rc_mono_ms() + 2000; /* give the host time to define and set state */
  }
  if (G.persist) {
    rc_shot shots[RC_SPOOL_MAX];
    char paths[RC_SPOOL_MAX][400];
    int n = rc_spool_load(G.spool_dir, shots, paths);
    for (int i = 0; i < n; i++) {
      qitem* it = &G.q[G.nq++];
      it->id = G.next_item_id++;
      it->s = shots[i];
      it->state = ITEM_READY;
      snprintf(it->path, sizeof(it->path), "%s", paths[i]);
    }
  }
  if (G.persist) aspool_load();
  G.sess.playing = 1;
  G.sess_set = 1;
  G.dirty = 1;
  G.inited = 1;
  if (rc_thread_start(&G.th, worker_main, NULL) != 0) {
    for (int i = 0; i < G.nq; i++) {
      free(G.q[i].s.jpg);
      free(G.q[i].s.ui_png);
    }
    for (int i = 0; i < G.nresp; i++) resp_free(&G.resp[i]);
    free_state();
    memset(&G, 0, sizeof(G));
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  live_start_locked(&c, tp);
  rc_unlock(&MU);
  return RCOMP_OK;
}

void rcomp_shutdown(void) {
  rc_thread th;
  live_stop();
  rc_lock(&MU);
  if (!G.inited || G.stopping) {
    rc_unlock(&MU);
    return;
  }
  if (G.sess_set && G.sess.playing) {
    G.sess.playing = 0;
    G.dirty = 1;
  }
  G.stopping = 1;
  rc_cond_broadcast(&CV);
  cs_slot* pending = NULL;
  int64_t deadline = rc_mono_ms() + RC_FINAL_FLUSH_MS + (cs_pending(&pending) != CS_NONE ? RC_SAVE_FLUSH_MS : 0);
  while (!G.worker_done && rc_mono_ms() < deadline) rc_cond_wait_ms(&CV, &MU, 50);
  th = G.th;
  if (!G.worker_done) {
    G.abandoned = 1;
    rc_thread_detach(&th);
    rc_unlock(&MU);
    return;
  }
  rc_unlock(&MU);
  rc_thread_join(&th);
  rc_lock(&MU);
  for (int i = 0; i < G.nq; i++) {
    free(G.q[i].s.jpg);
    free(G.q[i].s.ui_png);
    free(G.q[i].rgb);
    free(G.q[i].ui_rgba);
  }
  free(G.cats.p); free(G.mdefs.p); free(G.sdefs.p); free(G.adefs.p);
  for (int i = 0; i < G.nresp; i++) resp_free(&G.resp[i]);
    free_state();
  cs_reset();
  memset(&G, 0, sizeof(G));
  rc_unlock(&MU);
}

#define ENTER(ret)                         \
  rc_lock(&MU);                            \
  if (!G.inited || G.stopping) {           \
    rc_unlock(&MU);                        \
    return (ret);                          \
  }

int rcomp_pair_begin(void) {
  ENTER(RCOMP_ERR_STATE)
  if (G.token[0]) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  if (G.pair_state == RCOMP_PAIR_PENDING) { /* already asking or showing a code */
    rc_unlock(&MU);
    return RCOMP_OK;
  }
  G.pair_state = RCOMP_PAIR_PENDING;
  G.pair_req = 1;
  G.pair_code[0] = G.pair_code_raw[0] = G.pair_secret[0] = G.pair_url[0] = 0;
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_pair_get(rcomp_pair_info* out) {
  if (!out) return RCOMP_ERR_ARG;
  memset(out, 0, sizeof(*out));
  ENTER(RCOMP_ERR_STATE)
  out->state = G.pair_state;
  snprintf(out->code, sizeof(out->code), "%s", G.pair_code);
  snprintf(out->url, sizeof(out->url), "%s", G.pair_url);
  snprintf(out->user_name, sizeof(out->user_name), "%s", G.user_name);
  if (G.pair_state == RCOMP_PAIR_PENDING && G.pair_secret[0]) {
    int64_t left = (G.pair_expires_ms - rc_mono_ms()) / 1000;
    out->expires_in = left > 0 ? (int)left : 0;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_unpair(void) {
  ENTER(RCOMP_ERR_STATE)
  if (!G.token[0]) {
    int was_pending = G.pair_state == RCOMP_PAIR_PENDING;
    G.pair_state = RCOMP_PAIR_NONE; /* cancels a pending pairing */
    G.pair_secret[0] = G.pair_code[0] = G.pair_url[0] = 0;
    rc_unlock(&MU);
    return was_pending ? RCOMP_OK : RCOMP_ERR_STATE;
  }
  snprintf(G.unpair_token, sizeof(G.unpair_token), "%s", G.token);
  G.unpair_req = 1;
  G.token[0] = 0;
  G.user_name[0] = 0;
  G.live = 0;
  live_refresh_locked(0);
  free(G.st_json);
  G.st_json = NULL;
  G.st_len = 0;
  sreq_fail_all("unpaired");
  G.pair_state = RCOMP_PAIR_NONE;
  G.persist_req = 1;
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_is_paired(void) {
  ENTER(0)
  int r = G.token[0] != 0;
  rc_unlock(&MU);
  return r;
}

int rcomp_server_time_ms(int64_t* ms) {
  if (!ms) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  int known = G.clock_set;
  if (known) *ms = rc_mono_ms() + G.clock_off;
  rc_unlock(&MU);
  return known ? RCOMP_OK : RCOMP_ERR_STATE;
}

/* definitions */

static int def_commit(vec* v, size_t esz, const void* tmp, int max) {
  const char* id = (const char*)tmp;
  void* e = vec_find(v, esz, id);
  if (e) {
    if (memcmp(e, tmp, esz) == 0) return 0;
  } else {
    if (v->n >= max) return RCOMP_ERR_LIMIT;
    e = vec_add(v, esz);
    if (!e) return RCOMP_ERR_NOMEM;
  }
  memcpy(e, tmp, esz);
  G.need_full = 1; /* definitions travel with full syncs only */
  return 0;
}

int rcomp_define_category(const char* id, const char* title, int order) {
  cat_def d;
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  memset(&d, 0, sizeof(d));
  cpy(d.id, sizeof(d.id), id);
  cpy(d.title, sizeof(d.title), title && *title ? title : id);
  d.order = order;
  ENTER(RCOMP_ERR_STATE)
  int r = def_commit(&G.cats, sizeof(d), &d, RC_MAX_CAT);
  rc_unlock(&MU);
  return r;
}

int rcomp_define_milestone(const char* id, const char* title, const char* desc, const char* category, int total,
                           int secret, int order) {
  ms_def d;
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  memset(&d, 0, sizeof(d));
  cpy(d.id, sizeof(d.id), id);
  cpy(d.title, sizeof(d.title), title && *title ? title : id);
  cpy(d.desc, sizeof(d.desc), desc);
  cpy(d.category, sizeof(d.category), category);
  d.total = total;
  d.secret = secret != 0;
  d.order = order;
  ENTER(RCOMP_ERR_STATE)
  int r = def_commit(&G.mdefs, sizeof(d), &d, RC_MAX_MS);
  rc_unlock(&MU);
  return r;
}

int rcomp_define_stat(const char* id, const char* title, const char* unit, const char* category, int order) {
  stat_def d;
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  memset(&d, 0, sizeof(d));
  cpy(d.id, sizeof(d.id), id);
  cpy(d.title, sizeof(d.title), title && *title ? title : id);
  cpy(d.unit, sizeof(d.unit), unit && *unit ? unit : "raw");
  cpy(d.category, sizeof(d.category), category);
  d.order = order;
  ENTER(RCOMP_ERR_STATE)
  int r = def_commit(&G.sdefs, sizeof(d), &d, RC_MAX_STAT);
  rc_unlock(&MU);
  return r;
}

int rcomp_define_achievement(const char* id, const char* title, const char* desc, int gamerscore, int secret) {
  ach_def d;
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  memset(&d, 0, sizeof(d));
  cpy(d.id, sizeof(d.id), id);
  cpy(d.title, sizeof(d.title), title && *title ? title : id);
  cpy(d.desc, sizeof(d.desc), desc);
  d.gamerscore = gamerscore;
  d.secret = secret != 0;
  ENTER(RCOMP_ERR_STATE)
  int r = def_commit(&G.adefs, sizeof(d), &d, RC_MAX_ACH);
  rc_unlock(&MU);
  return r;
}

/* state */

int rcomp_set_milestone(const char* id, int done, int progress) {
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  ms_st* e = (ms_st*)vec_find(&G.ms, sizeof(ms_st), id);
  ms_v nv;
  int64_t now = rc_unix_time();
  if (!e) {
    if (G.ms.n >= RC_MAX_MS || !(e = (ms_st*)vec_add(&G.ms, sizeof(ms_st)))) {
      rc_unlock(&MU);
      return RCOMP_ERR_LIMIT;
    }
    cpy(e->id, sizeof(e->id), id);
    memset(&e->cur, 0, sizeof(e->cur));
  }
  nv.done = done != 0;
  nv.progress = progress;
  nv.at = !nv.done ? 0 : (e->cur.done ? e->cur.at : now);
  if (!ms_eq(&nv, &e->cur) || !e->ack_valid) {
    e->cur = nv;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

static int set_stat(const char* id, const stat_v* nv, int64_t add) {
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  stat_st* e = (stat_st*)vec_find(&G.stats, sizeof(stat_st), id);
  stat_v v = *nv;
  if (!e) {
    if (G.stats.n >= RC_MAX_STAT || !(e = (stat_st*)vec_add(&G.stats, sizeof(stat_st)))) {
      rc_unlock(&MU);
      return RCOMP_ERR_LIMIT;
    }
    cpy(e->id, sizeof(e->id), id);
  } else if (e->isbd) {
    rc_unlock(&MU);
    return RCOMP_ERR_ARG;
  } else if (add) {
    v = e->cur;
    if (v.isf) v.f += (double)add;
    else v.i += add;
  }
  if (!stat_eq(&v, &e->cur) || !e->ack_valid) {
    e->cur = v;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_stat_i64(const char* id, int64_t v) {
  stat_v nv = {0, v, 0};
  return set_stat(id, &nv, 0);
}

int rcomp_set_stat_f64(const char* id, double v) {
  stat_v nv = {1, 0, isfinite(v) ? v : 0};
  return set_stat(id, &nv, 0);
}

int rcomp_add_stat_i64(const char* id, int64_t delta) {
  stat_v nv = {0, delta, 0};
  return set_stat(id, &nv, delta);
}

static int set_bd(const char* id, const char* key, double value, int add) {
  stat_st* e;
  bd_ent* be = NULL;
  if (!valid_id(id) || !bd_valid_key(key)) return RCOMP_ERR_ARG;
  if (!isfinite(value)) value = 0;
  ENTER(RCOMP_ERR_STATE)
  e = (stat_st*)vec_find(&G.stats, sizeof(stat_st), id);
  if (!e) {
    if (G.stats.n >= RC_MAX_STAT || !(e = (stat_st*)vec_add(&G.stats, sizeof(stat_st)))) {
      rc_unlock(&MU);
      return RCOMP_ERR_LIMIT;
    }
    cpy(e->id, sizeof(e->id), id);
    e->isbd = 1;
  } else if (!e->isbd) {
    rc_unlock(&MU);
    return RCOMP_ERR_ARG;
  }
  for (int i = 0; i < e->nbd; i++)
    if (strcmp(e->bd[i].key, key) == 0) {
      be = &e->bd[i];
      break;
    }
  if (!be) {
    if (e->nbd >= RC_MAX_BD_KEYS) {
      rc_unlock(&MU);
      return RCOMP_ERR_LIMIT;
    }
    if (!bd_grow(e)) {
      rc_unlock(&MU);
      return RCOMP_ERR_NOMEM;
    }
    be = &e->bd[e->nbd++];
    memset(be, 0, sizeof(*be));
    cpy(be->key, sizeof(be->key), key);
    be->cur = value;
    G.dirty = 1;
  } else {
    double nv = add ? be->cur + value : value;
    if (nv != be->cur || !be->ack_valid) {
      be->cur = nv;
      G.dirty = 1;
    }
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_stat_breakdown(const char* id, const char* key, double value) { return set_bd(id, key, value, 0); }
int rcomp_add_stat_breakdown(const char* id, const char* key, double delta) { return set_bd(id, key, delta, 1); }

int rcomp_set_achievement(const char* id, int unlocked, int64_t unlocked_at) {
  if (!valid_id(id)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  ach_st* e = (ach_st*)vec_find(&G.achs, sizeof(ach_st), id);
  ach_v nv;
  if (!e) {
    if (G.achs.n >= RC_MAX_ACH || !(e = (ach_st*)vec_add(&G.achs, sizeof(ach_st)))) {
      rc_unlock(&MU);
      return RCOMP_ERR_LIMIT;
    }
    cpy(e->id, sizeof(e->id), id);
  }
  nv.unlocked = unlocked != 0;
  nv.at = !nv.unlocked ? 0 : unlocked_at > 0 ? unlocked_at : (e->cur.unlocked ? e->cur.at : rc_unix_time());
  if (!ach_eq(&nv, &e->cur) || !e->ack_valid) {
    e->cur = nv;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

static int set_location_impl(const char* map_id, double x, double y, int has_heading, double heading, const char* label) {
  loc_v nv;
  /* NULL or "" map_id is a label-only location for games without maps. */
  if ((map_id && *map_id && !valid_id(map_id)) || !isfinite(x) || !isfinite(y)) return RCOMP_ERR_ARG;
  if (has_heading && !isfinite(heading)) return RCOMP_ERR_ARG;
  memset(&nv, 0, sizeof(nv));
  cpy(nv.map_id, sizeof(nv.map_id), map_id);
  cpy(nv.label, sizeof(nv.label), label);
  nv.x = x;
  nv.y = y;
  nv.has_heading = has_heading;
  nv.heading = has_heading ? heading : 0;
  ENTER(RCOMP_ERR_STATE)
  nv.has_actors = G.loc.has_actors; /* actors have their own setter */
  nv.nact = G.loc.nact;
  memcpy(nv.act, G.loc.act, sizeof(nv.act[0]) * (size_t)nv.nact);
  if (!G.loc_set || !loc_eq(&nv, &G.loc)) {
    G.loc = nv;
    G.loc_set = 1;
    G.dirty = 1;
    live_push_locked(&nv);
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_location(const char* map_id, double x, double y, const char* label) {
  return set_location_impl(map_id, x, y, 0, 0, label);
}

int rcomp_set_location_heading(const char* map_id, double x, double y, double heading, const char* label) {
  return set_location_impl(map_id, x, y, 1, heading, label);
}

int rcomp_set_actors(const rcomp_actor* actors, int count) {
  if (count < 0 || (count > 0 && !actors)) return RCOMP_ERR_ARG;
  if (count > RC_MAX_ACTORS) count = RC_MAX_ACTORS;
  for (int i = 0; i < count; i++) {
    if (!actors[i].id || !*actors[i].id || strlen(actors[i].id) > 32 || !isfinite(actors[i].x) || !isfinite(actors[i].y) ||
        (actors[i].has_heading && !isfinite(actors[i].heading)))
      return RCOMP_ERR_ARG;
  }
  ENTER(RCOMP_ERR_STATE)
  {
    loc_v nv = G.loc; /* the stack copy keeps the compare cheap and the lock short */
    nv.has_actors = 1; /* lets the PWA tell "none" from "not reported" */
    nv.nact = count;
    for (int i = 0; i < count; i++) {
      act_v* a = &nv.act[i];
      memset(a, 0, sizeof(*a));
      cpy(a->id, sizeof(a->id), actors[i].id);
      cpy(a->kind, sizeof(a->kind), actors[i].kind);
      cpy(a->label, sizeof(a->label), actors[i].label);
      a->x = actors[i].x;
      a->y = actors[i].y;
      a->has_heading = actors[i].has_heading != 0;
      a->heading = a->has_heading ? actors[i].heading : 0;
    }
    if (!loc_eq(&nv, &G.loc)) {
      G.loc = nv;
      if (G.loc_set) {
        G.dirty = 1;
        live_push_locked(&G.loc);
      }
    }
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_flags(int first, const uint8_t* bits, int byte_count) {
  if (first < 0 || byte_count < 0 || byte_count > RC_MAX_FLAG_BYTES || (byte_count > 0 && !bits)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  if (byte_count == 0) {
    if (G.flags_set) {
      G.flags_set = 0;
      G.dirty = 1;
    }
  } else if (!G.flags_set || G.flags.first != first || G.flags.n != byte_count ||
             memcmp(G.flags.bits, bits, (size_t)byte_count) != 0) {
    G.flags.first = first;
    G.flags.n = byte_count;
    memcpy(G.flags.bits, bits, (size_t)byte_count);
    G.flags_set = 1;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

static int inv_cmp_item(const void* a, const void* b) {
  return strcmp(((const rcomp_item*)a)->id, ((const rcomp_item*)b)->id);
}
static int inv_cmp_holder(const void* a, const void* b) {
  return strcmp(((const rcomp_holder*)a)->holder, ((const rcomp_holder*)b)->holder);
}

/* An empty slot may be "" or "0". */
static int inv_slot_ok(const char* s) { return s && (!s[0] || valid_id(s)); }

/* Sorted by id so an unchanged inventory serialises to the same text. */
int rcomp_set_inventory(const rcomp_item* items, int item_count, const rcomp_holder* holders, int holder_count) {
  rcomp_item* it = NULL;
  rcomp_holder* ho = NULL;
  rc_buf b;
  int n = 0, rc = RCOMP_OK;
  if (item_count < 0 || holder_count < 0 || item_count > RC_MAX_INV_ITEMS || holder_count > RC_MAX_INV_HOLDERS ||
      (item_count > 0 && !items) || (holder_count > 0 && !holders))
    return RCOMP_ERR_ARG;
  for (int i = 0; i < item_count; i++)
    if (!valid_id(items[i].id)) return RCOMP_ERR_ARG;
  for (int i = 0; i < holder_count; i++) {
    if (!valid_id(holders[i].holder) || holders[i].slot_count < 0 || holders[i].slot_count > RC_MAX_INV_SLOTS ||
        (holders[i].slot_count > 0 && !holders[i].slots))
      return RCOMP_ERR_ARG;
    for (int j = 0; j < holders[i].slot_count; j++)
      if (!inv_slot_ok(holders[i].slots[j])) return RCOMP_ERR_ARG;
  }
  it = (rcomp_item*)malloc((size_t)(item_count + 1) * sizeof(*it));
  ho = (rcomp_holder*)malloc((size_t)(holder_count + 1) * sizeof(*ho));
  if (!it || !ho) {
    free(it);
    free(ho);
    return RCOMP_ERR_NOMEM;
  }
  for (int i = 0; i < item_count; i++)
    if (items[i].count > 0) it[n++] = items[i];
  qsort(it, (size_t)n, sizeof(*it), inv_cmp_item);
  if (holder_count) memcpy(ho, holders, (size_t)holder_count * sizeof(*ho));
  qsort(ho, (size_t)holder_count, sizeof(*ho), inv_cmp_holder);
  rc_buf_init(&b);
  rc_buf_puts(&b, "{\"items\":{");
  for (int i = 0; i < n; i++) {
    if (i) rc_buf_putc(&b, ',');
    rc_buf_json_str(&b, it[i].id);
    rc_buf_putc(&b, ':');
    rc_buf_json_i64(&b, it[i].count > 2147483648LL ? 2147483648LL : it[i].count);
  }
  rc_buf_puts(&b, "},\"worn\":{");
  for (int i = 0; i < holder_count; i++) {
    if (i) rc_buf_putc(&b, ',');
    rc_buf_json_str(&b, ho[i].holder);
    rc_buf_puts(&b, ":[");
    for (int j = 0; j < ho[i].slot_count; j++) {
      if (j) rc_buf_putc(&b, ',');
      rc_buf_json_str(&b, ho[i].slots[j]);
    }
    rc_buf_putc(&b, ']');
  }
  rc_buf_puts(&b, "}}");
  free(it);
  free(ho);
  if (b.oom) {
    rc_buf_free(&b);
    return RCOMP_ERR_NOMEM;
  }
  ENTER(RCOMP_ERR_STATE)
  if (G.inv_set != 1 || strcmp(G.inv, rc_buf_cstr(&b)) != 0) {
    char* copy = dupstr(rc_buf_cstr(&b));
    if (copy) {
      free(G.inv);
      G.inv = copy;
      G.inv_set = 1;
      G.dirty = 1;
    } else {
      rc = RCOMP_ERR_NOMEM;
    }
  }
  rc_unlock(&MU);
  rc_buf_free(&b);
  return rc;
}

int rcomp_clear_inventory(void) {
  ENTER(RCOMP_ERR_STATE)
  if (G.inv_set != 2) {
    free(G.inv);
    G.inv = NULL;
    G.inv_set = 2;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

#define RC_MAX_ALBUM_FIELDS 16

/* Hundredths, so a value that drifts slowly is not a change every tick. Plain
   arithmetic, so the library needs no libm. */
static double album_q100(double v) {
  return (double)(long long)(v * 100.0 + (v < 0 ? -0.5 : 0.5)) / 100.0;
}

int rcomp_set_album(const rcomp_album_entry* entries, int count) {
  rc_buf b;
  int rc = RCOMP_OK;
  if (count < 0 || count > RC_MAX_ALBUM || (count > 0 && !entries)) return RCOMP_ERR_ARG;
  for (int i = 0; i < count; i++) {
    const rcomp_album_entry* e = &entries[i];
    if (!valid_id(e->key)) return RCOMP_ERR_ARG;
    for (int j = 0; j < i; j++)
      if (strcmp(e->key, entries[j].key) == 0) return RCOMP_ERR_ARG;
    if (e->field_count < 0 || e->field_count > RC_MAX_ALBUM_FIELDS || (e->field_count > 0 && !e->fields)) return RCOMP_ERR_ARG;
    for (int f = 0; f < e->field_count; f++) {
      if (!valid_id(e->fields[f].id) || !isfinite(e->fields[f].value) || e->fields[f].value > 1e12 || e->fields[f].value < -1e12) return RCOMP_ERR_ARG;
      for (int g = 0; g < f; g++)
        if (strcmp(e->fields[f].id, e->fields[g].id) == 0) return RCOMP_ERR_ARG;
    }
  }
  rc_buf_init(&b);
  rc_buf_putc(&b, '[');
  for (int i = 0; i < count; i++) {
    const rcomp_album_entry* e = &entries[i];
    if (i) rc_buf_putc(&b, ',');
    rc_buf_puts(&b, "{\"key\":");
    rc_buf_json_str(&b, e->key);
    rc_buf_puts(&b, ",\"taken_at\":");
    rc_buf_json_i64(&b, e->taken_at > 0 ? e->taken_at : 0);
    rc_buf_puts(&b, ",\"fields\":{");
    for (int f = 0; f < e->field_count; f++) {
      if (f) rc_buf_putc(&b, ',');
      rc_buf_json_str(&b, e->fields[f].id);
      rc_buf_putc(&b, ':');
      rc_buf_json_f64(&b, album_q100(e->fields[f].value));
    }
    rc_buf_puts(&b, "}}");
  }
  rc_buf_putc(&b, ']');
  if (b.oom) {
    rc_buf_free(&b);
    return RCOMP_ERR_NOMEM;
  }
  ENTER(RCOMP_ERR_STATE)
  if (G.alb_set != 1 || strcmp(G.alb, rc_buf_cstr(&b)) != 0) {
    char* copy = dupstr(rc_buf_cstr(&b));
    if (copy) {
      free(G.alb);
      G.alb = copy;
      G.alb_set = 1;
      G.dirty = 1;
    } else {
      rc = RCOMP_ERR_NOMEM;
    }
  }
  rc_unlock(&MU);
  rc_buf_free(&b);
  return rc;
}

int rcomp_clear_album(void) {
  ENTER(RCOMP_ERR_STATE)
  if (G.alb_set != 2) {
    free(G.alb);
    G.alb = NULL;
    G.alb_set = 2;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

static int blob_name_ok(const char* s) {
  size_t n = s ? strlen(s) : 0;
  if (n < 1 || n > 32) return 0;
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-')) return 0;
  }
  return 1;
}

static uint64_t blob_hash(const uint8_t* p, size_t n) {
  uint64_t h = 1469598103934665603ULL; /* FNV-1a */
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 1099511628211ULL;
  return h ^ (uint64_t)n;
}

static blob_st* blob_find(const char* name) {
  for (int i = 0; i < G.nblobs; i++)
    if (strcmp(G.blobs[i].name, name) == 0) return &G.blobs[i];
  return NULL;
}

static int blob_set(const char* name, const void* data, size_t len, int relay) {
  blob_st* e;
  uint64_t h;
  size_t total = len;
  int rc = RCOMP_OK;
  if (!blob_name_ok(name) || (len && !data)) return RCOMP_ERR_ARG;
  if (len > RC_MAX_BLOB_BYTES) return RCOMP_ERR_LIMIT;
  h = blob_hash((const uint8_t*)data, len);
  ENTER(RCOMP_ERR_STATE)
  e = blob_find(name);
  for (int i = 0; i < G.nblobs; i++)
    if (&G.blobs[i] != e && G.blobs[i].set == 1) total += G.blobs[i].n;
  if (e && e->relay != relay) {
    rc = RCOMP_ERR_ARG;
  } else if (e && e->set == 1 && e->hash == h && e->n == len) {
    /* unchanged */
  } else if (total > RC_MAX_BLOB_BYTES || (!e && G.nblobs >= RC_MAX_BLOBS)) {
    rc = RCOMP_ERR_LIMIT;
  } else {
    uint8_t* copy = (uint8_t*)malloc(len ? len : 1);
    if (!copy) {
      rc = RCOMP_ERR_NOMEM;
    } else {
      if (len) memcpy(copy, data, len);
      if (!e) {
        e = &G.blobs[G.nblobs++];
        memset(e, 0, sizeof(*e));
        cpy(e->name, sizeof(e->name), name);
        e->relay = relay;
      }
      free(e->data);
      e->data = copy;
      e->n = len;
      e->hash = h;
      e->set = 1;
      e->relay_send = e->relay_refused = 0;
      if (relay) rc_sha256_hex(copy, len, e->sha);
      G.dirty = 1;
    }
  }
  rc_unlock(&MU);
  return rc;
}

static int blob_clear(const char* name, int relay) {
  blob_st* e;
  int rc;
  if (!blob_name_ok(name)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  e = blob_find(name);
  if (!e && G.nblobs < RC_MAX_BLOBS) {
    e = &G.blobs[G.nblobs++];
    memset(e, 0, sizeof(*e));
    cpy(e->name, sizeof(e->name), name);
    e->relay = relay;
  }
  rc = !e ? RCOMP_ERR_LIMIT : e->relay != relay ? RCOMP_ERR_ARG : RCOMP_OK;
  if (rc == RCOMP_OK && e->set != 2) {
    free(e->data);
    e->data = NULL;
    e->n = 0;
    e->set = 2;
    e->relay_send = 0;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return rc;
}

int rcomp_set_blob(const char* name, const void* data, size_t len) { return blob_set(name, data, len, 0); }
int rcomp_clear_blob(const char* name) { return blob_clear(name, 0); }
int rcomp_set_relay(const char* name, const void* data, size_t len) { return blob_set(name, data, len, 1); }
int rcomp_clear_relay(const char* name) { return blob_clear(name, 1); }

int rcomp_album_wants_image(const char* key) {
  int r;
  if (!valid_id(key)) return 0;
  ENTER(0)
  r = G.token[0] && akey_find(key) < 0 && aitem_find_key(key) < 0;
  rc_unlock(&MU);
  return r;
}

int rcomp_submit_album_image_rgba(const char* key, const uint8_t* rgba, int w, int h, int stride) {
  int ow, oh, max_dim, rc;
  uint8_t* rgb;
  long long pitch = stride < 0 ? -(long long)stride : stride;
  if (!valid_id(key) || !rgba || w <= 0 || h <= 0 || pitch < (long long)w * 4 || w > 16384 || h > 16384)
    return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  if (!G.token[0]) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  if (G.naq >= RC_MAXA && aitem_find_key(key) < 0) { /* the host retries while it still wants the image */
    rc_unlock(&MU);
    return RCOMP_ERR_LIMIT;
  }
  max_dim = G.max_dim;
  rc_unlock(&MU);

  rc_fit_dims(w, h, max_dim, &ow, &oh);
  rgb = (uint8_t*)malloc((size_t)ow * (size_t)oh * 3);
  if (!rgb) return RCOMP_ERR_NOMEM;
  rc = rc_downscale(rgba, w, h, stride, 4, ow, oh, rgb);
  if (rc != RCOMP_OK) {
    free(rgb);
    return rc;
  }
  rc_lock(&MU);
  if (!G.inited || G.stopping) {
    rc_unlock(&MU);
    free(rgb);
    return RCOMP_ERR_STATE;
  }
  {
    int old = aitem_find_key(key);
    aitem* it;
    if (old >= 0 && G.aq[old].state == ITEM_ENCODING) { /* the newer picture waits its turn */
      rc_unlock(&MU);
      free(rgb);
      return RCOMP_ERR_LIMIT;
    }
    if (old >= 0) aitem_remove(old);
    if (G.naq >= RC_MAXA) {
      rc_unlock(&MU);
      free(rgb);
      return RCOMP_ERR_LIMIT;
    }
    it = &G.aq[G.naq++];
    memset(it, 0, sizeof(*it));
    it->id = G.next_aitem_id++;
    it->state = ITEM_RAW;
    it->rgb = rgb;
    it->w = ow;
    it->h = oh;
    it->taken_at = rc_unix_time();
    cpy(it->key, sizeof(it->key), key);
  }
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_session_label(const char* label) {
  sess_v nv;
  ENTER(RCOMP_ERR_STATE)
  nv = G.sess;
  cpy(nv.label, sizeof(nv.label), label);
  if (!G.sess_set || !sess_eq(&nv, &G.sess)) {
    G.sess = nv;
    G.sess_set = 1;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_variant(const char* variant) {
  sess_v nv;
  if (!valid_variant(variant)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  nv = G.sess;
  cpy(nv.variant, sizeof(nv.variant), variant ? variant : "");
  if (!G.sess_set || !sess_eq(&nv, &G.sess)) {
    G.sess = nv;
    G.sess_set = 1;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

/* screenshots */

int rcomp_request_screenshot(int kind, const char* trigger, const char* caption) {
  return rcomp_request_screenshot_ex(kind, trigger, caption, NULL);
}

int rcomp_request_screenshot_ex(int kind, const char* trigger, const char* caption, const char* variant) {
  if (kind != RCOMP_SHOT_MANUAL && kind != RCOMP_SHOT_AUTO) return RCOMP_ERR_ARG;
  if (!valid_variant(variant)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  int64_t now = rc_mono_ms();
  int rc = RCOMP_OK;
  if (!G.token[0]) rc = RCOMP_ERR_STATE;
  else if (!shot_rate_ok(kind, now)) rc = RCOMP_ERR_RATE;
  else if (G.ncreq >= RC_MAXQ) rc = RCOMP_ERR_LIMIT;
  else {
    creq_t* r = &G.creq[G.ncreq++];
    r->kind = kind;
    cpy(r->trigger, sizeof(r->trigger), trigger);
    cpy(r->caption, sizeof(r->caption), caption);
    cpy(r->variant, sizeof(r->variant), variant);
    r->req_id[0] = 0;
    G.last_shot[kind] = now;
  }
  rc_unlock(&MU);
  return rc;
}

int rcomp_poll_capture_request(int* kind, char* trigger, size_t tlen, char* caption, size_t clen) {
  return rcomp_poll_capture_request_ex(kind, trigger, tlen, caption, clen, NULL, 0);
}

int rcomp_poll_capture_request_ex(int* kind, char* trigger, size_t tlen, char* caption, size_t clen,
                                  char* variant, size_t vlen) {
  ENTER(0)
  if (!G.ncreq) {
    rc_unlock(&MU);
    return 0;
  }
  creq_t r = G.creq[0];
  memmove(&G.creq[0], &G.creq[1], (size_t)(G.ncreq - 1) * sizeof(creq_t));
  G.ncreq--;
  G.grants[r.kind]++;
  for (int i = 0; i < G.nsreq && r.req_id[0]; i++)
    if (strcmp(G.sreq[i].id, r.req_id) == 0 && G.sreq[i].state == SREQ_WAIT) G.sreq[i].state = SREQ_GRANTED;
  rc_unlock(&MU);
  if (kind) *kind = r.kind;
  if (trigger && tlen) cpy(trigger, tlen, r.trigger);
  if (caption && clen) cpy(caption, clen, r.caption);
  if (variant && vlen) cpy(variant, vlen, r.variant);
  return 1;
}

int rcomp_submit_screenshot_rgba(const uint8_t* rgba, int w, int h, int stride, int kind, const char* trigger,
                                 const char* caption) {
  return rcomp_submit_screenshot_rgba_ex(rgba, w, h, stride, kind, trigger, caption, NULL);
}

int rcomp_submit_screenshot_rgba_ex(const uint8_t* rgba, int w, int h, int stride, int kind, const char* trigger,
                                    const char* caption, const char* variant) {
  return rcomp_submit_screenshot_layers(rgba, stride, NULL, 0, w, h, kind, trigger, caption, variant);
}

int rcomp_submit_screenshot_layers(const uint8_t* rgba, int stride, const uint8_t* ui_rgba, int ui_stride, int w,
                                   int h, int kind, const char* trigger, const char* caption, const char* variant) {
  int ow, oh, max_dim, rc;
  uint8_t* rgb;
  uint8_t* ui = NULL;
  long long pitch = stride < 0 ? -(long long)stride : stride;
  long long ui_pitch = ui_stride < 0 ? -(long long)ui_stride : ui_stride;
  if (!rgba || w <= 0 || h <= 0 || pitch < (long long)w * 4 || w > 16384 || h > 16384) return RCOMP_ERR_ARG;
  if (ui_rgba && ui_pitch < (long long)w * 4) return RCOMP_ERR_ARG;
  if (kind != RCOMP_SHOT_MANUAL && kind != RCOMP_SHOT_AUTO) return RCOMP_ERR_ARG;
  if (!valid_variant(variant)) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  if (!G.token[0]) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  if (G.grants[kind] > 0) {
    G.grants[kind]--;
  } else {
    int64_t now = rc_mono_ms();
    if (!shot_rate_ok(kind, now)) {
      rc_unlock(&MU);
      return RCOMP_ERR_RATE;
    }
    G.last_shot[kind] = now;
  }
  max_dim = G.max_dim;
  rc_unlock(&MU);

  rc_fit_dims(w, h, max_dim, &ow, &oh);
  rgb = (uint8_t*)malloc((size_t)ow * (size_t)oh * 3);
  if (!rgb) return RCOMP_ERR_NOMEM;
  rc = rc_downscale(rgba, w, h, stride, 4, ow, oh, rgb);
  if (rc != RCOMP_OK) {
    free(rgb);
    return rc;
  }
  if (ui_rgba) {
    ui = (uint8_t*)malloc((size_t)ow * (size_t)oh * 4);
    rc = ui ? rc_downscale_rgba(ui_rgba, w, h, ui_stride, ow, oh, ui) : RCOMP_ERR_NOMEM;
    if (rc != RCOMP_OK) {
      free(rgb);
      free(ui);
      return rc;
    }
  }

  rc_lock(&MU);
  if (!G.inited || G.stopping) {
    rc_unlock(&MU);
    free(rgb);
    free(ui);
    return RCOMP_ERR_STATE;
  }
  if (G.nq >= RC_MAXQ) { /* oldest auto first, then oldest overall */
    int victim = 0;
    for (int i = 0; i < G.nq; i++)
      if (G.q[i].s.kind == RCOMP_SHOT_AUTO && G.q[i].state != ITEM_ENCODING) {
        victim = i;
        break;
      }
    item_remove(victim);
  }
  {
    qitem* it = &G.q[G.nq++];
    memset(it, 0, sizeof(*it));
    it->id = G.next_item_id++;
    it->state = ITEM_RAW;
    it->rgb = rgb;
    it->ui_rgba = ui;
    it->rw = ow;
    it->rh = oh;
    it->s.kind = kind;
    cpy(it->s.trigger, sizeof(it->s.trigger), trigger);
    cpy(it->s.caption, sizeof(it->s.caption), caption);
    cpy(it->s.variant, sizeof(it->s.variant), variant);
    it->s.taken_at = rc_unix_time();
    /* A capture the library asked for on behalf of a request: answer when uploaded. */
    if (kind == RCOMP_SHOT_MANUAL && trigger && strcmp(trigger, "remote") == 0)
      for (int i = 0; i < G.nsreq; i++)
        if (G.sreq[i].state == SREQ_GRANTED && strcmp(G.sreq[i].variant, it->s.variant) == 0) {
          G.sreq[i].state = SREQ_SUBMITTED;
          G.sreq[i].item_id = it->id;
          break;
        }
  }
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_qr_encode(const char* text, uint8_t* modules, int max_size, int* out_size) {
  uint8_t qr[qrcodegen_BUFFER_LEN_MAX], tmp[qrcodegen_BUFFER_LEN_MAX];
  if (!text || !modules || max_size <= 0) return RCOMP_ERR_ARG;
  if (!qrcodegen_encodeText(text, tmp, qr, qrcodegen_Ecc_MEDIUM, qrcodegen_VERSION_MIN, qrcodegen_VERSION_MAX,
                            qrcodegen_Mask_AUTO, true))
    return RCOMP_ERR_LIMIT;
  int size = qrcodegen_getSize(qr);
  if (out_size) *out_size = size;
  if (size > max_size) return RCOMP_ERR_LIMIT;
  for (int y = 0; y < size; y++)
    for (int x = 0; x < size; x++) modules[y * size + x] = qrcodegen_getModule(qr, x, y) ? 1 : 0;
  return RCOMP_OK;
}

int rcomp_get_status(rcomp_status* out) {
  if (!out) return RCOMP_ERR_ARG;
  memset(out, 0, sizeof(*out));
  ENTER(RCOMP_ERR_STATE)
  out->paired = G.token[0] != 0;
  out->online = G.online;
  out->last_sync = G.last_sync;
  out->pending_shots = G.nq;
  out->auto_left = G.auto_left;
  out->manual_left = G.manual_left;
  snprintf(out->last_error, sizeof(out->last_error), "%s", G.last_error);
  rc_unlock(&MU);
  return RCOMP_OK;
}

/* ---- presence and requests ---- */

int rcomp_set_playing(int playing) {
  ENTER(RCOMP_ERR_STATE)
  playing = playing != 0;
  if (G.playing != playing) {
    G.playing = playing;
    G.ping_now = 1;
    rc_cond_broadcast(&CV);
  }
  if (G.sess.playing != playing) { /* keep sync's session in step */
    G.sess.playing = playing;
    G.sess_set = 1;
    G.dirty = 1;
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_get_live(int* live, int* playing) {
  ENTER(RCOMP_ERR_STATE)
  if (live) *live = G.live;
  if (playing) *playing = G.playing;
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_set_request_handler(const char* type, rcomp_request_fn fn, void* user) {
  int rc = RCOMP_OK, i;
  if (!valid_id(type) || strlen(type) > 32) return RCOMP_ERR_ARG;
  rc_lock(&MU);
  for (i = 0; i < NHND; i++)
    if (strcmp(HND[i].type, type) == 0) break;
  if (!fn) {
    if (i < NHND) {
      memmove(&HND[i], &HND[i + 1], (size_t)(NHND - i - 1) * sizeof(handler_t));
      NHND--;
    }
  } else if (i < NHND || NHND < RC_MAX_HANDLERS) {
    if (i == NHND) NHND++;
    snprintf(HND[i].type, sizeof(HND[i].type), "%s", type);
    HND[i].fn = fn;
    HND[i].user = user;
  } else {
    rc = RCOMP_ERR_LIMIT;
  }
  rc_unlock(&MU);
  return rc;
}

int rcomp_respond(const char* request_id, int ok, const char* data_json) {
  size_t n;
  int rc;
  if (!request_id || !*request_id || strlen(request_id) >= sizeof(((resp_t*)0)->id)) return RCOMP_ERR_ARG;
  if (!data_json) data_json = "null";
  n = strlen(data_json);
  if (n <= RC_RESP_MAX_DATA) {
    rj* v = rj_parse(data_json, n);
    if (!v) return RCOMP_ERR_ARG;
    rj_free(v);
  }
  ENTER(RCOMP_ERR_STATE)
  rc = respond_locked(request_id, ok, data_json, n);
  rc_unlock(&MU);
  return rc;
}

/* ---- catalogue and server state ---- */

static int fetch_req(int bit) {
  ENTER(RCOMP_ERR_STATE)
  if (!G.token[0]) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  G.fetch_req |= bit;
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_fetch_catalogue(void) { return fetch_req(RC_FETCH_CAT); }
int rcomp_fetch_server_state(void) { return fetch_req(RC_FETCH_STATE); }

/* Lock held; releases it. */
static int copy_out_unlock(const char* src, size_t n, char* buf, size_t len, size_t* needed) {
  int rc = RCOMP_OK;
  if (needed) *needed = n + 1;
  if (!buf || len < n + 1) rc = RCOMP_ERR_LIMIT;
  else {
    memcpy(buf, src, n);
    buf[n] = 0;
  }
  rc_unlock(&MU);
  return rc;
}

int rcomp_get_catalogue_json(char* buf, size_t len, size_t* needed) {
  ENTER(RCOMP_ERR_STATE)
  if (!G.cat_json) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  return copy_out_unlock(G.cat_json, G.cat_len, buf, len, needed);
}

int rcomp_get_server_state_json(char* buf, size_t len, size_t* needed) {
  ENTER(RCOMP_ERR_STATE)
  if (!G.st_json) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  return copy_out_unlock(G.st_json, G.st_len, buf, len, needed);
}

int rcomp_get_catalogue_version(char* buf, size_t len) {
  ENTER(RCOMP_ERR_STATE)
  if (!G.cat_json) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  return copy_out_unlock(G.cat_ver, strlen(G.cat_ver), buf, len, NULL);
}

int rcomp_set_fetch_callback(rcomp_fetch_fn fn, void* user) {
  rc_lock(&MU);
  FETCH_FN = fn;
  FETCH_USER = user;
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_get_ignored(int* milestones, int* stats, int* achievements) {
  ENTER(RCOMP_ERR_STATE)
  if (milestones) *milestones = G.ign_ms;
  if (stats) *stats = G.ign_st;
  if (achievements) *achievements = G.ign_ach;
  rc_unlock(&MU);
  return RCOMP_OK;
}

/* ---- cloud save API ---- */

int rcomp_save_set_slots(int n) {
  int rc = RCOMP_OK;
  if (n < 1 || n > RCOMP_SAVE_SLOTS_MAX) return RCOMP_ERR_ARG;
  ENTER(RCOMP_ERR_STATE)
  if (CS.on && n != CS.nslots) rc = RCOMP_ERR_STATE;
  else CS.nslots = n;
  rc_unlock(&MU);
  return rc;
}

int rcomp_save_set_local(const void* data, size_t len, int64_t saved_at) { return rcomp_save_slot_set_local(0, data, len, saved_at); }
int rcomp_save_take(void* buf, size_t cap, size_t* len) { return rcomp_save_slot_take(0, buf, cap, len); }
int rcomp_save_get_status(rcomp_save_status* out) { return rcomp_save_slot_get_status(0, out); }

#define SLOT_OR(slot, ret)              \
  cs_slot* s;                           \
  if ((slot) < 0 || (slot) >= CS.nslots) { \
    rc_unlock(&MU);                     \
    return (ret);                       \
  }                                     \
  s = &CS.s[slot];

int rcomp_save_slot_set_local(int slot, const void* data, size_t len, int64_t saved_at) {
  uint8_t* copy = NULL;
  if ((len && !data) || len > RC_SAVE_MAX) return len > RC_SAVE_MAX ? RCOMP_ERR_LIMIT : RCOMP_ERR_ARG;
  if (len && !(copy = (uint8_t*)malloc(len))) return RCOMP_ERR_NOMEM;
  if (len) memcpy(copy, data, len);
  ENTER((free(copy), RCOMP_ERR_STATE))
  SLOT_OR(slot, (free(copy), RCOMP_ERR_ARG))
  if (!CS.on && G.persist) {
    char lock[420];
    CS.on = 1;
    snprintf(CS.path, sizeof(CS.path), "%s/cloud_save.json", G.data_dir);
    snprintf(lock, sizeof(lock), "%s/cloud_save.lock", G.data_dir);
    CS.lock = rc_file_lock(lock);
    CS.locked = CS.lock == -1;
    if (CS.locked) logmsg(RCOMP_LOG_WARN, "cloud save: off, another process uses %s", G.data_dir);
    else cs_load();
  }
  free(s->local);
  s->local = copy;
  s->local_n = len;
  s->local_h = len ? blob_hash(copy, len) : 0;
  s->local_at = saved_at > 0 ? saved_at : rc_unix_time();
  s->local_known = 1;
  s->hold_until = 0;
  /* What the device writes while it plays the save is its own. */
  if (len && s->intent && !s->elsewhere && s->owned_h != s->local_h) {
    s->owned_h = s->local_h;
    CS.persist_req = 1;
  }
  if (len && !s->head_none && s->resolved && s->local_h == s->head_h && s->base_rev != s->head_rev) {
    s->base_rev = s->head_rev;
    s->base_h = s->head_h;
    CS.persist_req = 1;
  }
  CS.next_at = 0;
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_save_keep(void) {
  ENTER(RCOMP_ERR_STATE)
  cs_slot* s = &CS.s[0];
  if (!CS.on || CS.nslots > 1 || !s->take || s->take_rev != s->head_rev) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  s->keep_rev = s->head_rev;
  s->elsewhere = 0;
  if (cs_local_newer(s) && s->owned_h != s->local_h) {
    s->owned_h = s->local_h;
    CS.persist_req = 1;
  }
  CS.next_at = 0;
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_save_claim(void) {
  ENTER(RCOMP_ERR_STATE)
  cs_slot* s = &CS.s[0];
  if (!CS.on || CS.nslots > 1) {
    rc_unlock(&MU);
    return RCOMP_ERR_STATE;
  }
  s->intent = 1;
  s->claim_req = 1;
  s->elsewhere = 0;
  CS.next_at = 0;
  rc_cond_broadcast(&CV);
  rc_unlock(&MU);
  return RCOMP_OK;
}

int rcomp_save_slot_take(int slot, void* buf, size_t cap, size_t* len) {
  int rc = 0;
  ENTER(RCOMP_ERR_STATE)
  SLOT_OR(slot, RCOMP_ERR_ARG)
  if (s->take && s->take_rev == s->head_rev && s->take_h != s->local_h) {
    if (len) *len = s->take_n;
    if (!buf || cap < s->take_n) {
      rc = RCOMP_ERR_LIMIT;
    } else {
      memcpy(buf, s->take, s->take_n);
      s->taken_rev = s->take_rev;
      free(s->take);
      s->take = NULL;
      s->take_n = 0;
      s->elsewhere = 0;
      rc = 1;
    }
  }
  rc_unlock(&MU);
  return rc;
}

int rcomp_save_slot_get_status(int slot, rcomp_save_status* out) {
  if (!out) return RCOMP_ERR_ARG;
  memset(out, 0, sizeof(*out));
  ENTER(RCOMP_ERR_STATE)
  SLOT_OR(slot, RCOMP_ERR_ARG)
  out->rev = s->base_rev;
  out->local_at = s->local_n ? s->local_at : 0;
  if (!CS.on || !G.token[0]) out->state = RCOMP_SAVE_OFF;
  else if (CS.locked) out->state = RCOMP_SAVE_LOCKED;
  else if (CS.unavailable) out->state = RCOMP_SAVE_UNAVAILABLE;
  else if (!s->resolved || !s->local_known) out->state = RCOMP_SAVE_CHECKING;
  else if (s->take && s->take_rev == s->head_rev && s->take_h != s->local_h) {
    out->state = RCOMP_SAVE_NEWER;
    out->local_newer = cs_local_newer(s);
    out->rev = s->head_rev;
    out->saved_at = s->head_at;
    cpy(out->device_name, sizeof(out->device_name), s->head_name);
  } else if (s->elsewhere) {
    out->state = RCOMP_SAVE_ELSEWHERE;
    cpy(out->device_name, sizeof(out->device_name), s->other);
  } else if (s->local_n && (s->head_none || s->local_h != s->head_h)) {
    out->state = RCOMP_SAVE_UPLOADING;
  } else {
    out->state = RCOMP_SAVE_SYNCED;
    out->saved_at = s->head_at;
    cpy(out->device_name, sizeof(out->device_name), s->head_name);
  }
  rc_unlock(&MU);
  return RCOMP_OK;
}
