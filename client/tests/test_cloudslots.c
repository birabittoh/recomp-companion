/* Cloud saves of a game with several slots, against a fake server holding a head per slot. */
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#include "check.h"
#include "internal.h"

#define N 3
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static struct {
  int rev[N], next;
  uint8_t data[N];
  int64_t at[N];
  int backups, forced, puts, heads, refuse; /* refuse: the slot answered 413, or -1 */
} S = {.refuse = -1};

static uint64_t fnv(uint8_t v) { return ((1469598103934665603ULL ^ v) * 1099511628211ULL) ^ 1; }

static void head_json(rc_buf* b, int s) {
  if (S.rev[s])
    rc_buf_printf(b, "\"head\":{\"rev\":%d,\"hash\":\"%016llx\",\"saved_at\":%lld,\"device_name\":\"Phone\"},\"holder\":null",
                  S.rev[s], (unsigned long long)fnv(S.data[s]), (long long)S.at[s]);
  else
    rc_buf_puts(b, "\"head\":null,\"holder\":null");
}

static int fake_post(void* user, const char* url, const char* body, size_t len, char** out, size_t* outlen) {
  (void)user;
  const char* p = strstr(url, "/api/v1/");
  rj* j = rj_parse(body, len);
  int s = (int)rj_int(j, "slot", 0), status = 200;
  rc_buf b;
  rc_buf_init(&b);
  pthread_mutex_lock(&mu);
  if (strcmp(p, "/api/v1/device/save/heads") == 0) {
    int first = 1;
    S.heads++;
    rc_buf_puts(&b, "{\"ok\":true,\"slots\":[");
    for (int i = 0; i < N; i++) {
      if (!S.rev[i]) continue;
      rc_buf_printf(&b, "%s{\"slot\":%d,", first ? "" : ",", i);
      head_json(&b, i);
      rc_buf_putc(&b, '}');
      first = 0;
    }
    rc_buf_puts(&b, "]");
  } else if (strcmp(p, "/api/v1/device/save/get") == 0) {
    char enc[8];
    enc[rc_b64_encode(&S.data[s], 1, enc)] = 0;
    rc_buf_printf(&b, "{\"ok\":true,\"rev\":%d,\"hash\":\"%016llx\",\"data\":\"%s\"", S.rev[s], (unsigned long long)fnv(S.data[s]), enc);
  } else if (strcmp(p, "/api/v1/device/save/put") == 0) {
    const char* d = rj_str(j, "data", "");
    uint8_t v[4] = {0};
    rc_b64_decode(d, strlen(d), v);
    if (s == S.refuse) {
      status = 413;
      rc_buf_puts(&b, "{\"ok\":false,\"error\":\"too_large\"");
    } else if (strcmp(rj_str(j, "as", ""), "backup") == 0) {
      S.backups++;
      rc_buf_printf(&b, "{\"ok\":true,\"rev\":%d,", ++S.next);
      head_json(&b, s);
    } else if (!rj_bool(j, "force", 0) && rj_int(j, "base_rev", -1) != S.rev[s]) {
      status = 409;
      rc_buf_puts(&b, "{\"ok\":false,\"error\":\"conflict\",");
      head_json(&b, s);
    } else {
      S.puts++;
      S.forced += rj_bool(j, "force", 0);
      S.data[s] = v[0];
      S.at[s] = rj_int(j, "saved_at", 0);
      S.rev[s] = ++S.next;
      rc_buf_printf(&b, "{\"ok\":true,\"rev\":%d,", S.rev[s]);
      head_json(&b, s);
    }
  } else {
    /* No claim or single head may be asked for. */
    CHECK(!strstr(p, "/save/"));
    rc_buf_puts(&b, "{\"ok\":true,\"next_sync_in\":300,\"next_ping_in\":300");
  }
  rc_buf_putc(&b, '}');
  pthread_mutex_unlock(&mu);
  rj_free(j);
  *out = b.p;
  *outlen = b.len;
  return status;
}

static void fake_free(void* user, char* b) {
  (void)user;
  free(b);
}

static void other_saves(int s, uint8_t v, int64_t at) {
  pthread_mutex_lock(&mu);
  S.data[s] = v;
  S.at[s] = at;
  S.rev[s] = ++S.next;
  pthread_mutex_unlock(&mu);
}

