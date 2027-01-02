#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "check.h"
#include "internal.h"

static int null_post(void* u, const char* url, const char* b, size_t n, char** ob, size_t* on) {
  (void)u; (void)url; (void)b; (void)n; (void)ob; (void)on;
  return 0;
}

static void test_json(void) {
  rc_buf b;
  rc_buf_init(&b);
  rc_buf_json_str(&b, "a\"b\\c\n\x01 \xc3\xa9 \xff");
  CHECK(strcmp(rc_buf_cstr(&b), "\"a\\\"b\\\\c\\n\\u0001 \xc3\xa9 ?\"") == 0);
  rc_buf_free(&b);

  rc_buf_init(&b);
  rc_buf_json_f64(&b, 0.1);
  rc_buf_putc(&b, ' ');
  rc_buf_json_f64(&b, 12.0);
  rc_buf_putc(&b, ' ');
  rc_buf_json_i64(&b, -9007199254740993LL);
  CHECK(strcmp(rc_buf_cstr(&b), "0.1 12 -9007199254740993") == 0);
  rc_buf_free(&b);

  const char* src = " {\"ok\":true,\"n\":-12,\"f\":1.5e2,\"s\":\"x\\u00e9\\ud83d\\ude00\\n\",\"a\":[1,2,{\"k\":null}],\"o\":{}} ";
  rj* j = rj_parse(src, strlen(src));
  CHECK(j != NULL);
  CHECK(rj_bool(j, "ok", 0) == 1);
  CHECK(rj_int(j, "n", 0) == -12);
  CHECK(rj_num(j, "f", 0) == 150.0);
  CHECK(strcmp(rj_str(j, "s", ""), "x\xc3\xa9\xf0\x9f\x98\x80\n") == 0);
  const rj* a = rj_get(j, "a");
  CHECK(a && a->t == RJ_ARR && a->n == 3 && a->kids[2].t == RJ_OBJ);
  CHECK(rj_int(j, "missing", 7) == 7);
  rj_free(j);

  CHECK(rj_parse("{\"a\":", 5) == NULL);
  CHECK(rj_parse("{\"a\":1} x", 9) == NULL);
  CHECK(rj_parse("[1,2", 4) == NULL);
}

