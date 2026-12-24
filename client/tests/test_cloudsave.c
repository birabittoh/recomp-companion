/* The cloud save against a fake server holding one head. The client is the device "me"; another
   device is played by changing the fake server's state between steps. */
#include <pthread.h>
#include <stdlib.h>
#include <string.h>


#include "check.h"
#include "internal.h"

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static struct {
  int rev, next;         /* head revision (0: none), last revision made */
  uint8_t data[64];
  size_t n;
  int64_t saved_at;
  char holder[8];        /* "", "me", "other" */
  int backups, puts, forced, offline, unpaired;
  int keeps_holder; /* a server that leaves the save to the unpaired device */
} S;

static uint64_t fnv(const uint8_t* p, size_t n) {
  uint64_t h = 1469598103934665603ULL;
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 1099511628211ULL;
  return h ^ (uint64_t)n;
}

static void head_json(rc_buf* b) {
  if (S.rev)
    rc_buf_printf(b, ",\"head\":{\"rev\":%d,\"hash\":\"%016llx\",\"saved_at\":%lld,\"device_name\":\"%s\"}", S.rev,
                  (unsigned long long)fnv(S.data, S.n), (long long)S.saved_at, S.holder[0] == 'o' ? "Phone" : "PC");
  else
    rc_buf_puts(b, ",\"head\":null");
  if (S.holder[0])
    rc_buf_printf(b, ",\"holder\":{\"mine\":%s,\"device_name\":\"%s\"}", strcmp(S.holder, "me") == 0 ? "true" : "false",
                  S.holder[0] == 'o' ? "Phone" : "PC");
  else
    rc_buf_puts(b, ",\"holder\":null");
}

