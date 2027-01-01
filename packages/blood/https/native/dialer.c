#include "authorities.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

enum { HELD_BYTES = 65536, LOCAL_BUFFER_BYTES = 262144, KEEPALIVE_S = 30, FOREVER = -1 };

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

typedef struct {
  uint8_t bytes[HELD_BYTES];
  size_t start;
  size_t end;
  bool is_over;
} way;

typedef struct {
  CURL *easy;
  char *address;
  struct curl_slist *through;
  curl_socket_t far;
  int near;
  way out;
  way back;
  bool may_have_more;
} call;

static pthread_once_t started = PTHREAD_ONCE_INIT;

static void start_curl(void) { curl_global_init(CURL_GLOBAL_DEFAULT); }

static bool holds(const way *known) { return known->start < known->end; }

static bool is_deserted(int near) {
  struct pollfd watched = {.fd = near, .events = 0};
  return poll(&watched, 1, 0) > 0 && (watched.revents & (POLLHUP | POLLERR | POLLNVAL)) != 0;
}

static int look_around(void *context, curl_off_t a, curl_off_t b, curl_off_t c, curl_off_t d) {
  (void)a, (void)b, (void)c, (void)d;
  return is_deserted(((call *)context)->near) ? 1 : 0;
}

static bool connected(call *known) {
  if (curl_easy_perform(known->easy) != CURLE_OK) return false;
  return curl_easy_getinfo(known->easy, CURLINFO_ACTIVESOCKET, &known->far) == CURLE_OK &&
         known->far != CURL_SOCKET_BAD;
}

static bool take_near(call *known) {
  way *out = &known->out;
  if (holds(out) || out->is_over) return true;
  ssize_t count = recv(known->near, out->bytes, sizeof out->bytes, 0);
  if (count < 0) return errno == EAGAIN || errno == EINTR;
  out->start = 0;
  out->end = (size_t)count;
  out->is_over = count == 0;
  return true;
}

static bool give_far(call *known) {
  way *out = &known->out;
  while (holds(out)) {
    size_t sent = 0;
    CURLcode code = curl_easy_send(known->easy, out->bytes + out->start, out->end - out->start, &sent);
    if (code == CURLE_AGAIN) return true;
    if (code != CURLE_OK) return false;
    out->start += sent;
  }
  return true;
}

static bool take_far(call *known) {
  way *back = &known->back;
  if (holds(back) || back->is_over) return true;
  size_t count = 0;
  CURLcode code = curl_easy_recv(known->easy, back->bytes, sizeof back->bytes, &count);
  known->may_have_more = code == CURLE_OK && count > 0;
  if (code == CURLE_AGAIN) return true;
  back->start = 0;
  back->end = code == CURLE_OK ? count : 0;
  back->is_over = code != CURLE_OK || count == 0;
  return true;
}

static bool give_near(call *known) {
  way *back = &known->back;
  while (holds(back)) {
    ssize_t count = send(known->near, back->bytes + back->start, back->end - back->start, MSG_NOSIGNAL);
    if (count < 0) return errno == EAGAIN || errno == EINTR;
    back->start += (size_t)count;
  }
  return true;
}

static bool is_finished(const call *known) {
  return (known->out.is_over && !holds(&known->out)) || (known->back.is_over && !holds(&known->back));
}

static void await_change(const call *known) {
  short near = (holds(&known->out) ? 0 : POLLIN) | (holds(&known->back) ? POLLOUT : 0);
  short far = (holds(&known->back) ? 0 : POLLIN) | (holds(&known->out) ? POLLOUT : 0);
  struct pollfd watched[2] = {{.fd = known->near, .events = near}, {.fd = known->far, .events = far}};
  poll(watched, 2, FOREVER);
}

static void carry(call *known) {
  while (take_near(known) && give_far(known) && take_far(known) && give_near(known)) {
    if (is_finished(known)) return;
    bool can_go_on = known->may_have_more && !holds(&known->back);
    if (!can_go_on) await_change(known);
  }
}

static void *run_call(void *context) {
  call *known = context;
  if (connected(known)) carry(known);
  shutdown(known->near, SHUT_RDWR);
  close(known->near);
  curl_easy_cleanup(known->easy);
  curl_slist_free_all(known->through);
  free(known->address);
  free(known);
  return NULL;
}