static int state_is(int slot, int want) {
  rcomp_save_status st;
  for (int i = 0; i < 400; i++) {
    if (rcomp_save_slot_get_status(slot, &st) == RCOMP_OK && st.state == want) return 1;
    rc_sleep_ms(10);
  }
  fprintf(stderr, "  slot %d: state %d, wanted %d\n", slot, st.state, want);
  return 0;
}

static void start(const char* dir) {
  static const rcomp_transport tp = {fake_post, fake_free, NULL};
  rcomp_config c;
  memset(&c, 0, sizeof(c));
  c.struct_size = sizeof(c);
  c.server_url = "http://fake";
  c.game_id = "g";
  c.data_dir = dir;
  c.transport = &tp;
  CHECK(rcomp_init(&c) == RCOMP_OK);
  CHECK(rcomp_save_set_slots(N) == RCOMP_OK);
}

static void report(int slot, int v, int64_t at) {
  uint8_t b = (uint8_t)v;
  CHECK(rcomp_save_slot_set_local(slot, v ? &b : NULL, v ? 1 : 0, at) == RCOMP_OK);
}

static int take(int slot) {
  uint8_t b = 0;
  size_t n = 0;
  return rcomp_save_slot_take(slot, &b, 1, &n) == 1 ? b : -1;
}

int main(void) {
  char dir[] = "/tmp/rcomp_sl_XXXXXX";
  char path[256];
  FILE* f;
  CHECK(mkdtemp(dir) != NULL);
  snprintf(path, sizeof(path), "%s/companion.json", dir);
  f = fopen(path, "w");
  fputs("{\"v\":1,\"install_id\":\"x\",\"server_url\":\"http://fake\",\"game_id\":\"g\",\"device_token\":\"T\",\"user_name\":\"M\"}", f);
  fclose(f);

  /* First sync: slot 0 only here, slot 1 newer there, slot 2 newer here. */
  other_saves(1, 11, 200);
  other_saves(2, 12, 100);
  start(dir);
  report(0, 1, 150);
  report(1, 2, 150);
  report(2, 3, 150);
  CHECK(rcomp_save_set_slots(2) == RCOMP_ERR_STATE);
  CHECK(rcomp_save_claim() == RCOMP_ERR_STATE);
  CHECK(rcomp_save_slot_set_local(N, NULL, 0, 0) == RCOMP_ERR_ARG);
  CHECK(state_is(0, RCOMP_SAVE_SYNCED));
  CHECK(state_is(1, RCOMP_SAVE_NEWER));
  CHECK(state_is(2, RCOMP_SAVE_SYNCED));
  CHECK(S.data[0] == 1 && S.data[1] == 11 && S.data[2] == 3);
  CHECK(S.backups == 1 && S.forced == 1);
  CHECK(take(1) == 11);
  CHECK(take(1) == -1);
  report(1, 11, 201);
  CHECK(state_is(1, RCOMP_SAVE_SYNCED));

  /* One slot too large for the server holds only itself up. */
  S.refuse = 0;
  report(0, 4, 210);
  report(1, 5, 211);
  CHECK(state_is(1, RCOMP_SAVE_SYNCED));
  CHECK(S.data[1] == 5);
  CHECK(state_is(0, RCOMP_SAVE_UPLOADING));
  S.refuse = -1;
  report(0, 6, 212);
  CHECK(state_is(0, RCOMP_SAVE_SYNCED));

  /* What each slot was equal to survives a restart; two written as the game closes both go up. */
  report(1, 7, 220);
  report(2, 8, 221);
  rcomp_shutdown();
  CHECK(S.data[1] == 7 && S.data[2] == 8);
  int nputs = S.puts, nheads = S.heads;
  other_saves(2, 13, 230);
  start(dir);
  report(0, 0, 0); /* deleted here: stays so, the server keeps its copy */
  report(1, 7, 220);
  report(2, 8, 221);
  CHECK(state_is(2, RCOMP_SAVE_NEWER));
  CHECK(take(2) == 13);
  CHECK(state_is(0, RCOMP_SAVE_SYNCED));
  CHECK(take(0) == -1);
  CHECK(S.puts == nputs && S.backups == 1 && S.data[0] == 6);
  CHECK(S.heads - nheads <= N);
  rcomp_shutdown();
  /* Saved in again elsewhere: it comes back. */
  other_saves(0, 14, 240);
  start(dir);
  report(0, 0, 0);
  CHECK(state_is(0, RCOMP_SAVE_NEWER));
  CHECK(take(0) == 14);
  rcomp_shutdown();
  return FINISH();
}
