#include "authorities.h"

#ifdef __APPLE__

void codevisor_https_trust_authorities(CURL *easy) { (void)easy; }

#else
#include <limits.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static const char *const SYSTEM_LISTS[] = {
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/ca-bundle.pem",
    "/etc/ssl/cert.pem",
};
enum { SYSTEM_LIST_COUNT = sizeof SYSTEM_LISTS / sizeof SYSTEM_LISTS[0] };

static pthread_once_t looked = PTHREAD_ONCE_INIT;
static char chosen[PATH_MAX];

static bool choose(const char *list) {
  if (list == NULL || strlen(list) >= sizeof chosen || access(list, R_OK) != 0) return false;
  strcpy(chosen, list);
  return true;
}

static void leave_folder(char *path) {
  char *last = strrchr(path, '/');
  if (last != NULL) *last = 0;
}

static void choose_bundled(void) {
  char program[PATH_MAX - sizeof "/certificates.pem"];
  ssize_t length = readlink("/proc/self/exe", program, sizeof program - 1);
  if (length <= 0) return;
  program[length] = 0;
  leave_folder(program);
  leave_folder(program);
  char list[PATH_MAX];
  snprintf(list, sizeof list, "%s/certificates.pem", program);
  choose(list);
}

static void look(void) {
  if (choose(getenv("SSL_CERT_FILE"))) return;
  for (size_t index = 0; index < SYSTEM_LIST_COUNT; index += 1) {
    if (choose(SYSTEM_LISTS[index])) return;
  }
  choose_bundled();
}

void codevisor_https_trust_authorities(CURL *easy) {
  pthread_once(&looked, look);
  if (chosen[0] != 0) curl_easy_setopt(easy, CURLOPT_CAINFO, chosen);
}
#endif
