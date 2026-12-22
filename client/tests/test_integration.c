/* Drives the whole client against a scripted fake transport; no network. */
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "check.h"
#include "internal.h"

#define MAXREC 256
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static struct {
  char path[96];
  char* body;
  int64_t ts;
} recs[MAXREC];
static int nrecs;
static int polls;
static int sync_status = 200;
/* Scripted live data for ping and sync replies; requests are delivered once. */
static int fake_live = 0, fake_ping_in = 30, fake_sync_in = 1;
static char fake_reqs[1024];
static char fake_missing[160];           /* album keys the sync reply reports missing, as JSON strings */
static char fake_cat_ver[20];            /* empty: replies carry no catalogue_version */
static char fake_relay[80];              /* what a sync reply says of the relayed documents */
static int fake_ign[3] = {-1, 0, 0};     /* first < 0: no "ignored" object */

static int fake_post(void* user, const char* url, const char* body, size_t len, char** out, size_t* outlen) {
  (void)user;
  const char* p = strstr(url, "/api/v1/");
  const char* resp = "{\"ok\":true}";
  int status = 200;
  char live_resp[1800];
  char extra[200] = "";
  char big[2048];
  pthread_mutex_lock(&mu);
  if (nrecs < MAXREC) {
    snprintf(recs[nrecs].path, sizeof(recs[0].path), "%s", p ? p : "?");
    recs[nrecs].body = (char*)malloc(len + 1);
    memcpy(recs[nrecs].body, body, len);
    recs[nrecs].body[len] = 0;
    recs[nrecs].ts = rc_mono_ms();
    nrecs++;
  }
  if (p && strcmp(p, "/api/v1/device/pair/start") == 0) {
    resp = "{\"ok\":true,\"pair_code\":\"ABCD2345\",\"pair_secret\":\"s3cr3t\","
           "\"pair_url\":\"http://localhost/pair?code=ABCD2345\",\"expires_in\":600,\"poll_interval\":1}";
  } else if (p && strcmp(p, "/api/v1/device/pair/poll") == 0) {
    resp = ++polls < 2 ? "{\"ok\":true,\"status\":\"pending\"}"
                       : "{\"ok\":true,\"status\":\"claimed\",\"device_token\":\"TOKEN123\","
                         "\"user\":{\"id\":\"1\",\"name\":\"Marco\",\"avatar_url\":\"\"}}";
  } else if (p && strcmp(p, "/api/v1/device/catalogue") == 0) {
    snprintf(big, sizeof(big),
             "{\"ok\":true,\"version\":\"%s\",\"categories\":[],\"milestones\":[],\"stats\":["
             "{\"id\":\"area_time\",\"title\":\"Time in each area\",\"unit\":\"seconds\"}],"
             "\"achievements\":[]}",
             fake_cat_ver);
    resp = big;
  } else if (p && strcmp(p, "/api/v1/device/state") == 0) {
    resp = "{\"ok\":true,\"state\":{\"stats\":{\"kills\":5,\"area_time\":{\"a\":1}}}}";
  } else if (p && strcmp(p, "/api/v1/device/sync") == 0) {
    if (sync_status == 401) {
      status = 401;
      resp = "{\"ok\":false,\"error\":\"unpaired\"}";
    } else {
      if (fake_cat_ver[0]) snprintf(extra, sizeof(extra), ",\"catalogue_version\":\"%s\"", fake_cat_ver);
      if (fake_ign[0] >= 0) {
        size_t n = strlen(extra);
        snprintf(extra + n, sizeof(extra) - n, ",\"ignored\":{\"milestones\":%d,\"stats\":%d,\"achievements\":%d}",
                 fake_ign[0], fake_ign[1], fake_ign[2]);
      }
      if (fake_relay[0]) {
        size_t n = strlen(extra);
        snprintf(extra + n, sizeof(extra) - n, ",\"relay\":{%s}", fake_relay);
      }
      if (fake_missing[0]) {
        size_t n = strlen(extra);
        snprintf(extra + n, sizeof(extra) - n, ",\"album\":{\"missing\":[%s]}", fake_missing);
      }
      snprintf(live_resp, sizeof(live_resp),
               "{\"ok\":true,\"next_sync_in\":%d,\"screenshots\":{\"auto_left\":5,\"manual_left\":6,"
               "\"max_bytes\":100000,\"max_dim\":800},\"requests\":[%s],\"live\":%s,\"next_ping_in\":%d%s}",
               fake_sync_in, fake_reqs, fake_live ? "true" : "false", fake_ping_in, extra);
      fake_reqs[0] = 0;
      resp = live_resp;
    }
  } else if (p && strcmp(p, "/api/v1/device/ping") == 0) {
    if (fake_cat_ver[0]) snprintf(extra, sizeof(extra), ",\"catalogue_version\":\"%s\"", fake_cat_ver);
    snprintf(live_resp, sizeof(live_resp), "{\"ok\":true,\"requests\":[%s],\"live\":%s,\"next_ping_in\":%d%s}",
             fake_reqs, fake_live ? "true" : "false", fake_ping_in, extra);
    fake_reqs[0] = 0;
    resp = live_resp;
  } else if (p && strcmp(p, "/api/v1/device/screenshot") == 0) {
    resp = "{\"ok\":true,\"id\":\"s1\",\"evicted\":[]}";
  } else if (p && strcmp(p, "/api/v1/device/album_image") == 0) {
    resp = "{\"ok\":true,\"id\":\"a1\"}";
  }
  pthread_mutex_unlock(&mu);
  *outlen = strlen(resp);
  *out = (char*)malloc(*outlen + 1);
  memcpy(*out, resp, *outlen + 1);
  return status;
}

