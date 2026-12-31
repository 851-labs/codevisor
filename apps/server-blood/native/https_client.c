#include "authorities.h"
#ifdef _WIN32
#include "windows/curl_once.h"
void codevisor_https_trust_authorities(CURL *easy) { (void)easy; }
#else
#include <pthread.h>
#endif
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { MOST_REDIRECTS = 20, STREAM_POLL_MS = 60000, ADVANCE_POLL_MS = 200 };

typedef struct {
  CURL *easy;
  CURLM *multi;
  CURLcode outcome;
  atomic_bool is_cancelled;
  bool is_local;
  bool is_web;
  bool stays_put;
  bool is_finished;
  char *certificate;
  struct curl_slist *headers;
  struct curl_slist *through;
  uint8_t *body;
  size_t length;
  size_t capacity;
  size_t limit;
  char problem[CURL_ERROR_SIZE];
} exchange;

#ifndef _WIN32
static pthread_once_t started = PTHREAD_ONCE_INIT;

static void start_curl(void) { curl_global_init(CURL_GLOBAL_DEFAULT); }

static void ensure_curl(void) { pthread_once(&started, start_curl); }
#endif

static exchange *exchange_of(uint64_t handle) { return (exchange *)(uintptr_t)handle; }

static char *text_of(const uint8_t *bytes, size_t length) {
  char *text = malloc(length + 1);
  if (text == NULL) return NULL;
  memcpy(text, bytes, length);
  text[length] = 0;
  return text;
}

static size_t keep_body(char *bytes, size_t size, size_t count, void *context) {
  exchange *known = context;
  size_t added = size * count;
  if (added > known->limit - known->length) return 0;
  if (known->length + added > known->capacity) {
    size_t capacity = (known->length + added) * 2;
    uint8_t *grown = realloc(known->body, capacity);
    if (grown == NULL) return 0;
    known->body = grown;
    known->capacity = capacity;
  }
  memcpy(known->body + known->length, bytes, added);
  known->length += added;
  return added;
}

uint64_t codevisor_https_open(uint64_t most_bytes) {
  ensure_curl();
  exchange *known = calloc(1, sizeof *known);
  if (known == NULL) return 0;
  known->easy = curl_easy_init();
  known->limit = most_bytes;
  if (known->easy != NULL) return (uint64_t)(uintptr_t)known;
  free(known);
  return 0;
}

int32_t codevisor_https_header(uint64_t handle, const uint8_t *line, size_t length) {
  exchange *known = exchange_of(handle);
  char *text = text_of(line, length);
  if (text == NULL) return CURLE_OUT_OF_MEMORY;
  struct curl_slist *longer = curl_slist_append(known->headers, text);
  free(text);
  if (longer == NULL) return CURLE_OUT_OF_MEMORY;
  known->headers = longer;
  return CURLE_OK;
}

void codevisor_https_stay_local(uint64_t handle) { exchange_of(handle)->is_local = true; }

void codevisor_https_allow_web(uint64_t handle) { exchange_of(handle)->is_web = true; }

void codevisor_https_stay_put(uint64_t handle) { exchange_of(handle)->stays_put = true; }

void codevisor_https_trust(uint64_t handle, const uint8_t *certificate, size_t length) {
  exchange *known = exchange_of(handle);
  free(known->certificate);
  known->certificate = text_of(certificate, length);
}

void codevisor_https_reach_through(uint64_t handle, const uint8_t *line, size_t length) {
  exchange *known = exchange_of(handle);
  char *text = text_of(line, length);
  if (text == NULL) return;
  known->through = curl_slist_append(known->through, text);
  free(text);
}

static size_t write_lines(const struct curl_slist *line, uint8_t *out, size_t capacity) {
  size_t used = 0;
  for (; line != NULL; line = line->next) {
    size_t length = strlen(line->data);
    if (used + length + 1 > capacity) break;
    memcpy(out + used, line->data, length);
    out[used + length] = '\n';
    used += length + 1;
  }
  return used;
}

