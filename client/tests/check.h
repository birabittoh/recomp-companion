#ifndef RCOMP_TEST_CHECK_H
#define RCOMP_TEST_CHECK_H
#include <stdio.h>
#include <stdlib.h>

static int g_failures = 0;
#define CHECK(cond)                                                    \
  do {                                                                 \
    if (!(cond)) {                                                     \
      fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
      g_failures++;                                                    \
    }                                                                  \
  } while (0)
#define FINISH() (g_failures ? (fprintf(stderr, "%d failure(s)\n", g_failures), 1) : (puts("ok"), 0))
#endif