static void fake_free(void* user, char* b) {
  (void)user;
  free(b);
}

static int count_path(const char* path) {
  int n = 0;
  pthread_mutex_lock(&mu);
  for (int i = 0; i < nrecs; i++)
    if (strcmp(recs[i].path, path) == 0) n++;
  pthread_mutex_unlock(&mu);
  return n;
}

/* Waits for the nth (1-based) request to path; returns a copy of its body. */
static char* wait_req(const char* path, int nth, int timeout_ms) {
  for (int waited = 0; waited <= timeout_ms; waited += 50) {
    pthread_mutex_lock(&mu);
    int seen = 0;
    for (int i = 0; i < nrecs; i++) {
      if (strcmp(recs[i].path, path) == 0 && ++seen == nth) {
        char* c = strdup(recs[i].body);
        pthread_mutex_unlock(&mu);
        return c;
      }
    }
    pthread_mutex_unlock(&mu);
    rc_sleep_ms(50);
  }
  return NULL;
}

static int wait_cond(int (*fn)(void), int timeout_ms) {
  for (int w = 0; w <= timeout_ms; w += 50) {
    if (fn()) return 1;
    rc_sleep_ms(50);
  }
  return 0;
}

static void fake_set(int live, int ping_in, int sync_in, const char* reqs) {
  pthread_mutex_lock(&mu);
  fake_live = live;
  fake_ping_in = ping_in;
  fake_sync_in = sync_in;
  snprintf(fake_reqs, sizeof(fake_reqs), "%s", reqs);
  pthread_mutex_unlock(&mu);
}

/* Index of the first record at or after `from` for path whose body contains substr; -1 if none. */
static int find_rec(const char* path, const char* substr, int from) {
  int r = -1;
  pthread_mutex_lock(&mu);
  for (int i = from; i < nrecs && r < 0; i++)
    if (strcmp(recs[i].path, path) == 0 && (!substr || strstr(recs[i].body, substr))) r = i;
  pthread_mutex_unlock(&mu);
  return r;
}

static int rec_now(void) {
  pthread_mutex_lock(&mu);
  int n = nrecs;
  pthread_mutex_unlock(&mu);
  return n;
}

static int wait_rec(const char* path, const char* substr, int from, int timeout_ms) {
  for (int w = 0; w <= timeout_ms; w += 25) {
    int i = find_rec(path, substr, from);
    if (i >= 0) return i;
    rc_sleep_ms(25);
  }
  return -1;
}

static int rec_count(void) {
  pthread_mutex_lock(&mu);
  int n = nrecs;
  pthread_mutex_unlock(&mu);
  return n;
}

static int64_t rec_ts(int i) {
  pthread_mutex_lock(&mu);
  int64_t t = recs[i].ts;
  pthread_mutex_unlock(&mu);
  return t;
}

/* Parses the response with the given request id out of a ping or sync body. */
static rj* parse_rec(int i) {
  pthread_mutex_lock(&mu);
  rj* j = rj_parse(recs[i].body, strlen(recs[i].body));
  pthread_mutex_unlock(&mu);
  return j;
}

static const rj* resp_for(const rj* body, const char* id) {
  const rj* arr = rj_get(body, "responses");
  for (size_t k = 0; arr && k < arr->n; k++)
    if (strcmp(rj_str(&arr->kids[k], "id", ""), id) == 0) return &arr->kids[k];
  return NULL;
}

/* Host handler that answers later from another thread. */
static pthread_mutex_t hmu = PTHREAD_MUTEX_INITIALIZER;
static char h_id[64], h_params[256];
static int h_called, h_on_worker_thread;
static pthread_t main_tid;

static void echo_handler(void* user, const char* id, const char* type, const char* params) {
  (void)user;
  pthread_mutex_lock(&hmu);
  snprintf(h_id, sizeof(h_id), "%s", id);
  snprintf(h_params, sizeof(h_params), "%s", params);
  h_on_worker_thread = !pthread_equal(pthread_self(), main_tid) && strcmp(type, "echo") == 0;
  h_called = 1;
  pthread_mutex_unlock(&hmu);
}

static void* responder(void* arg) {
  (void)arg;
  for (int i = 0; i < 400; i++) {
    char id[64];
    int called;
    pthread_mutex_lock(&hmu);
    called = h_called;
    snprintf(id, sizeof(id), "%s", h_id);
    pthread_mutex_unlock(&hmu);
    if (called) {
      rc_sleep_ms(100); /* answer after the handler returned */
      rcomp_respond(id, 1, "{\"n\":7}");
      return NULL;
    }
    rc_sleep_ms(25);
  }
  return NULL;
}

static int paired(void) { return rcomp_is_paired(); }
static int unpaired(void) { return !rcomp_is_paired(); }

static struct {
  int n, what[16], ok[16], off_thread;
} cb;
static pthread_t main_thread;
static int ignored_logged;

static void fetch_cb(void* user, int what, int ok) {
  (void)user;
  char probe[8];
  size_t need = 0;
  /* the library lock must be free here, so a getter cannot deadlock */
  (void)rcomp_get_catalogue_json(probe, sizeof(probe), &need);
  pthread_mutex_lock(&mu);
  if (cb.n < 16) {
    cb.what[cb.n] = what;
    cb.ok[cb.n] = ok;
    cb.n++;
  }
  if (!pthread_equal(pthread_self(), main_thread)) cb.off_thread++;
  pthread_mutex_unlock(&mu);
}

