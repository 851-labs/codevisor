#pragma once
#include <windows.h>

static BOOL CALLBACK start_curl(PINIT_ONCE once, PVOID parameter, PVOID *context) {
  return curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK;
}

static void ensure_curl(void) {
  static INIT_ONCE started = INIT_ONCE_STATIC_INIT;
  InitOnceExecuteOnce(&started, start_curl, NULL, NULL);
}

// Schannel uses the Windows trust store by default.
void codevisor_https_trust_authorities(CURL *easy) { (void)easy; }
