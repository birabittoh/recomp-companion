#include <curl/curl.h>
#include <stdlib.h>

#include "internal.h"


static size_t on_write(char* p, size_t sz, size_t n, void* user) {
  rc_buf_append((rc_buf*)user, p, sz * n);
  return ((rc_buf*)user)->oom ? 0 : sz * n;
}

int rc_builtin_post(void* user, const char* url, const char* body, size_t len, char** out_body, size_t* out_len) {
  (void)user;
  static volatile int inited = 0;
  if (!inited) { /* only the worker thread posts, so this is not racy in practice */
    curl_global_init(CURL_GLOBAL_DEFAULT);
    inited = 1;
  }
  CURL* c = curl_easy_init();
  if (!c) return 0;
  rc_buf resp;
  rc_buf_init(&resp);
  struct curl_slist* hdr = curl_slist_append(NULL, "Content-Type: application/json");
  long status = 0;
  int ms = rc_builtin_timeout_ms();
  curl_easy_setopt(c, CURLOPT_URL, url);
  curl_easy_setopt(c, CURLOPT_POST, 1L);
  curl_easy_setopt(c, CURLOPT_POSTFIELDS, body);
  curl_easy_setopt(c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)len);
  curl_easy_setopt(c, CURLOPT_HTTPHEADER, hdr);
  curl_easy_setopt(c, CURLOPT_TIMEOUT_MS, (long)ms);
  curl_easy_setopt(c, CURLOPT_CONNECTTIMEOUT_MS, (long)(ms > 10000 ? 10000 : ms));
  curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(c, CURLOPT_USERAGENT, "rcomp/" RCOMP_VERSION_STRING);
  curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, on_write);
  curl_easy_setopt(c, CURLOPT_WRITEDATA, &resp);
  CURLcode rc = curl_easy_perform(c);
  if (rc == CURLE_OK) curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status);
  curl_slist_free_all(hdr);
  curl_easy_cleanup(c);
  if (rc != CURLE_OK) {
    rc_buf_free(&resp);
    return 0;
  }
  *out_body = resp.p; /* may be NULL for an empty body */
  *out_len = resp.len;
  return (int)status;
}

void rc_builtin_free(void* user, char* body) {
  (void)user;
  free(body);
}