static int cb_count(void) {
  pthread_mutex_lock(&mu);
  int n = cb.n;
  pthread_mutex_unlock(&mu);
  return n;
}
static int cb_count_ge1(void) { return cb_count() >= 1; }
static int cb_count_ge2(void) { return cb_count() >= 2; }
static int cb_count_ge3(void) { return cb_count() >= 3; }
static int cb_count_ge4(void) { return cb_count() >= 4; }

static void log_cb(void* user, int level, const char* msg) {
  (void)user;
  if (level == RCOMP_LOG_INFO && strstr(msg, "ignored")) ignored_logged = 1;
}

static void set_fake_cat(const char* ver) {
  pthread_mutex_lock(&mu);
  snprintf(fake_cat_ver, sizeof(fake_cat_ver), "%s", ver);
  pthread_mutex_unlock(&mu);
}

static void set_fake_ign(int a, int b, int c) {
  pthread_mutex_lock(&mu);
  fake_ign[0] = a;
  fake_ign[1] = b;
  fake_ign[2] = c;
  pthread_mutex_unlock(&mu);
}

static int ign_is(int a, int b, int c) {
  int x = -1, y = -1, z = -1;
  return rcomp_get_ignored(&x, &y, &z) == RCOMP_OK && x == a && y == b && z == c;
}
static int ign_2_3_4(void) { return ign_is(2, 3, 4); }
static int ign_zero(void) { return ign_is(0, 0, 0); }

/* Copies a getter result using the needed-length retry; caller frees. */
static char* get_json(int (*fn)(char*, size_t, size_t*)) {
  size_t need = 0;
  char small[4];
  if (fn(small, sizeof(small), &need) != RCOMP_ERR_LIMIT || need <= sizeof(small)) return NULL;
  char* buf = (char*)malloc(need);
  if (!buf || fn(buf, need, &need) != RCOMP_OK || strlen(buf) + 1 != need) {
    free(buf);
    return NULL;
  }
  return buf;
}

static int album_p1_wanted(void) { return rcomp_album_wants_image("p1") == 1; }

static rcomp_transport tp = {fake_post, fake_free, NULL};
static char dir[] = "/tmp/rcomp_int_XXXXXX";

static void start(void) {
  rcomp_config c;
  memset(&c, 0, sizeof(c));
  c.struct_size = sizeof(c);
  c.server_url = "https://companion.test/";
  c.game_id = "testgame";
  c.game_version = "1.0";
  c.platform = "linux-test";
  c.device_name = "testbox";
  c.data_dir = dir;
  c.transport = &tp;
  c.log = log_cb;
  CHECK(rcomp_init(&c) == RCOMP_OK);
}

static char* read_file(const char* name) {
  char path[512];
  uint8_t* d = NULL;
  size_t n = 0;
  snprintf(path, sizeof(path), "%s/%s", dir, name);
  if (rc_file_read(path, &d, &n) != 0) return NULL;
  return (char*)d;
}