static void test_base64(void) {
  const char* in[] = {"", "f", "fo", "foo", "foob", "fooba", "foobar"};
  const char* out[] = {"", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy"};
  for (int i = 0; i < 7; i++) {
    char enc[16] = {0};
    uint8_t dec[16];
    size_t n = strlen(in[i]);
    CHECK(rc_b64_encoded_len(n) == strlen(out[i]));
    rc_b64_encode((const uint8_t*)in[i], n, enc);
    CHECK(strcmp(enc, out[i]) == 0);
    size_t d = rc_b64_decode(out[i], strlen(out[i]), dec);
    CHECK(d == n && memcmp(dec, in[i], n) == 0);
  }
  CHECK(rc_b64_decode("Zm9", 3, (uint8_t[8]){0}) == (size_t)-1);
  CHECK(rc_b64_decode("Zm9!", 4, (uint8_t[8]){0}) == (size_t)-1);
}

static uint32_t rng_state = 12345;
static uint32_t rnd(void) {
  rng_state = rng_state * 1664525u + 1013904223u;
  return rng_state >> 8;
}

static void test_image(void) {
  const int W = 1920, H = 1080;
  uint8_t* img = (uint8_t*)malloc((size_t)W * H * 4);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      uint8_t* p = img + ((size_t)y * W + x) * 4;
      p[0] = (uint8_t)(x * 255 / W + (int)(rnd() % 64) - 32);
      p[1] = (uint8_t)(y * 255 / H + (int)(rnd() % 64) - 32);
      p[2] = (uint8_t)(rnd() % 256);
      p[3] = 7;
    }
  int ow, oh;
  rc_fit_dims(W, H, 960, &ow, &oh);
  CHECK(ow == 960 && oh == 540);
  uint8_t* rgb = (uint8_t*)malloc((size_t)ow * oh * 3);
  CHECK(rc_downscale(img, W, H, W * 4, 4, ow, oh, rgb) == RCOMP_OK);
  uint8_t* jpg = NULL;
  size_t len = 0;
  int jw = 0, jh = 0;
  CHECK(rc_jpeg_fit(rgb, ow, oh, 120 * 1024, &jpg, &len, &jw, &jh) == RCOMP_OK);
  CHECK(jpg && len <= 120 * 1024 && len > 4);
  CHECK(jw <= 960 && jh <= 960 && (jw > jh ? jw : jh) >= 240);
  CHECK(jpg && jpg[0] == 0xFF && jpg[1] == 0xD8);
  free(jpg);
  free(rgb);
  free(img);

  /* Solid colour survives the box filter; alpha is dropped. */
  uint8_t px[4 * 4 * 4];
  for (int i = 0; i < 16; i++) { px[i * 4] = 200; px[i * 4 + 1] = 100; px[i * 4 + 2] = 50; px[i * 4 + 3] = 0; }
  uint8_t out[2 * 2 * 3];
  CHECK(rc_downscale(px, 4, 4, 16, 4, 2, 2, out) == RCOMP_OK);
  CHECK(out[0] == 200 && out[1] == 100 && out[2] == 50 && out[11] == 50);

  /* Bottom-up input (negative stride) gives a flipped image. */
  uint8_t two[2 * 1 * 4 * 2]; /* 2x2, row 0 in memory is the bottom row */
  memset(two, 0, sizeof(two));
  two[0] = 255; two[4] = 255;   /* bottom row red */
  two[8 + 2] = 255; two[12 + 2] = 255; /* top row blue */
  uint8_t o2[2 * 2 * 3];
  CHECK(rc_downscale(two, 2, 2, -8, 4, 2, 2, o2) == RCOMP_OK);
  CHECK(o2[2] == 255 && o2[0] == 0);   /* top is blue */
  CHECK(o2[6] == 255 && o2[8] == 0);   /* bottom is red */
  uint8_t o3[2 * 2 * 3];
  CHECK(rc_downscale(two, 2, 2, 8, 4, 2, 2, o3) == RCOMP_OK);
  CHECK(o3[0] == 255);                 /* top-down: first memory row is the top */
}

static void test_ui_layer(void) {
  /* A transparent pixel does not darken its opaque neighbour. */
  uint8_t px[2 * 1 * 4] = {255, 0, 0, 255, 0, 0, 0, 0};
  uint8_t o[4];
  CHECK(rc_downscale_rgba(px, 2, 1, 8, 1, 1, o) == RCOMP_OK);
  CHECK(o[0] == 255 && o[1] == 0 && o[3] >= 127 && o[3] <= 128);
  uint8_t clear[4 * 4] = {0};
  CHECK(rc_downscale_rgba(clear, 2, 2, 8, 1, 1, o) == RCOMP_OK);
  CHECK(o[0] == 0 && o[3] == 0);

  uint8_t* png = NULL;
  size_t len = 0;
  CHECK(rc_png_encode(px, 2, 1, &png, &len) == RCOMP_OK);
  CHECK(len > 24 && png[0] == 0x89 && png[1] == 'P' && png[12] == 'I' && png[19] == 2 && png[23] == 1);
  CHECK(png[25] == 6); /* colour type RGBA */
  free(png);
}

static void test_qr(void) {
  uint8_t mod[64 * 64];
  int size = 0;
  CHECK(rcomp_qr_encode("https://companion.example.com/pair?code=ABCD1234", mod, 64, &size) == RCOMP_OK);
  CHECK(size >= 21 && size <= 64 && (size - 17) % 4 == 0);
  /* Finder pattern: top-left 7x7 ring is dark, inner ring light. */
  CHECK(mod[0] == 1 && mod[6] == 1 && mod[6 * size] == 1 && mod[size + 1] == 0 && mod[2 * size + 2] == 1);
  CHECK(rcomp_qr_encode("https://companion.example.com/pair?code=ABCD1234", mod, 21, &size) == RCOMP_ERR_LIMIT);
  CHECK(size > 21);
}