uint64_t codevisor_https_certificate(const uint8_t *url, size_t url_length, uint64_t timeout_ms,
                                     uint8_t *out, size_t capacity) {
  ensure_curl();
  char *address = text_of(url, url_length);
  CURL *easy = curl_easy_init();
  struct curl_certinfo *chain = NULL;
  size_t used = 0;
  if (address != NULL && easy != NULL) {
    curl_easy_setopt(easy, CURLOPT_URL, address);
    curl_easy_setopt(easy, CURLOPT_PROTOCOLS_STR, "https");
    curl_easy_setopt(easy, CURLOPT_CONNECT_ONLY, 1L);
    curl_easy_setopt(easy, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(easy, CURLOPT_TIMEOUT_MS, (long)timeout_ms);
    curl_easy_setopt(easy, CURLOPT_SSL_VERIFYPEER, 0L);
    curl_easy_setopt(easy, CURLOPT_SSL_VERIFYHOST, 0L);
    curl_easy_setopt(easy, CURLOPT_CERTINFO, 1L);
    if (curl_easy_perform(easy) == CURLE_OK && curl_easy_getinfo(easy, CURLINFO_CERTINFO, &chain) == CURLE_OK &&
        chain != NULL && chain->num_of_certs > 0) {
      used = write_lines(chain->certinfo[0], out, capacity);
    }
  }
  curl_easy_cleanup(easy);
  free(address);
  return used;
}

static void trust_certificate(exchange *known) {
  if (known->through != NULL) curl_easy_setopt(known->easy, CURLOPT_CONNECT_TO, known->through);
  if (known->certificate == NULL) {
    codevisor_https_trust_authorities(known->easy);
    return;
  }
  struct curl_blob blob = {.data = known->certificate, .len = strlen(known->certificate), .flags = CURL_BLOB_COPY};
  curl_easy_setopt(known->easy, CURLOPT_CAINFO_BLOB, &blob);
}

static void allow_schemes(exchange *known) {
  const char *scheme = known->is_web ? "http,https" : known->is_local ? "http" : "https";
  curl_easy_setopt(known->easy, CURLOPT_PROTOCOLS_STR, scheme);
  curl_easy_setopt(known->easy, CURLOPT_REDIR_PROTOCOLS_STR, scheme);
  curl_easy_setopt(known->easy, CURLOPT_FOLLOWLOCATION, known->is_local || known->stays_put ? 0L : 1L);
  curl_easy_setopt(known->easy, CURLOPT_MAXREDIRS, (long)MOST_REDIRECTS);
  if (known->is_local) curl_easy_setopt(known->easy, CURLOPT_PROXY, "");
}

static CURLcode prepare(exchange *known, const uint8_t *url, size_t url_length,
                        const uint8_t *method, size_t method_length, const uint8_t *body,
                        size_t body_length, uint64_t timeout_ms) {
  char *address = text_of(url, url_length);
  char *verb = text_of(method, method_length);
  bool is_ready = address != NULL && verb != NULL;
  if (is_ready) {
    allow_schemes(known);
    trust_certificate(known);
    curl_easy_setopt(known->easy, CURLOPT_URL, address);
    curl_easy_setopt(known->easy, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(known->easy, CURLOPT_ACCEPT_ENCODING, "");
    curl_easy_setopt(known->easy, CURLOPT_TIMEOUT_MS, (long)timeout_ms);
    curl_easy_setopt(known->easy, CURLOPT_ERRORBUFFER, known->problem);
    curl_easy_setopt(known->easy, CURLOPT_HTTPHEADER, known->headers);
    curl_easy_setopt(known->easy, CURLOPT_WRITEFUNCTION, keep_body);
    curl_easy_setopt(known->easy, CURLOPT_WRITEDATA, known);
    if (body_length > 0) {
      curl_easy_setopt(known->easy, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)body_length);
      curl_easy_setopt(known->easy, CURLOPT_COPYPOSTFIELDS, body);
    }
    curl_easy_setopt(known->easy, CURLOPT_CUSTOMREQUEST, verb);
  }
  free(address);
  free(verb);
  return is_ready ? CURLE_OK : CURLE_OUT_OF_MEMORY;
}

int32_t codevisor_https_send(uint64_t handle, const uint8_t *url, size_t url_length,
                             const uint8_t *method, size_t method_length, const uint8_t *body,
                             size_t body_length, uint64_t timeout_ms) {
  exchange *known = exchange_of(handle);
  CURLcode outcome = prepare(known, url, url_length, method, method_length, body, body_length, timeout_ms);
  if (outcome == CURLE_OK) outcome = curl_easy_perform(known->easy);
  return (int32_t)outcome;
}

int32_t codevisor_https_begin(uint64_t handle, const uint8_t *url, size_t url_length,
                              const uint8_t *method, size_t method_length, const uint8_t *body,
                              size_t body_length, uint64_t timeout_ms) {
  exchange *known = exchange_of(handle);
  CURLcode outcome = prepare(known, url, url_length, method, method_length, body, body_length, timeout_ms);
  if (outcome != CURLE_OK) return (int32_t)outcome;
  known->multi = curl_multi_init();
  if (known->multi == NULL) return CURLE_OUT_OF_MEMORY;
  if (curl_multi_add_handle(known->multi, known->easy) != CURLM_OK) return CURLE_FAILED_INIT;
  return CURLE_OK;
}

static void note_outcome(exchange *known) {
  int waiting = 0;
  CURLMsg *message = curl_multi_info_read(known->multi, &waiting);
  known->outcome = message == NULL ? CURLE_RECV_ERROR : message->data.result;
}

static void move_forward(exchange *known, int patience_ms) {
  int running = 0;
  if (atomic_load(&known->is_cancelled)) {
    known->outcome = CURLE_ABORTED_BY_CALLBACK;
    known->is_finished = true;
    return;
  }
  CURLMcode code = curl_multi_perform(known->multi, &running);
  if (code != CURLM_OK || running == 0) {
    note_outcome(known);
    known->is_finished = true;
    return;
  }
  if (known->length == 0) curl_multi_poll(known->multi, NULL, 0, patience_ms, NULL);
}

uint64_t codevisor_https_read(uint64_t handle, uint8_t *out, size_t capacity) {
  exchange *known = exchange_of(handle);
  while (known->length == 0 && !known->is_finished) move_forward(known, STREAM_POLL_MS);
  if (atomic_load(&known->is_cancelled)) return 0;
  size_t taken = known->length < capacity ? known->length : capacity;
  if (taken == 0) return 0;
  memcpy(out, known->body, taken);
  known->length -= taken;
  memmove(known->body, known->body + taken, known->length);
  return taken;
}

int32_t codevisor_https_advance(uint64_t handle) {
  exchange *known = exchange_of(handle);
  if (known->length == 0 && !known->is_finished) move_forward(known, ADVANCE_POLL_MS);
  return known->length > 0 || known->is_finished;
}

int32_t codevisor_https_outcome(uint64_t handle) { return (int32_t)exchange_of(handle)->outcome; }

void codevisor_https_cancel(uint64_t handle) {
  exchange *known = exchange_of(handle);
  atomic_store(&known->is_cancelled, true);
  if (known->multi != NULL) curl_multi_wakeup(known->multi);
}

uint64_t codevisor_https_status(uint64_t handle) {
  long status = 0;
  curl_easy_getinfo(exchange_of(handle)->easy, CURLINFO_RESPONSE_CODE, &status);
  return status > 0 ? (uint64_t)status : 0;
}

uint64_t codevisor_https_answer_header(uint64_t handle, const uint8_t *name, size_t name_length,
                                       uint8_t *out, size_t capacity) {
  struct curl_header *found = NULL;
  char *wanted = text_of(name, name_length);
  if (wanted == NULL) return 0;
  CURLHcode code = curl_easy_header(exchange_of(handle)->easy, wanted, 0, CURLH_HEADER, -1, &found);
  free(wanted);
  if (code != CURLHE_OK) return 0;
  size_t length = strlen(found->value);
  if (length > capacity) return 0;
  memcpy(out, found->value, length);
  return length;
}

uint64_t codevisor_https_answer_headers(uint64_t handle, uint8_t *out, size_t capacity) {
  CURL *easy = exchange_of(handle)->easy;
  struct curl_header *known = NULL;
  size_t used = 0;
  while ((known = curl_easy_nextheader(easy, CURLH_HEADER, -1, known)) != NULL) {
    size_t name = strlen(known->name);
    size_t value = strlen(known->value);
    if (used + name + value + 2 > capacity) break;
    memcpy(out + used, known->name, name);
    out[used + name] = ':';
    memcpy(out + used + name + 1, known->value, value);
    out[used + name + value + 1] = '\n';
    used += name + value + 2;
  }
  return used;
}

uint64_t codevisor_https_final_url(uint64_t handle, uint8_t *out, size_t capacity) {
  char *url = NULL;
  if (curl_easy_getinfo(exchange_of(handle)->easy, CURLINFO_EFFECTIVE_URL, &url) != CURLE_OK || url == NULL) return 0;
  size_t length = strlen(url);
  if (length > capacity) return 0;
  memcpy(out, url, length);
  return length;
}

uint64_t codevisor_https_body_length(uint64_t handle) { return exchange_of(handle)->length; }

uint64_t codevisor_https_body(uint64_t handle, uint8_t *out, size_t capacity) {
  exchange *known = exchange_of(handle);
  size_t length = known->length < capacity ? known->length : capacity;
  if (length > 0) memcpy(out, known->body, length);
  return length;
}

uint64_t codevisor_https_problem(uint64_t handle, int32_t code, uint8_t *out, size_t capacity) {
  exchange *known = exchange_of(handle);
  const char *text = known->problem[0] == 0 ? curl_easy_strerror((CURLcode)code) : known->problem;
  size_t length = strlen(text);
  if (length > capacity) length = capacity;
  memcpy(out, text, length);
  return length;
}

void codevisor_https_close(uint64_t handle) {
  exchange *known = exchange_of(handle);
  if (known->multi != NULL) curl_multi_remove_handle(known->multi, known->easy);
  curl_easy_cleanup(known->easy);
  if (known->multi != NULL) curl_multi_cleanup(known->multi);
  curl_slist_free_all(known->headers);
  curl_slist_free_all(known->through);
  free(known->certificate);
  free(known->body);
  free(known);
}
