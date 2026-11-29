#include <stdlib.h>
#include <string.h>

#include "internal.h"
#include "platform.h"

#include <winhttp.h>
#ifdef _MSC_VER
#pragma comment(lib, "winhttp.lib")
#endif


int rc_builtin_post(void* user, const char* url, const char* body, size_t len, char** out_body, size_t* out_len) {
  (void)user;
  int status = 0;
  int n = MultiByteToWideChar(CP_UTF8, 0, url, -1, NULL, 0);
  wchar_t* wurl = n > 0 ? (wchar_t*)malloc((size_t)n * sizeof(wchar_t)) : NULL;
  if (!wurl) return 0;
  MultiByteToWideChar(CP_UTF8, 0, url, -1, wurl, n);

  wchar_t host[256], path[2048];
  URL_COMPONENTS uc;
  memset(&uc, 0, sizeof(uc));
  uc.dwStructSize = sizeof(uc);
  uc.lpszHostName = host;
  uc.dwHostNameLength = 256;
  uc.lpszUrlPath = path;
  uc.dwUrlPathLength = 2048;
  HINTERNET ses = NULL, con = NULL, req = NULL;
  rc_buf resp;
  rc_buf_init(&resp);
  int ms = rc_builtin_timeout_ms();

  if (!WinHttpCrackUrl(wurl, 0, 0, &uc)) goto out;
  ses = WinHttpOpen(L"rcomp/1", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME,
                    WINHTTP_NO_PROXY_BYPASS, 0);
  if (!ses) goto out;
  WinHttpSetTimeouts(ses, ms, ms > 10000 ? 10000 : ms, ms, ms);
  con = WinHttpConnect(ses, host, uc.nPort, 0);
  if (!con) goto out;
  req = WinHttpOpenRequest(con, L"POST", path, NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
                           uc.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0);
  if (!req) goto out;
  if (!WinHttpSendRequest(req, L"Content-Type: application/json\r\n", (DWORD)-1, (LPVOID)body, (DWORD)len,
                          (DWORD)len, 0) ||
      !WinHttpReceiveResponse(req, NULL))
    goto out;
  {
    DWORD code = 0, sz = sizeof(code);
    if (!WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                             WINHTTP_HEADER_NAME_BY_INDEX, &code, &sz, WINHTTP_NO_HEADER_INDEX))
      goto out;
    for (;;) {
      char chunk[4096];
      DWORD got = 0;
      if (!WinHttpReadData(req, chunk, sizeof(chunk), &got)) goto out;
      if (!got) break;
      rc_buf_append(&resp, chunk, got);
      if (resp.oom) goto out;
    }
    *out_body = resp.p;
    *out_len = resp.len;
    resp.p = NULL;
    status = (int)code;
  }
out:
  rc_buf_free(&resp);
  if (req) WinHttpCloseHandle(req);
  if (con) WinHttpCloseHandle(con);
  if (ses) WinHttpCloseHandle(ses);
  free(wurl);
  return status;
}

void rc_builtin_free(void* user, char* body) {
  (void)user;
  free(body);
}