int main(void) {
  main_thread = pthread_self();
  CHECK(mkdtemp(dir) != NULL);
  start();
  rcomp_define_stat("kills", "Kills", "count", NULL, 0);
  rcomp_define_stat("steps", "Steps", "count", NULL, 1);
  rcomp_define_milestone("ch1", "Chapter 1", "", "story", 0, 0, 0);
  rcomp_set_stat_i64("kills", 1);
  rcomp_set_stat_i64("steps", 100);
  rcomp_set_milestone("ch1", 1, 0);

  /* shots need a pairing first */
  CHECK(rcomp_request_screenshot(RCOMP_SHOT_MANUAL, "t", "c") == RCOMP_ERR_STATE);

  /* pair start, poll pending, poll claimed, token saved */
  CHECK(rcomp_pair_begin() == RCOMP_OK);
  rcomp_pair_info pi;
  for (int i = 0; i < 100; i++) {
    rcomp_pair_get(&pi);
    if (pi.code[0]) break;
    rc_sleep_ms(50);
  }
  CHECK(pi.state == RCOMP_PAIR_PENDING);
  CHECK(strcmp(pi.code, "ABCD-2345") == 0);
  CHECK(strcmp(pi.url, "http://localhost/pair?code=ABCD2345") == 0);
  CHECK(pi.expires_in > 500);
  char* b = wait_req("/api/v1/device/pair/start", 1, 100);
  CHECK(b && strstr(b, "\"game_id\":\"testgame\"") && strstr(b, "\"device_name\":\"testbox\""));
  free(b);
  CHECK(wait_cond(paired, 6000));
  CHECK(count_path("/api/v1/device/pair/poll") == 2);
  rcomp_pair_get(&pi);
  CHECK(pi.state == RCOMP_PAIR_PAIRED && strcmp(pi.user_name, "Marco") == 0);
  rc_sleep_ms(300); /* let the worker persist */
  char* cf = read_file("companion.json");
  CHECK(cf && strstr(cf, "\"device_token\":\"TOKEN123\""));
  free(cf);

  /* full sync first, with definitions */
  b = wait_req("/api/v1/device/sync", 1, 5000);
  CHECK(b != NULL);
  rj* j = b ? rj_parse(b, strlen(b)) : NULL;
  CHECK(j && rj_bool(j, "full", 0) == 1 && strcmp(rj_str(j, "device_token", ""), "TOKEN123") == 0);
  CHECK(rj_get(j, "definitions") != NULL);
  CHECK(rj_get(rj_get(rj_get(j, "state"), "stats"), "steps") != NULL);
  rj_free(j);
  free(b);

  /* then a delta with only the changed stat */
  rc_sleep_ms(300);
  rcomp_set_stat_i64("kills", 2);
  b = wait_req("/api/v1/device/sync", 2, 5000);
  CHECK(b != NULL);
  j = b ? rj_parse(b, strlen(b)) : NULL;
  CHECK(j && rj_bool(j, "full", 1) == 0 && rj_get(j, "definitions") == NULL);
  const rj* st = rj_get(j, "state");
  CHECK(st && st->n == 1 && rj_get(st, "stats") && rj_get(st, "stats")->n == 1);
  CHECK(rj_int(rj_get(st, "stats"), "kills", 0) == 2);
  rj_free(j);
  free(b);
  rcomp_status ss;
  rcomp_get_status(&ss);
  CHECK(ss.paired && ss.online && ss.last_sync > 0 && ss.auto_left == 5 && ss.manual_left == 6);

  /* screenshot: request, host polls, submits, worker uploads */
  CHECK(rcomp_request_screenshot(RCOMP_SHOT_AUTO, "achievement:12", "Unlocked: Prelude") == RCOMP_OK);
  /* Auto shots have no gap, so a second one queues behind the first. */
  CHECK(rcomp_request_screenshot(RCOMP_SHOT_AUTO, "x", "y") == RCOMP_OK);
  int kind = -1, kind2 = -1;
  char trig[64], cap[64], trig2[64], cap2[64];
  CHECK(rcomp_poll_capture_request(&kind, trig, sizeof(trig), cap, sizeof(cap)) == 1);
  CHECK(kind == RCOMP_SHOT_AUTO && strcmp(trig, "achievement:12") == 0 && strcmp(cap, "Unlocked: Prelude") == 0);
  CHECK(rcomp_poll_capture_request(&kind2, trig2, sizeof(trig2), cap2, sizeof(cap2)) == 1);
  CHECK(kind2 == RCOMP_SHOT_AUTO && strcmp(trig2, "x") == 0);
  CHECK(rcomp_poll_capture_request(&kind2, trig2, sizeof(trig2), cap2, sizeof(cap2)) == 0);
  /* Manual shots keep their gap. */
  CHECK(rcomp_request_screenshot(RCOMP_SHOT_MANUAL, "", "m") == RCOMP_OK);
  CHECK(rcomp_request_screenshot(RCOMP_SHOT_MANUAL, "", "m") == RCOMP_ERR_RATE);
  CHECK(rcomp_poll_capture_request(&kind2, trig2, sizeof(trig2), cap2, sizeof(cap2)) == 1 && kind2 == RCOMP_SHOT_MANUAL);
  const int W = 1280, H = 720;
  uint8_t* img = (uint8_t*)malloc((size_t)W * H * 4);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      uint8_t* p = img + ((size_t)y * W + x) * 4;
      p[0] = (uint8_t)(x / 6 + (x * y) % 17);
      p[1] = (uint8_t)(y / 3);
      p[2] = (uint8_t)((x ^ y) & 0xff);
      p[3] = 255;
    }
  CHECK(rcomp_submit_screenshot_rgba(img, W, H, W * 4, kind, trig, cap) == RCOMP_OK);
  free(img);
  b = wait_req("/api/v1/device/screenshot", 1, 8000);
  CHECK(b != NULL);
  j = b ? rj_parse(b, strlen(b)) : NULL;
  CHECK(j && strcmp(rj_str(j, "kind", ""), "auto") == 0 && strcmp(rj_str(j, "trigger", ""), "achievement:12") == 0);
  CHECK(strcmp(rj_str(j, "mime", ""), "image/jpeg") == 0 && rj_int(j, "width", 0) <= 800 && rj_int(j, "width", 0) > 0);
  CHECK(strcmp(rj_str(j, "caption", ""), "Unlocked: Prelude") == 0 && rj_int(j, "taken_at", 0) > 1700000000);
  const char* data = rj_str(j, "data", "");
  size_t dl = strlen(data);
  uint8_t* raw = (uint8_t*)malloc(dl);
  size_t rl = rc_b64_decode(data, dl, raw);
  CHECK(rl != (size_t)-1 && rl > 4 && rl <= 100000 && raw[0] == 0xFF && raw[1] == 0xD8);
  free(raw);
  rj_free(j);
  free(b);

  /* ---- album: wanted once, uploaded, remembered, wanted again when the server lost it ---- */
  {
    uint8_t px[64 * 48 * 4];
    for (int i = 0; i < 64 * 48; i++) {
      px[i * 4] = (uint8_t)(i % 64 * 4);
      px[i * 4 + 1] = (uint8_t)(i / 64 * 5);
      px[i * 4 + 2] = 90;
      px[i * 4 + 3] = 255;
    }
    CHECK(rcomp_album_wants_image("p1") == 1);
    CHECK(rcomp_album_wants_image("Bad Key") == 0);
    CHECK(rcomp_submit_album_image_rgba("Bad Key", px, 64, 48, 256) == RCOMP_ERR_ARG);
    CHECK(rcomp_submit_album_image_rgba("p1", px, 64, 48, 256) == RCOMP_OK);
    CHECK(rcomp_album_wants_image("p1") == 0); /* queued */
    b = wait_req("/api/v1/device/album_image", 1, 8000);
    CHECK(b != NULL);
    j = b ? rj_parse(b, strlen(b)) : NULL;
    CHECK(j && strcmp(rj_str(j, "key", ""), "p1") == 0 && strcmp(rj_str(j, "mime", ""), "image/jpeg") == 0);
    CHECK(rj_int(j, "width", 0) == 64 && rj_int(j, "height", 0) == 48 && strcmp(rj_str(j, "device_token", ""), "TOKEN123") == 0);
    data = rj_str(j, "data", "");
    dl = strlen(data);
    raw = (uint8_t*)malloc(dl);
    rl = rc_b64_decode(data, dl, raw);
    CHECK(rl != (size_t)-1 && rl > 4 && raw[0] == 0xFF && raw[1] == 0xD8);
    free(raw);
    rj_free(j);
    free(b);
    rc_sleep_ms(400);
    CHECK(rcomp_album_wants_image("p1") == 0); /* uploaded */
    cf = read_file("companion.json");
    CHECK(cf && strstr(cf, "\"album_images\":[\"p1\"]"));
    free(cf);

    pthread_mutex_lock(&mu);
    snprintf(fake_missing, sizeof(fake_missing), "\"p1\",\"zz\"");
    pthread_mutex_unlock(&mu);
    rcomp_set_stat_i64("kills", 7); /* any change makes the next delta sync */
    CHECK(wait_cond(album_p1_wanted, 6000));
    pthread_mutex_lock(&mu);
    fake_missing[0] = 0;
    pthread_mutex_unlock(&mu);
  }

  /* ---- presence and requests ---- */
  main_tid = pthread_self();
  fake_set(0, 30, 1, "");
  rcomp_set_playing(0);
  int pi0 = wait_rec("/api/v1/device/ping", "\"playing\":false", 0, 3000);
  CHECK(pi0 >= 0);
  {
    int live = -1, playing = -1;
    CHECK(rcomp_get_live(&live, &playing) == RCOMP_OK && live == 0 && playing == 0);
  }
  /* idle: a 30 s cadence means no further ping soon */
  rc_sleep_ms(1500);
  CHECK(find_rec("/api/v1/device/ping", NULL, pi0 + 1) < 0);

  /* a state request arrives with live:true, is answered in the next ping, which then repeats every 3 s */
  fake_set(1, 3, 15, "{\"id\":\"r_state\",\"type\":\"state\",\"params\":{}}");
  rcomp_set_playing(1);
  int p_resp = wait_rec("/api/v1/device/ping", "\"id\":\"r_state\"", pi0 + 1, 4000);
  CHECK(p_resp >= 0);
  if (p_resp >= 0) {
    rj* pj = parse_rec(p_resp);
    const rj* r = resp_for(pj, "r_state");
    const rj* data = rj_get(r, "data");
    CHECK(r && rj_bool(r, "ok", 0) == 1);
    CHECK(rj_int(rj_get(data, "stats"), "steps", 0) == 100);
    CHECK(rj_bool(rj_get(data, "session"), "playing", 0) == 1);
    CHECK(rj_get(data, "milestones") != NULL);
    CHECK(rj_bool(pj, "playing", 0) == 1);
    rj_free(pj);
    int next = wait_rec("/api/v1/device/ping", NULL, p_resp + 1, 6000);
    CHECK(next >= 0);
    if (next >= 0) {
      int64_t dt = rec_ts(next) - rec_ts(p_resp);
      CHECK(dt >= 2500 && dt <= 4500);
    }
    int live = 0;
    rcomp_get_live(&live, NULL);
    CHECK(live == 1);
  }

  /* live: a delta sync follows at the fast cadence although next_sync_in is 15 s */
  {
    int sbase = count_path("/api/v1/device/sync");
    rcomp_set_stat_i64("steps", 101);
    char* first = wait_req("/api/v1/device/sync", sbase + 1, 6000);
    CHECK(first != NULL);
    free(first);
    sbase = count_path("/api/v1/device/sync");
    int64_t t0 = rc_mono_ms();
    rcomp_set_stat_i64("steps", 102);
    char* sb = wait_req("/api/v1/device/sync", sbase + 1, 9000);
    CHECK(sb != NULL);
    free(sb);
    CHECK(rc_mono_ms() - t0 < 6000);
  }

  /* host handler registered late, answers asynchronously from another thread */
  CHECK(rcomp_set_request_handler("echo", echo_handler, NULL) == RCOMP_OK);
  CHECK(rcomp_set_request_handler("Bad Type", echo_handler, NULL) == RCOMP_ERR_ARG);
  pthread_t rt;
  CHECK(pthread_create(&rt, NULL, responder, NULL) == 0);
  int from = rec_count();
  fake_set(1, 3, 15, "{\"id\":\"r_echo\",\"type\":\"echo\",\"params\":{\"a\":[1,2],\"b\":\"x\"}}");
  int p_echo = wait_rec("/api/v1/device/ping", "\"id\":\"r_echo\"", from, 8000);
  CHECK(p_echo >= 0);
  pthread_join(rt, NULL);
  pthread_mutex_lock(&hmu);
  CHECK(h_called == 1 && h_on_worker_thread);
  CHECK(strcmp(h_params, "{\"a\":[1,2],\"b\":\"x\"}") == 0);
  pthread_mutex_unlock(&hmu);
  if (p_echo >= 0) {
    rj* pj = parse_rec(p_echo);
    const rj* r = resp_for(pj, "r_echo");
    CHECK(r && rj_bool(r, "ok", 0) == 1 && rj_int(rj_get(r, "data"), "n", 0) == 7);
    rj_free(pj);
  }
  CHECK(rcomp_respond("r_x", 1, "{not json") == RCOMP_ERR_ARG);
  CHECK(rcomp_respond("", 1, NULL) == RCOMP_ERR_ARG);

  /* unsupported, bad variant and a remote screenshot in one batch */
  from = rec_count();
  fake_set(1, 3, 15,
           "{\"id\":\"r_unk\",\"type\":\"nope\"},{\"id\":\"r_badv\",\"type\":\"screenshot\",\"params\":{\"variant\":\"Bad!\"}},"
           "{\"id\":\"r_shot\",\"type\":\"screenshot\",\"params\":{\"variant\":\"no_ui\"}}");
  int p_unk = wait_rec("/api/v1/device/ping", "\"id\":\"r_unk\"", from, 8000);
  CHECK(p_unk >= 0);
  if (p_unk >= 0) {
    rj* pj = parse_rec(p_unk);
    const rj* r = resp_for(pj, "r_unk");
    CHECK(r && rj_bool(r, "ok", 1) == 0 && strcmp(rj_str(rj_get(r, "data"), "error", ""), "unsupported") == 0);
    r = resp_for(pj, "r_badv");
    CHECK(r && rj_bool(r, "ok", 1) == 0 && strcmp(rj_str(rj_get(r, "data"), "error", ""), "bad_variant") == 0);
    CHECK(resp_for(pj, "r_shot") == NULL); /* still waiting for the capture */
    rj_free(pj);
  }
  {
    int k2 = -1;
    char t2[32], c2[32], v2[32];
    int got = 0;
    for (int w = 0; w < 200 && !got; w++) {
      got = rcomp_poll_capture_request_ex(&k2, t2, sizeof(t2), c2, sizeof(c2), v2, sizeof(v2));
      if (!got) rc_sleep_ms(25);
    }
    CHECK(got == 1);
    CHECK(k2 == RCOMP_SHOT_MANUAL && strcmp(t2, "remote") == 0 && strcmp(v2, "no_ui") == 0);
    CHECK(rcomp_submit_screenshot_rgba_ex(NULL, 1, 1, 4, k2, t2, c2, v2) == RCOMP_ERR_ARG);
    CHECK(rcomp_submit_screenshot_rgba_ex((const uint8_t*)"\0\0\0\xff", 1, 1, 4, k2, t2, c2, "Bad!") == RCOMP_ERR_ARG);
    uint8_t px[64 * 64 * 4];
    for (size_t i = 0; i < sizeof(px); i++) px[i] = (uint8_t)(i * 7);
    uint8_t ui[64 * 64 * 4];
    memset(ui, 0, sizeof(ui));
    for (int i = 0; i < 64 * 8; i++) ui[i * 4] = ui[i * 4 + 3] = 255; /* a red band over the top */
    CHECK(rcomp_submit_screenshot_layers(px, 64 * 4, ui, 32, 64, 64, k2, t2, c2, v2) == RCOMP_ERR_ARG);
    CHECK(rcomp_submit_screenshot_layers(px, 64 * 4, ui, 64 * 4, 64, 64, k2, t2, c2, v2) == RCOMP_OK);
  }
  fake_set(1, 3, 15, "");
  int up = wait_rec("/api/v1/device/screenshot", "\"variant\":\"no_ui\"", 0, 20000);
  CHECK(up >= 0);
  CHECK(find_rec("/api/v1/device/screenshot", "\"trigger\":\"remote\"", 0) >= 0);
  /* the layered shot carries a PNG of the same size; the plain one carries none */
  CHECK(find_rec("/api/v1/device/screenshot", "\"ui_mime\":\"image/png\"", 0) == up);
  if (up >= 0) {
    rj* sj = parse_rec(up);
    const char* ud = rj_str(sj, "ui_data", "");
    size_t ul = strlen(ud);
    uint8_t* ur = (uint8_t*)malloc(ul + 1);
    size_t urn = rc_b64_decode(ud, ul, ur);
    CHECK(urn != (size_t)-1 && urn > 24 && ur[0] == 0x89 && ur[1] == 'P');
    CHECK(urn > 24 && ur[19] == rj_int(sj, "width", 0) && ur[23] == rj_int(sj, "height", 0));
    free(ur);
    rj_free(sj);
  }
  int p_shot = wait_rec("/api/v1/device/ping", "\"id\":\"r_shot\"", from, 8000);
  CHECK(p_shot >= 0);
  if (p_shot >= 0) {
    rj* pj = parse_rec(p_shot);
    const rj* r = resp_for(pj, "r_shot");
    CHECK(r && rj_bool(r, "ok", 0) == 1 && strcmp(rj_str(rj_get(r, "data"), "shot_id", ""), "s1") == 0);
    rj_free(pj);
  }
  /* a plain screenshot carries no variant */
  CHECK(find_rec("/api/v1/device/screenshot", "\"variant\"", 0) == up);

  /* a remote screenshot that is never captured times out */
  from = rec_count();
  rc_sleep_ms(5200); /* manual rate gap */
  fake_set(1, 3, 15, "{\"id\":\"r_late\",\"type\":\"screenshot\",\"params\":{}}");
  CHECK(wait_rec("/api/v1/device/ping", NULL, from, 5000) >= 0);
  int p_late = wait_rec("/api/v1/device/ping", "\"id\":\"r_late\"", from, 50000);
  CHECK(p_late >= 0);
  if (p_late >= 0) {
    rj* pj = parse_rec(p_late);
    const rj* r = resp_for(pj, "r_late");
    CHECK(r && rj_bool(r, "ok", 1) == 0 && strcmp(rj_str(rj_get(r, "data"), "error", ""), "timeout") == 0);
    rj_free(pj);
  }
  {
    int k2;
    char t2[16];
    CHECK(rcomp_poll_capture_request(&k2, t2, sizeof(t2), NULL, 0) == 0); /* timed-out capture dropped */
  }
  fake_set(0, 30, 1, "");
  rcomp_set_request_handler("echo", NULL, NULL);

  /* --- breakdowns on the wire, tz, ignored, catalogue and server state --- */
  {
    char vbuf[32];
    size_t need = 0;
    CHECK(rcomp_get_catalogue_json(NULL, 0, &need) == RCOMP_ERR_STATE);
    CHECK(rcomp_get_server_state_json(NULL, 0, &need) == RCOMP_ERR_STATE);
    CHECK(rcomp_get_catalogue_version(vbuf, sizeof(vbuf)) == RCOMP_ERR_STATE);
    CHECK(rcomp_set_fetch_callback(fetch_cb, NULL) == RCOMP_OK);

    /* a held catalogue is not needed for versions to be tracked: nothing fetched yet */
    set_fake_cat("aaaaaaaaaaaaaaaa");
    int from = rec_now();
    CHECK(rcomp_set_stat_breakdown("area_time", "replay/harbor", 12.5) == RCOMP_OK);
    CHECK(rcomp_set_stat_breakdown("area_time", "harbor_village", 3) == RCOMP_OK);
    CHECK(rcomp_set_stat_i64("area_time", 1) == RCOMP_ERR_ARG);
    int r1 = wait_rec("/api/v1/device/sync", "\"area_time\"", from, 8000);
    CHECK(r1 >= 0);
    if (r1 >= 0) {
      rj* sj = parse_rec(r1);
      const rj* bd = rj_get(rj_get(rj_get(sj, "state"), "stats"), "area_time");
      CHECK(bd && bd->t == RJ_OBJ && bd->n == 2 && rj_num(bd, "replay/harbor", 0) == 12.5);
      CHECK(rj_get(sj, "tz_offset_min") != NULL && rj_int(sj, "tz_offset_min", 9999) >= -1440 &&
            rj_int(sj, "tz_offset_min", 9999) <= 1440);
      rj_free(sj);
    }
    /* delta carries only the changed key */
    rc_sleep_ms(1200);
    from = rec_now();
    CHECK(rcomp_add_stat_breakdown("area_time", "harbor_village", 2) == RCOMP_OK);
    r1 = wait_rec("/api/v1/device/sync", "\"area_time\"", from, 8000);
    CHECK(r1 >= 0);
    if (r1 >= 0) {
      rj* sj = parse_rec(r1);
      const rj* bd = rj_get(rj_get(rj_get(sj, "state"), "stats"), "area_time");
      CHECK(rj_bool(sj, "full", 1) == 0 && bd && bd->n == 1 && rj_num(bd, "harbor_village", 0) == 5);
      rj_free(sj);
    }
    CHECK(count_path("/api/v1/device/catalogue") == 0); /* no refetch without a held catalogue */

    /* explicit fetches */
    CHECK(rcomp_fetch_catalogue() == RCOMP_OK);
    CHECK(wait_cond(cb_count_ge1, 5000));
    CHECK(cb.what[0] == 0 && cb.ok[0] == 1);
    char* cj = get_json(rcomp_get_catalogue_json);
    rj* cat = cj ? rj_parse(cj, strlen(cj)) : NULL;
    CHECK(cat && strcmp(rj_str(cat, "version", ""), "aaaaaaaaaaaaaaaa") == 0 && rj_get(cat, "stats")->n == 1);
    rj_free(cat);
    free(cj);
    CHECK(rcomp_get_catalogue_version(vbuf, sizeof(vbuf)) == RCOMP_OK && strcmp(vbuf, "aaaaaaaaaaaaaaaa") == 0);
    CHECK(rcomp_get_catalogue_version(vbuf, 5) == RCOMP_ERR_LIMIT);
    char* body = wait_req("/api/v1/device/catalogue", 1, 100);
    CHECK(body && strstr(body, "\"device_token\":\"TOKEN123\""));
    free(body);

    CHECK(rcomp_fetch_server_state() == RCOMP_OK);
    CHECK(wait_cond(cb_count_ge2, 5000));
    CHECK(cb.what[1] == 1 && cb.ok[1] == 1);
    cj = get_json(rcomp_get_server_state_json);
    cat = cj ? rj_parse(cj, strlen(cj)) : NULL;
    CHECK(cat && rj_int(rj_get(rj_get(cat, "state"), "stats"), "kills", 0) == 5);
    rj_free(cat);
    free(cj);

    /* the callback ran on the worker thread; the catalogue was cached on disk */
    CHECK(cb.off_thread == cb.n);
    rc_sleep_ms(300);
    char* cache = read_file("catalogue.json");
    CHECK(cache && strstr(cache, "\"game_id\":\"testgame\"") && strstr(cache, "aaaaaaaaaaaaaaaa"));
    free(cache);

    /* a new version in a sync reply makes the client refetch by itself */
    set_fake_cat("bbbbbbbbbbbbbbbb");
    CHECK(rcomp_add_stat_i64("kills", 1) == RCOMP_OK);
    CHECK(wait_cond(cb_count_ge3, 8000));
    CHECK(cb.what[2] == 0 && cb.ok[2] == 1);
    CHECK(count_path("/api/v1/device/catalogue") == 2);
    CHECK(rcomp_get_catalogue_version(vbuf, sizeof(vbuf)) == RCOMP_OK && strcmp(vbuf, "bbbbbbbbbbbbbbbb") == 0);
    rc_sleep_ms(2500); /* the same version must not be refetched again */
    CHECK(count_path("/api/v1/device/catalogue") == 2);

    /* ignored counts */
    CHECK(ign_zero());
    set_fake_ign(2, 3, 4);
    CHECK(rcomp_add_stat_i64("kills", 1) == RCOMP_OK);
    CHECK(wait_cond(ign_2_3_4, 8000));
    CHECK(ignored_logged);
    set_fake_ign(-1, 0, 0);
    CHECK(rcomp_add_stat_i64("kills", 1) == RCOMP_OK);
    CHECK(wait_cond(ign_zero, 8000));
    CHECK(rcomp_get_ignored(NULL, NULL, NULL) == RCOMP_OK);

    /* fetch needs a pairing: after a restart the cache is readable right away */
    set_fake_cat("cccccccccccccccc");
    rcomp_shutdown();
    CHECK(rcomp_get_catalogue_json(NULL, 0, &need) == RCOMP_ERR_STATE);
    int nfull_idx = -1;
    for (int i = find_rec("/api/v1/device/sync", "\"full\":true", 0); i >= 0;
         i = find_rec("/api/v1/device/sync", "\"full\":true", i + 1))
      nfull_idx = i;
    start();
    char* cached = get_json(rcomp_get_catalogue_json);
    CHECK(cached && strstr(cached, "bbbbbbbbbbbbbbbb"));
    free(cached);
    CHECK(rcomp_get_catalogue_version(vbuf, sizeof(vbuf)) == RCOMP_OK && strcmp(vbuf, "bbbbbbbbbbbbbbbb") == 0);
    CHECK(rcomp_get_server_state_json(NULL, 0, &need) == RCOMP_ERR_STATE); /* user state is not cached */
    /* the cached version is older than the server's: refetched after the first sync */
    CHECK(wait_cond(cb_count_ge4, 10000));
    CHECK(rcomp_get_catalogue_version(vbuf, sizeof(vbuf)) == RCOMP_OK && strcmp(vbuf, "cccccccccccccccc") == 0);
    /* breakdown values survived the restart in companion.json: the first full sync has them */
    {
      int rf = wait_rec("/api/v1/device/sync", "\"full\":true", nfull_idx + 1, 10000);
      CHECK(rf >= 0);
      if (rf >= 0) {
        rj* sj = parse_rec(rf);
        const rj* bd = rj_get(rj_get(rj_get(sj, "state"), "stats"), "area_time");
        CHECK(bd && bd->n == 2 && rj_num(bd, "harbor_village", 0) == 5);
        rj_free(sj);
      }
    }
  }

  /* restart: token and cached state survive, first sync is full again */
  rcomp_shutdown();
  CHECK(rcomp_is_paired() == 0);
  int syncs_before = count_path("/api/v1/device/sync");
  start();
  CHECK(rcomp_is_paired() == 1);
  b = wait_req("/api/v1/device/sync", syncs_before + 1, 8000);
  CHECK(b != NULL);
  /* the shutdown flush may have added one delta before; find the post restart full */
  j = b ? rj_parse(b, strlen(b)) : NULL;
  CHECK(j != NULL);
  if (j && rj_bool(j, "full", 0) != 1) {
    rj_free(j);
    free(b);
    b = wait_req("/api/v1/device/sync", syncs_before + 2, 8000);
    j = b ? rj_parse(b, strlen(b)) : NULL;
  }
  CHECK(j && rj_bool(j, "full", 0) == 1);
  CHECK(j && rj_get(rj_get(rj_get(j, "state"), "stats"), "steps") != NULL);
  rj_free(j);
  free(b);

  /* a relayed document: its hash, then the bytes once asked for; one refused is left in data_dir */
  {
    const char* path = "/api/v1/device/relay";
    pthread_mutex_lock(&mu);
    snprintf(fake_relay, sizeof(fake_relay), "\"mods\":\"send\"");
    pthread_mutex_unlock(&mu);
    CHECK(rcomp_set_relay("mods", "hello", 5) == RCOMP_OK);
    b = wait_req(path, 1, 8000);
    CHECK(b && strstr(b, "\"name\":\"mods\"") && strstr(b, "\"data\":\"aGVsbG8=\""));
    free(b);
    pthread_mutex_lock(&mu);
    snprintf(fake_relay, sizeof(fake_relay), "\"mods\":\"refused\"");
    pthread_mutex_unlock(&mu);
    CHECK(rcomp_set_relay("mods", "other", 5) == RCOMP_OK);
    for (int i = 0; i < 80 && !(cf = read_file("relay_mods.bin")); i++) rc_sleep_ms(100);
    CHECK(cf && strncmp(cf, "other", 5) == 0);
    free(cf);
    CHECK(count_path(path) == 1);
    pthread_mutex_lock(&mu);
    fake_relay[0] = 0;
    pthread_mutex_unlock(&mu);
  }

  /* a 401 drops the token */
  pthread_mutex_lock(&mu);
  sync_status = 401;
  pthread_mutex_unlock(&mu);
  rcomp_set_stat_i64("kills", 99);
  CHECK(wait_cond(unpaired, 8000));
  rc_sleep_ms(300);
  cf = read_file("companion.json");
  CHECK(cf && strstr(cf, "\"device_token\":\"\""));
  free(cf);
  rcomp_pair_get(&pi);
  CHECK(pi.state == RCOMP_PAIR_NONE);

  /* explicit unpair posts to the server */
  pthread_mutex_lock(&mu);
  sync_status = 200;
  pthread_mutex_unlock(&mu);
  rcomp_shutdown();

  for (int i = 0; i < nrecs; i++) free(recs[i].body);
  return FINISH();
}
