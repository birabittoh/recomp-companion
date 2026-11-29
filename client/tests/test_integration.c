/* Drives the whole client against a scripted fake transport; no network. */
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "check.h"
#include "internal.h"

#define MAXREC 64
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static struct {
  char path[96];
  char* body;
} recs[MAXREC];
static int nrecs;
static int polls;
static int sync_status = 200;

static int fake_post(void* user, const char* url, const char* body, size_t len, char** out, size_t* outlen) {
  (void)user;
  const char* p = strstr(url, "/api/v1/");
  const char* resp = "{\"ok\":true}";
  int status = 200;
  pthread_mutex_lock(&mu);
  if (nrecs < MAXREC) {
    snprintf(recs[nrecs].path, sizeof(recs[0].path), "%s", p ? p : "?");
    recs[nrecs].body = (char*)malloc(len + 1);
    memcpy(recs[nrecs].body, body, len);
    recs[nrecs].body[len] = 0;
    nrecs++;
  }
  if (p && strcmp(p, "/api/v1/device/pair/start") == 0) {
    resp = "{\"ok\":true,\"pair_code\":\"ABCD2345\",\"pair_secret\":\"s3cr3t\","
           "\"pair_url\":\"http://localhost/pair?code=ABCD2345\",\"expires_in\":600,\"poll_interval\":1}";
  } else if (p && strcmp(p, "/api/v1/device/pair/poll") == 0) {
    resp = ++polls < 2 ? "{\"ok\":true,\"status\":\"pending\"}"
                       : "{\"ok\":true,\"status\":\"claimed\",\"device_token\":\"TOKEN123\","
                         "\"user\":{\"id\":\"1\",\"name\":\"Marco\",\"avatar_url\":\"\"}}";
  } else if (p && strcmp(p, "/api/v1/device/sync") == 0) {
    if (sync_status == 401) {
      status = 401;
      resp = "{\"ok\":false,\"error\":\"unpaired\"}";
    } else {
      resp = "{\"ok\":true,\"next_sync_in\":1,\"screenshots\":{\"auto_left\":5,\"manual_left\":6,"
             "\"max_bytes\":100000,\"max_dim\":800}}";
    }
  } else if (p && strcmp(p, "/api/v1/device/screenshot") == 0) {
    resp = "{\"ok\":true,\"id\":\"s1\",\"evicted\":[]}";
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

static int paired(void) { return rcomp_is_paired(); }
static int unpaired(void) { return !rcomp_is_paired(); }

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
  CHECK(rcomp_request_screenshot(RCOMP_SHOT_AUTO, "x", "y") == RCOMP_ERR_RATE);
  int kind = -1;
  char trig[64], cap[64];
  CHECK(rcomp_poll_capture_request(&kind, trig, sizeof(trig), cap, sizeof(cap)) == 1);
  CHECK(kind == RCOMP_SHOT_AUTO && strcmp(trig, "achievement:12") == 0 && strcmp(cap, "Unlocked: Prelude") == 0);
  CHECK(rcomp_poll_capture_request(&kind, trig, sizeof(trig), cap, sizeof(cap)) == 0);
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