static void prepare_end(int fd) {
  int bytes = LOCAL_BUFFER_BYTES;
  setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &bytes, sizeof bytes);
  setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &bytes, sizeof bytes);
  fcntl(fd, F_SETFD, FD_CLOEXEC);
#ifdef SO_NOSIGPIPE
  int is_quiet = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &is_quiet, sizeof is_quiet);
#endif
}

static void prepare_call(call *known, bool is_local, uint64_t patience_ms) {
  curl_easy_setopt(known->easy, CURLOPT_URL, known->address);
  curl_easy_setopt(known->easy, CURLOPT_PROTOCOLS_STR, is_local ? "http" : "http,https");
  curl_easy_setopt(known->easy, CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_1_1);
  curl_easy_setopt(known->easy, CURLOPT_CONNECT_ONLY, 1L);
  curl_easy_setopt(known->easy, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(known->easy, CURLOPT_CONNECTTIMEOUT_MS, (long)patience_ms);
  curl_easy_setopt(known->easy, CURLOPT_TCP_KEEPALIVE, 1L);
  curl_easy_setopt(known->easy, CURLOPT_TCP_KEEPIDLE, (long)KEEPALIVE_S);
  curl_easy_setopt(known->easy, CURLOPT_NOPROGRESS, 0L);
  curl_easy_setopt(known->easy, CURLOPT_XFERINFOFUNCTION, look_around);
  curl_easy_setopt(known->easy, CURLOPT_XFERINFODATA, known);
  if (is_local) curl_easy_setopt(known->easy, CURLOPT_PROXY, "");
}

static bool begin(call *known) {
  pthread_t thread;
  pthread_attr_t detached;
  if (pthread_attr_init(&detached) != 0) return false;
  pthread_attr_setdetachstate(&detached, PTHREAD_CREATE_DETACHED);
  int outcome = pthread_create(&thread, &detached, run_call, known);
  pthread_attr_destroy(&detached);
  return outcome == 0;
}

static void trust(call *known, const uint8_t *certificate, size_t certificate_length, const uint8_t *through,
                  size_t through_length) {
  char *line = through_length == 0 ? NULL : strndup((const char *)through, through_length);
  if (line != NULL) known->through = curl_slist_append(NULL, line);
  free(line);
  if (known->through != NULL) curl_easy_setopt(known->easy, CURLOPT_CONNECT_TO, known->through);
  if (certificate_length == 0) {
    codevisor_https_trust_authorities(known->easy);
    return;
  }
  struct curl_blob blob = {.data = (void *)(uintptr_t)certificate, .len = certificate_length, .flags = CURL_BLOB_COPY};
  curl_easy_setopt(known->easy, CURLOPT_CAINFO_BLOB, &blob);
}

int32_t codevisor_dial_trusting(const uint8_t *address, size_t length, int32_t is_local, uint64_t patience_ms,
                                const uint8_t *certificate, size_t certificate_length, const uint8_t *through,
                                size_t through_length) {
  int ends[2];
  pthread_once(&started, start_curl);
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, ends) != 0) return -1;
  call *known = calloc(1, sizeof *known);
  if (known != NULL) {
    known->easy = curl_easy_init();
    known->address = strndup((const char *)address, length);
    known->near = ends[0];
  }
  prepare_end(ends[0]);
  prepare_end(ends[1]);
  fcntl(ends[0], F_SETFL, fcntl(ends[0], F_GETFL) | O_NONBLOCK);
  if (known != NULL && known->easy != NULL && known->address != NULL) {
    prepare_call(known, is_local != 0, patience_ms);
    trust(known, certificate, certificate_length, through, through_length);
    if (begin(known)) return ends[1];
  }
  if (known != NULL) {
    curl_easy_cleanup(known->easy);
    curl_slist_free_all(known->through);
    free(known->address);
  }
  free(known);
  close(ends[0]);
  close(ends[1]);
  return -1;
}

int32_t codevisor_dial_open(const uint8_t *address, size_t length, int32_t is_local, uint64_t patience_ms) {
  return codevisor_dial_trusting(address, length, is_local, patience_ms, NULL, 0, NULL, 0);
}