static int fake_post(void* user, const char* url, const char* body, size_t len, char** out, size_t* outlen) {
  (void)user;
  const char* p = strstr(url, "/api/v1/");
  rj* j = rj_parse(body, len);
  rc_buf b;
  int status = 200;
  rc_buf_init(&b);
  pthread_mutex_lock(&mu);
  if (S.offline) {
    pthread_mutex_unlock(&mu);
    rj_free(j);
    rc_buf_free(&b);
    *out = NULL;
    *outlen = 0;
    return 0;
  }
  if (strcmp(p, "/api/v1/device/save/head") == 0) {
    rc_buf_puts(&b, "{\"ok\":true");
    head_json(&b);
  } else if (strcmp(p, "/api/v1/device/save/claim") == 0) {
    int ok = !S.rev || rj_int(j, "base_rev", -1) == S.rev;
    if (ok) strcpy(S.holder, "me");
    rc_buf_printf(&b, "{\"ok\":true,\"granted\":%s", ok ? "true" : "false");
    head_json(&b);
  } else if (strcmp(p, "/api/v1/device/save/get") == 0) {
    char enc[128];
    enc[rc_b64_encode(S.data, S.n, enc)] = 0;
    rc_buf_printf(&b, "{\"ok\":true,\"rev\":%d,\"hash\":\"%016llx\",\"saved_at\":%lld,\"device_name\":\"Phone\",\"data\":\"%s\"",
                  S.rev, (unsigned long long)fnv(S.data, S.n), (long long)S.saved_at, enc);
  } else if (strcmp(p, "/api/v1/device/save/put") == 0) {
    const char* d = rj_str(j, "data", "");
    uint8_t buf[64];
    size_t n = rc_b64_decode(d, strlen(d), buf);
    int force = rj_bool(j, "force", 0);
    if (strcmp(rj_str(j, "as", ""), "backup") == 0) {
      S.backups++;
      rc_buf_printf(&b, "{\"ok\":true,\"rev\":%d", ++S.next);
    } else if (!force && ((S.holder[0] && strcmp(S.holder, "me") != 0) || rj_int(j, "base_rev", -1) != S.rev)) {
      status = 409;
      rc_buf_puts(&b, "{\"ok\":false,\"error\":\"conflict\"");
    } else {
      S.puts++;
      S.forced += force;
      memcpy(S.data, buf, n);
      S.n = n;
      S.saved_at = rj_int(j, "saved_at", 0);
      S.rev = ++S.next;
      if (force || !S.holder[0]) strcpy(S.holder, "me");
      rc_buf_printf(&b, "{\"ok\":true,\"rev\":%d", S.rev);
    }
    head_json(&b);
  } else if (strcmp(p, "/api/v1/device/unpair") == 0) {
    if (strcmp(S.holder, "me") == 0) strcpy(S.holder, S.keeps_holder ? "other" : "");
    S.unpaired++;
    rc_buf_puts(&b, "{\"ok\":true");
  } else if (strcmp(p, "/api/v1/device/pair/start") == 0) {
    rc_buf_puts(&b, "{\"pair_code\":\"ABCD2345\",\"pair_secret\":\"s\",\"poll_interval\":1");
  } else if (strcmp(p, "/api/v1/device/pair/poll") == 0) {
    rc_buf_puts(&b, "{\"status\":\"claimed\",\"device_token\":\"T2\",\"user\":{\"name\":\"M\"}");
  } else {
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

/* The other device saves `v` (and plays the save). */
static void other_saves(uint8_t v, int64_t at) {
  pthread_mutex_lock(&mu);
  S.data[0] = v;
  S.n = 1;
  S.saved_at = at;
  S.rev = ++S.next;
  strcpy(S.holder, "other");
  pthread_mutex_unlock(&mu);
}

static int state_is(int want, int ms) {
  rcomp_save_status st;
  for (int i = 0; i < ms / 10; i++) {
    if (rcomp_save_get_status(&st) == RCOMP_OK && st.state == want) return 1;
    rc_sleep_ms(10);
  }
  rcomp_save_get_status(&st);
  fprintf(stderr, "  state %d, wanted %d\n", st.state, want);
  return 0;
}

static int head_is(uint8_t v, int ms) {
  for (int i = 0; i < ms / 10; i++) {
    pthread_mutex_lock(&mu);
    int ok = S.rev && S.n == 1 && S.data[0] == v;
    pthread_mutex_unlock(&mu);
    if (ok) return 1;
    rc_sleep_ms(10);
  }
  return 0;
}

static int holder_is(const char* who, int ms) {
  for (int i = 0; i < ms / 10; i++) {
    pthread_mutex_lock(&mu);
    int ok = strcmp(S.holder, who) == 0;
    pthread_mutex_unlock(&mu);
    if (ok) return 1;
    rc_sleep_ms(10);
  }
  return 0;
}

static void pair_again(void) {
  int before = S.unpaired;
  CHECK(rcomp_unpair() == RCOMP_OK);
  for (int i = 0; i < 200 && S.unpaired == before; i++) rc_sleep_ms(10);
  CHECK(S.unpaired == before + 1);
  CHECK(rcomp_pair_begin() == RCOMP_OK);
  for (int i = 0; i < 400 && !rcomp_is_paired(); i++) rc_sleep_ms(10);
  CHECK(rcomp_is_paired());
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
}

int main(void) {
  char dir[] = "/tmp/rcomp_cs_XXXXXX";
  char path[256];
  uint8_t v, buf[64];
  size_t n = 0;
  FILE* f;
  CHECK(mkdtemp(dir) != NULL);
  snprintf(path, sizeof(path), "%s/companion.json", dir);
  f = fopen(path, "w");
  fputs("{\"v\":1,\"install_id\":\"x\",\"server_url\":\"http://fake\",\"game_id\":\"g\",\"device_token\":\"T\",\"user_name\":\"M\"}", f);
  fclose(f);

  start(dir);
  /* Nothing before the host reports its save. */
  rcomp_save_status st;
  CHECK(rcomp_save_get_status(&st) == RCOMP_OK && st.state == RCOMP_SAVE_OFF);
  /* No head: this save becomes it. */
  v = 1;
  CHECK(rcomp_save_set_local(&v, 1, 100) == RCOMP_OK);
  CHECK(head_is(1, 4000));
  CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));
  /* Playing it here, then saving: uploaded. */
  CHECK(rcomp_save_claim() == RCOMP_OK);
  v = 2;
  rcomp_save_set_local(&v, 1, 110);
  CHECK(head_is(2, 2000));
  CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));

  /* The phone loads it and saves: this device's next save is refused, kept as a backup, and the
     phone's is offered. */
  other_saves(3, 120);
  v = 4;
  rcomp_save_set_local(&v, 1, 130);
  CHECK(state_is(RCOMP_SAVE_NEWER, 3000));
  CHECK(S.backups == 1);
  CHECK(head_is(3, 10));
  CHECK(rcomp_save_get_status(&st) == RCOMP_OK && strcmp(st.device_name, "Phone") == 0);
  CHECK(rcomp_save_take(NULL, 0, &n) == RCOMP_ERR_LIMIT && n == 1);
  CHECK(rcomp_save_take(buf, sizeof(buf), &n) == 1 && buf[0] == 3);
  CHECK(rcomp_save_take(buf, sizeof(buf), &n) == 0);
  /* Installed: the host reports it, and it is the head. */
  rcomp_save_set_local(buf, 1, 140);
  CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));
  /* Loading it here takes the save back from the phone. */
  CHECK(rcomp_save_claim() == RCOMP_OK);
  v = 5;
  rcomp_save_set_local(&v, 1, 150);
  CHECK(head_is(5, 3000));
  CHECK(strcmp(S.holder, "me") == 0);

  /* A save written as the game closes still goes up, in the final flush. */
  v = 50;
  rcomp_save_set_local(&v, 1, 151);
  rcomp_shutdown();
  CHECK(head_is(50, 10));
  start(dir);
  rcomp_save_set_local(&v, 1, 151);
  CHECK(state_is(RCOMP_SAVE_SYNCED, 4000));
  rcomp_save_claim();
  rc_sleep_ms(300);

  /* Offline play survives a restart: written while playing here, after the phone's save. */
  S.offline = 1;
  v = 6;
  rcomp_save_set_local(&v, 1, 160);
  CHECK(state_is(RCOMP_SAVE_UPLOADING, 1000));
  rcomp_shutdown();
  S.offline = 0;
  other_saves(7, 155); /* the phone saved before this device did */
  start(dir);
  v = 6;
  rcomp_save_set_local(&v, 1, 160);
  CHECK(head_is(6, 4000));
  CHECK(S.forced == 1);
  CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));

  /* Unpaired and paired again while the save is played: it is this device's again, whether the
     server let go of the old pairing or not, and what it saves goes up. */
  rcomp_save_claim();
  CHECK(holder_is("me", 2000));
  for (S.keeps_holder = 0; S.keeps_holder < 2; S.keeps_holder++) {
    int backups = S.backups;
    pair_again();
    CHECK(holder_is("me", 3000));
    v = (uint8_t)(20 + S.keeps_holder);
    rcomp_save_set_local(&v, 1, 162 + S.keeps_holder);
    CHECK(head_is(v, 3000));
    CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));
    CHECK(S.backups == backups);
  }
  /* Changed while the game was closed, right after pairing again. */
  S.keeps_holder = 0;
  pair_again();
  CHECK(holder_is("me", 3000));
  rcomp_shutdown();
  strcpy(S.holder, "");
  start(dir);
  v = 22;
  rcomp_save_set_local(&v, 1, 164);
  CHECK(head_is(22, 4000));
  /* Another account's save with the same number is not the one this device started from. */
  rcomp_shutdown();
  S.data[0] = 23;
  strcpy(S.holder, "");
  start(dir);
  {
    int backups = S.backups;
    v = 24;
    rcomp_save_set_local(&v, 1, 165);
    CHECK(state_is(RCOMP_SAVE_NEWER, 4000));
    CHECK(S.backups == backups + 1);
    CHECK(head_is(23, 10));
    /* The head is the older of the two, and says so. Kept, the save here goes up at once. */
    CHECK(rcomp_save_get_status(&st) == RCOMP_OK && st.local_newer && st.local_at == 165 && st.saved_at == 164);
    CHECK(rcomp_save_keep() == RCOMP_OK);
    CHECK(head_is(24, 3000));
    CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));
    CHECK(rcomp_save_keep() == RCOMP_ERR_STATE);
  }

  /* A newer head turned down: the save here stays, nothing goes up until the game saves with it in
     play, and that goes over the head. The save is unchanged since it was the head. */
  rcomp_shutdown();
  other_saves(25, 166);
  start(dir);
  {
    int puts = S.puts;
    v = 24;
    rcomp_save_set_local(&v, 1, 900); /* the file's date alone does not make it newer */
    CHECK(state_is(RCOMP_SAVE_NEWER, 4000));
    CHECK(rcomp_save_get_status(&st) == RCOMP_OK && !st.local_newer);
    CHECK(rcomp_save_keep() == RCOMP_OK);
    CHECK(rcomp_save_claim() == RCOMP_OK);
    rc_sleep_ms(500);
    CHECK(S.puts == puts && head_is(25, 10));
    CHECK(strcmp(S.holder, "other") == 0);
    CHECK(state_is(RCOMP_SAVE_NEWER, 100));
    v = 26;
    rcomp_save_set_local(&v, 1, 167);
    CHECK(head_is(26, 3000));
    CHECK(strcmp(S.holder, "me") == 0);
    CHECK(state_is(RCOMP_SAVE_SYNCED, 2000));
  }
  /* Turned down, then the next start: offered again. */
  rcomp_shutdown();
  other_saves(27, 168);
  for (int i = 0; i < 2; i++) {
    start(dir);
    v = 26;
    rcomp_save_set_local(&v, 1, 167);
    CHECK(state_is(RCOMP_SAVE_NEWER, 4000));
    CHECK(rcomp_save_keep() == RCOMP_OK);
    rcomp_shutdown();
    CHECK(head_is(27, 10));
  }
  start(dir);

  /* A save that is not this device's own (never played here) loses to a newer head, and is kept. */
  rcomp_shutdown();
  other_saves(8, 170);
  snprintf(path, sizeof(path), "%s/cloud_save.json", dir);
  remove(path);
  start(dir);
  {
    int backups = S.backups;
    v = 9;
    rcomp_save_set_local(&v, 1, 165);
    CHECK(state_is(RCOMP_SAVE_NEWER, 4000));
    CHECK(S.backups == backups + 1);
    CHECK(head_is(8, 10));
  }
  /* A second process on the same data_dir stays out (the lock is per open file on POSIX too). */
  rcomp_shutdown();
  {
    char lock[256];
    snprintf(lock, sizeof(lock), "%s/cloud_save.lock", dir);
    intptr_t held = rc_file_lock(lock);
    CHECK(held != -1);
    start(dir);
    v = 9;
    rcomp_save_set_local(&v, 1, 165);
    CHECK(state_is(RCOMP_SAVE_LOCKED, 1000));
    rcomp_shutdown();
    rc_file_unlock(held);
  }
  return FINISH();
}