static void test_state_diff(void) {
  rcomp_transport tp = {null_post, NULL, NULL};
  rcomp_config c;
  memset(&c, 0, sizeof(c));
  c.struct_size = sizeof(c);
  c.server_url = "http://127.0.0.1:1";
  c.game_id = "testgame";
  c.transport = &tp;
  CHECK(rcomp_init(&c) == RCOMP_OK);
  CHECK(rcomp_init(&c) == RCOMP_ERR_STATE);
  CHECK(rcomp_set_stat_i64("Bad Id", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_define_stat("kills", "Kills", "count", NULL, 0) == RCOMP_OK);
  CHECK(rcomp_define_milestone("m1", "First", "desc \"q\"", "story", 0, 0, 1) == RCOMP_OK);
  CHECK(rcomp_set_stat_i64("kills", 3) == RCOMP_OK);
  CHECK(rcomp_set_stat_f64("ratio", 0.25) == RCOMP_OK);
  CHECK(rcomp_set_milestone("m1", 1, 0) == RCOMP_OK);
  CHECK(rcomp_set_achievement("12", 1, 1764400000) == RCOMP_OK);
  CHECK(rcomp_set_location(NULL, 1, 2, "Somewhere") == RCOMP_OK);

  rc_buf b;
  rc_buf_init(&b);
  CHECK(rc__build_sync(1, &b) == RCOMP_OK);
  rj* j = rj_parse(b.p, b.len);
  CHECK(j && rj_bool(j, "full", 0) == 1);
  const rj* defs = rj_get(j, "definitions");
  CHECK(defs && rj_get(defs, "stats") && rj_get(defs, "stats")->n == 1);
  const rj* st = rj_get(j, "state");
  CHECK(rj_get(rj_get(st, "stats"), "kills") && rj_get(st, "stats")->n == 2);
  CHECK(rj_int(rj_get(rj_get(st, "achievements"), "12"), "at", 0) == 1764400000);
  CHECK(strcmp(rj_str(rj_get(st, "location"), "map_id", "x"), "") == 0);
  CHECK(rj_bool(rj_get(st, "session"), "playing", 0) == 1);
  rj_free(j);
  rc_buf_free(&b);

  /* Nothing changed: the delta state is empty and has no definitions. */
  rc_buf_init(&b);
  CHECK(rc__build_sync(0, &b) == RCOMP_OK);
  j = rj_parse(b.p, b.len);
  CHECK(j && rj_bool(j, "full", 1) == 0 && rj_get(j, "definitions") == NULL);
  CHECK(rj_get(j, "state") && rj_get(j, "state")->n == 0);
  rj_free(j);
  rc_buf_free(&b);

  /* A heading goes out with the location, a non finite one is refused, and
     the plain setter drops it again. */
  CHECK(rcomp_set_location_heading("m", 1, 2, NAN, "Here") == RCOMP_ERR_ARG);
  CHECK(rcomp_set_location_heading("m", 1, 2, 1.5, "Here") == RCOMP_OK);
  rc_buf_init(&b);
  CHECK(rc__build_sync(0, &b) == RCOMP_OK);
  j = rj_parse(b.p, b.len);
  CHECK(j && rj_num(rj_get(rj_get(j, "state"), "location"), "heading", 0) == 1.5);
  rj_free(j);
  rc_buf_free(&b);
  CHECK(rcomp_set_location("m", 1, 2, "Here") == RCOMP_OK);
  rc_buf_init(&b);
  CHECK(rc__build_sync(0, &b) == RCOMP_OK);
  j = rj_parse(b.p, b.len);
  CHECK(j && rj_get(rj_get(j, "state"), "location") && rj_get(rj_get(rj_get(j, "state"), "location"), "heading") == NULL);
  rj_free(j);
  rc_buf_free(&b);

  /* One stat changes (and a same-value set is not a change). */
  rcomp_set_stat_i64("kills", 4);
  rcomp_set_milestone("m1", 1, 0);
  rcomp_set_stat_f64("ratio", 0.25);
  rc_buf_init(&b);
  CHECK(rc__build_sync(0, &b) == RCOMP_OK);
  j = rj_parse(b.p, b.len);
  st = rj_get(j, "state");
  CHECK(st && st->n == 1 && rj_get(st, "stats") && rj_get(st, "stats")->n == 1);
  CHECK(rj_int(rj_get(st, "stats"), "kills", 0) == 4);
  rj_free(j);
  rc_buf_free(&b);

  CHECK(rcomp_add_stat_i64("kills", 2) == RCOMP_OK);
  rc_buf_init(&b);
  rc__build_sync(0, &b);
  CHECK(strstr(b.p, "\"kills\":6") != NULL);
  rc_buf_free(&b);

  /* Inventory: sorted, sent once, an identical set is not a change, clear sends null. */
  {
    rcomp_item items[3] = {{"281", 2}, {"1", 1}, {"7", 0}};
    const char* slots[4] = {"1", "162", "0", ""};
    rcomp_holder ho[1] = {{"1", slots, 4}};
    rcomp_item bad[1] = {{"Bad Id", 1}};
    CHECK(rcomp_set_inventory(bad, 1, NULL, 0) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_inventory(NULL, 2049, NULL, 0) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_inventory(items, 3, ho, 1) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"inventory\":{\"items\":{\"1\":1,\"281\":2},\"worn\":{\"1\":[\"1\",\"162\",\"0\",\"\"]}}") != NULL);
    rc_buf_free(&b);
    items[0].id = "1";
    items[1].id = "281";
    items[0].count = 1;
    items[1].count = 2;
    CHECK(rcomp_set_inventory(items, 3, ho, 1) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    j = rj_parse(b.p, b.len);
    CHECK(j && rj_get(j, "state") && rj_get(j, "state")->n == 0);
    rj_free(j);
    rc_buf_free(&b);
    items[0].count = 3;
    CHECK(rcomp_set_inventory(items, 3, ho, 1) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"items\":{\"1\":3,\"281\":2}") != NULL);
    rc_buf_free(&b);
    CHECK(rcomp_clear_inventory() == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"inventory\":null") != NULL);
    rc_buf_free(&b);
  }

  /* Album: bad input, quantised compare, order kept, clear sends null. */
  {
    rcomp_album_field f2[2] = {{"quality", 0.5}, {"fade", 0.801}};
    rcomp_album_field f1[2] = {{"quality", 0.123}, {"rank", 1234.5}};
    rcomp_album_entry a[2] = {{"p2", 1764400000, f2, 2}, {"p1", 0, f1, 2}};
    rcomp_album_entry dup[2] = {{"p1", 0, NULL, 0}, {"p1", 0, NULL, 0}};
    rcomp_album_entry bad[1] = {{"Bad Key", 0, NULL, 0}};
    rcomp_album_field twice[2] = {{"x", 1}, {"x", 2}};
    rcomp_album_field badf[1] = {{"Bad Field", 1}};
    rcomp_album_field nan1[1] = {{"x", NAN}};
    rcomp_album_entry e1[1] = {{"p1", 0, twice, 2}};
    CHECK(rcomp_set_album(bad, 1) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_album(dup, 2) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_album(NULL, 65) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_album(e1, 1) == RCOMP_ERR_ARG);
    e1[0].fields = badf;
    e1[0].field_count = 1;
    CHECK(rcomp_set_album(e1, 1) == RCOMP_ERR_ARG);
    e1[0].fields = nan1;
    CHECK(rcomp_set_album(e1, 1) == RCOMP_ERR_ARG);
    e1[0].fields = NULL;
    CHECK(rcomp_set_album(e1, 1) == RCOMP_ERR_ARG);
    e1[0].field_count = 17;
    CHECK(rcomp_set_album(e1, 1) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_album(a, 2) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"album\":[{\"key\":\"p2\",\"taken_at\":1764400000,\"fields\":{\"quality\":0.5,\"fade\":0.8}},"
                      "{\"key\":\"p1\",\"taken_at\":0,\"fields\":{\"quality\":0.12,\"rank\":1234.5}}]") != NULL);
    rc_buf_free(&b);
    f2[1].value = 0.804; /* same hundredth */
    f1[0].value = 0.119;
    CHECK(rcomp_set_album(a, 2) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    j = rj_parse(b.p, b.len);
    CHECK(j && rj_get(j, "state") && rj_get(j, "state")->n == 0);
    rj_free(j);
    rc_buf_free(&b);
    f2[1].value = 0.79;
    CHECK(rcomp_set_album(a, 2) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"fade\":0.79") != NULL);
    rc_buf_free(&b);
    CHECK(rcomp_set_album(NULL, 0) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"album\":[]") != NULL);
    rc_buf_free(&b);
    CHECK(rcomp_clear_album() == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"album\":null") != NULL);
    rc_buf_free(&b);
    /* unpaired: nothing is wanted and nothing is queued */
    uint8_t px[4] = {1, 2, 3, 255};
    CHECK(rcomp_album_wants_image("p1") == 0);
    CHECK(rcomp_submit_album_image_rgba("p1", px, 1, 1, 4) == RCOMP_ERR_STATE);
  }

  /* SHA-256, at the lengths where the padding changes (values from Python's hashlib). */
  {
    char hex[65];
    uint8_t a[128];
    memset(a, 'a', sizeof(a));
    static const struct { size_t n; const char* h; } T[] = {
        
        {0, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"},
        {3, "9834876dcfb05cb167a5c24953eba58c4ac89b1adf57f28f2f9d09af107ee8f0"},
        {55, "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"},
        {56, "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"},
        {63, "7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34"},
        {64, "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"},
        {65, "635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0"},
        {120, "2f3d335432c70b580af0e8e1b3674a7c020d683aa5f73aaaedfdc55af904c21c"},
        {128, "6836cf13bac400e9105071cd6af47084dfacad4e5e302c94bfed24e013afb73e"},};
    for (size_t i = 0; i < sizeof(T) / sizeof(T[0]); i++) {
      rc_sha256_hex(a, T[i].n, hex);
      CHECK(strcmp(hex, T[i].h) == 0);
    }
  }

  /* Blobs: base64 in syncs, unchanged bytes are no change, limits, clear sends null. */
  {
    static uint8_t big[128 * 1024];
    const uint8_t save[5] = {'h', 'e', 'l', 'l', 'o'};
    CHECK(rcomp_set_blob("Bad", save, 5) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_blob("save", NULL, 5) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_blob("save", big, sizeof big + 1) == RCOMP_ERR_LIMIT);
    CHECK(rcomp_set_blob("save", save, 5) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"blobs\":{\"save\":\"aGVsbG8=\"}") != NULL);
    rc_buf_free(&b);
    CHECK(rcomp_set_blob("save", save, 5) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "blobs") == NULL);
    rc_buf_free(&b);
    CHECK(rcomp_set_blob("mac", save, 3) == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"blobs\":{\"mac\":\"aGVs\"}") != NULL);
    rc_buf_free(&b);
    rc_buf_init(&b); /* a full sync sends them all */
    CHECK(rc__build_sync(1, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"save\":\"aGVsbG8=\"") != NULL && strstr(b.p, "\"mac\":\"aGVs\"") != NULL);
    rc_buf_free(&b);
    /* Only what changed, for a server that says it takes that; a full sync has it whole. */
    {
      static uint8_t part[1000];
      const char* whole = "\"part\":\"";
      const char* hash = "\"part\":{\"from\":\"541b3e9daa09b20b\",\"patch\":[10,\"BwAACQ==\",999,\"AQ==\"]}";
      CHECK(rcomp_set_blob("part", part, sizeof part) == RCOMP_OK);
      rc_buf_init(&b);
      CHECK(rc__build_sync(0, &b) == RCOMP_OK);
      CHECK(strstr(b.p, whole) != NULL);
      rc_buf_free(&b);
      for (int i = 0; i < 4; i++) {
        /* 0: the server has not said so; 1: a patch; 2: most of it changed; 3: a full sync */
        if (i == 1) rc__relay_reply("{\"blob_patch\":true}");
        memset(part, i == 2 ? 5 : 0, sizeof part);
        if (i != 1) part[0] = (uint8_t)(i == 0 ? 1 : 2);
        if (i == 1) {
          CHECK(rcomp_set_blob("part", part, sizeof part) == RCOMP_OK);
          rc_buf_init(&b);
          CHECK(rc__build_sync(1, &b) == RCOMP_OK); /* zeros again: what `from` names */
          rc_buf_free(&b);
          part[10] = 7;
          part[13] = 9;
          part[999] = 1;
        }
        CHECK(rcomp_set_blob("part", part, sizeof part) == RCOMP_OK);
        rc_buf_init(&b);
        CHECK(rc__build_sync(i == 3, &b) == RCOMP_OK);
        CHECK(strstr(b.p, i == 1 ? hash : whole) != NULL);
        rc_buf_free(&b);
      }
      CHECK(rcomp_clear_blob("part") == RCOMP_OK);
      rc_buf_init(&b);
      CHECK(rc__build_sync(0, &b) == RCOMP_OK);
      rc_buf_free(&b);
      rc__relay_reply("{\"relay\":{}}");
    }
    CHECK(rcomp_set_blob("other", big, sizeof big) == RCOMP_ERR_LIMIT); /* 128 KiB together */
    CHECK(rcomp_clear_blob("mac") == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"blobs\":{\"mac\":null}") != NULL);
    rc_buf_free(&b);

    /* The server's time: the quickest call's, until one cannot agree with it. */
    {
      const struct { const char* json; int rtt; int64_t is; } calls[] = {
        {"{\"now\":1800000000300}", 400, 1800000000100}, /* the first */
        {"{\"now\":1800000000050}", 100, 1800000000000}, /* quicker */
        {"{\"now\":1800000000600}", 800, 1800000000000}, /* slower, and may be as the last */
        {"{\"now\":1800000060100}", 200, 1800000060000}, /* a minute on: a clock moved */
      };
      int64_t t = 0, at = rc_mono_ms();
      CHECK(rcomp_server_time_ms(&t) == RCOMP_ERR_STATE);
      rc__clock_reply("{}", at, 100);
      rc__clock_reply("{\"now\":1800000000000}", at, 9000);
      CHECK(rcomp_server_time_ms(&t) == RCOMP_ERR_STATE);
      for (int i = 0; i < 4; i++) {
        rc__clock_reply(calls[i].json, at, calls[i].rtt);
        CHECK(rcomp_server_time_ms(&t) == RCOMP_OK);
        t -= rc_mono_ms() - at;
        CHECK(t >= calls[i].is - 20 && t <= calls[i].is + 20);
      }
    }

    /* Relayed: apart from the blobs, sharing their names and limits, and sent
       again once a reply shows the server no longer has it. */
    CHECK(rcomp_set_relay("save", save, 5) == RCOMP_ERR_ARG);
    CHECK(rcomp_clear_relay("save") == RCOMP_ERR_ARG);
    CHECK(rcomp_set_relay("mods", save, 5) == RCOMP_OK);
    CHECK(rcomp_set_blob("mods", save, 5) == RCOMP_ERR_ARG);
    CHECK(rcomp_set_relay("more", big, sizeof big) == RCOMP_ERR_LIMIT);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"relay\":{\"mods\":\"2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824\"}") != NULL && strstr(b.p, "blobs") == NULL);
    rc_buf_free(&b);
    const char* replies[] = {"{}", "{\"relay\":{\"mods\":\"held\"}}", "{\"relay\":{}}"};
    for (int i = 0; i < 3; i++) {
      rc__relay_reply(replies[i]);
      rc_buf_init(&b);
      CHECK(rc__build_sync(0, &b) == RCOMP_OK);
      CHECK((strstr(b.p, "\"relay\"") != NULL) == (i == 2));
      rc_buf_free(&b);
    }
    CHECK(rcomp_clear_relay("mods") == RCOMP_OK);
    rc_buf_init(&b);
    CHECK(rc__build_sync(0, &b) == RCOMP_OK);
    CHECK(strstr(b.p, "\"relay\":{\"mods\":null}") != NULL);
    rc_buf_free(&b);
  }

  rcomp_shutdown();
  CHECK(rcomp_set_stat_i64("kills", 1) == RCOMP_ERR_STATE);
}

static void test_breakdown(void) {
  rcomp_transport tp = {null_post, NULL, NULL};
  rcomp_config c;
  memset(&c, 0, sizeof(c));
  c.struct_size = sizeof(c);
  c.server_url = "http://127.0.0.1:1";
  c.game_id = "testgame";
  c.transport = &tp;
  CHECK(rcomp_set_stat_breakdown("area_time", "a", 1) == RCOMP_ERR_STATE); /* before init */
  CHECK(rcomp_init(&c) == RCOMP_OK);

  /* validation */
  CHECK(rcomp_set_stat_breakdown("Bad Id", "a", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", NULL, 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", "", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", "Bad Key", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", "a/b/c", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", "/b", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", "a/", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("area_time", "A/b", 1) == RCOMP_ERR_ARG);

  CHECK(rcomp_set_stat_breakdown("area_time", "harbor_village", 10) == RCOMP_OK);
  CHECK(rcomp_set_stat_breakdown("area_time", "replay/harbor", 2.5) == RCOMP_OK);
  CHECK(rcomp_set_stat_breakdown("area_time", "first/harbor_village", 7) == RCOMP_OK);
  CHECK(rcomp_set_stat_i64("kills", 1) == RCOMP_OK);

  /* a stat is scalar or breakdown, never both */
  CHECK(rcomp_set_stat_i64("area_time", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_f64("area_time", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_add_stat_i64("area_time", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_set_stat_breakdown("kills", "a", 1) == RCOMP_ERR_ARG);
  CHECK(rcomp_add_stat_breakdown("kills", "a", 1) == RCOMP_ERR_ARG);

  rc_buf b;
  rc_buf_init(&b);
  CHECK(rc__build_sync(1, &b) == RCOMP_OK);
  rj* j = rj_parse(b.p, b.len);
  const rj* bd = rj_get(rj_get(rj_get(j, "state"), "stats"), "area_time");
  CHECK(bd && bd->t == RJ_OBJ && bd->n == 3);
  CHECK(rj_num(bd, "harbor_village", 0) == 10 && rj_num(bd, "replay/harbor", 0) == 2.5);
  CHECK(rj_num(bd, "first/harbor_village", 0) == 7);
  CHECK(rj_int(j, "tz_offset_min", 9999) != 9999);
  rj_free(j);
  rc_buf_free(&b);

  /* delta: only the changed keys */
  CHECK(rcomp_add_stat_breakdown("area_time", "harbor_village", 5) == RCOMP_OK);
  CHECK(rcomp_set_stat_breakdown("area_time", "first/harbor_village", 7) == RCOMP_OK); /* same value */
  CHECK(rcomp_add_stat_breakdown("area_time", "new_area", 1.5) == RCOMP_OK);
  rc_buf_init(&b);
  CHECK(rc__build_sync(0, &b) == RCOMP_OK);
  j = rj_parse(b.p, b.len);
  bd = rj_get(rj_get(rj_get(j, "state"), "stats"), "area_time");
  CHECK(bd && bd->n == 2 && rj_num(bd, "harbor_village", 0) == 15 && rj_num(bd, "new_area", 0) == 1.5);
  CHECK(rj_get(bd, "replay/harbor") == NULL);
  rj_free(j);
  rc_buf_free(&b);

  /* nothing changed: the stat is not sent */
  rc_buf_init(&b);
  CHECK(rc__build_sync(0, &b) == RCOMP_OK);
  j = rj_parse(b.p, b.len);
  CHECK(j && rj_get(j, "state")->n == 0);
  rj_free(j);
  rc_buf_free(&b);

  /* key cap */
  char key[32];
  for (int i = 0; i < 1000 - 4; i++) {
    snprintf(key, sizeof(key), "k%d", i);
    if (rcomp_set_stat_breakdown("area_time", key, i) != RCOMP_OK) {
      CHECK(0 && "cap reached too early");
      break;
    }
  }
  CHECK(rcomp_set_stat_breakdown("area_time", "one_too_many", 1) == RCOMP_ERR_LIMIT);
  CHECK(rcomp_add_stat_breakdown("area_time", "one_too_many", 1) == RCOMP_ERR_LIMIT);
  CHECK(rcomp_set_stat_breakdown("area_time", "k0", 99) == RCOMP_OK); /* existing keys still update */
  rcomp_shutdown();

  /* the offset follows the process time zone, minutes east of UTC */
  CHECK(setenv("TZ", "UTC-5:30", 1) == 0);
  tzset();
  CHECK(rc_tz_offset_min() == 330);
  CHECK(setenv("TZ", "EST5EDT", 1) == 0);
  tzset();
  CHECK(rc_tz_offset_min() == -300 || rc_tz_offset_min() == -240); /* DST dependent */
  CHECK(setenv("TZ", "UTC0", 1) == 0);
  tzset();
  CHECK(rc_tz_offset_min() == 0);
}

static void test_dump(void) {
  const char* src = "{\"a\":[1,-2,3.5,true,null,\"x\\ny\"],\"b\":{\"c\":\"d\"},\"e\":{}}";
  rj* j = rj_parse(src, strlen(src));
  rc_buf b;
  rc_buf_init(&b);
  rj_dump(j, &b);
  CHECK(strcmp(rc_buf_cstr(&b), src) == 0);
  rc_buf_free(&b);
  rj_free(j);
}

static void test_spool(void) {
  char dir[] = "/tmp/rcomp_spool_XXXXXX";
  CHECK(mkdtemp(dir) != NULL);
  uint8_t jpg[300];
  for (int i = 0; i < 300; i++) jpg[i] = (uint8_t)i; /* includes '\n' bytes */
  rc_shot s;
  memset(&s, 0, sizeof(s));
  s.kind = RCOMP_SHOT_AUTO;
  snprintf(s.trigger, sizeof(s.trigger), "achievement:12");
  snprintf(s.caption, sizeof(s.caption), "Unlocked: \"Prelude\"\n");
  snprintf(s.variant, sizeof(s.variant), "no_ui");
  s.taken_at = 1764400000;
  s.w = 960;
  s.h = 540;
  s.jpg = jpg;
  s.jpg_len = sizeof(jpg);
  char path[400];
  for (unsigned i = 0; i < 6; i++) {
    s.taken_at = 1764400000 + i;
    CHECK(rc_spool_write(dir, &s, i, path, sizeof(path)) == 0);
  }
  rc_shot loaded[RC_SPOOL_MAX];
  char paths[RC_SPOOL_MAX][400];
  int n = rc_spool_load(dir, loaded, paths);
  CHECK(n == RC_SPOOL_MAX);
  CHECK(loaded[0].taken_at == 1764400002 && loaded[3].taken_at == 1764400005);
  CHECK(loaded[0].kind == RCOMP_SHOT_AUTO && strcmp(loaded[0].trigger, "achievement:12") == 0);
  CHECK(strcmp(loaded[0].caption, "Unlocked: \"Prelude\"\n") == 0);
  CHECK(strcmp(loaded[0].variant, "no_ui") == 0);
  CHECK(loaded[0].w == 960 && loaded[0].h == 540);
  CHECK(loaded[0].jpg_len == 300 && memcmp(loaded[0].jpg, jpg, 300) == 0);
  CHECK(loaded[0].ui_png == NULL && loaded[0].ui_png_len == 0);
  for (int i = 0; i < n; i++) {
    free(loaded[i].jpg);
    rc_file_remove(paths[i]);
  }

  /* Both layers travel in one file and go together. */
  uint8_t ui[50];
  for (int i = 0; i < 50; i++) ui[i] = (uint8_t)(i * 7);
  s.ui_png = ui;
  s.ui_png_len = sizeof(ui);
  CHECK(rc_spool_write(dir, &s, 9, path, sizeof(path)) == 0);
  n = rc_spool_load(dir, loaded, paths);
  CHECK(n == 1);
  CHECK(loaded[0].jpg_len == 300 && memcmp(loaded[0].jpg, jpg, 300) == 0);
  CHECK(loaded[0].ui_png_len == 50 && memcmp(loaded[0].ui_png, ui, 50) == 0);
  for (int i = 0; i < n; i++) {
    free(loaded[i].jpg);
    free(loaded[i].ui_png);
    rc_file_remove(paths[i]);
  }
  rmdir(dir);
}

int main(void) {
  test_json();
  test_base64();
  test_image();
  test_ui_layer();
  test_qr();
  test_state_diff();
  test_breakdown();
  test_dump();
  test_spool();
  return FINISH();
}
