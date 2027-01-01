#include <winsock2.h>
#include <ws2tcpip.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "authorities.h"
#include "windows/curl_once.h"

enum { HELD_BYTES = 65536, KEEPALIVE_S = 30, FOREVER = -1 };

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
  curl_socket_t remote_socket;
  SOCKET local_socket;
  way out;
  way back;
  bool may_have_more;
} call;

static bool holds(const way *known) { return known->start < known->end; }

static bool is_deserted(SOCKET local_socket) {
  struct pollfd watched = {.fd = local_socket, .events = 0};
  return WSAPoll(&watched, 1, 0) > 0 && (watched.revents & (POLLHUP | POLLERR | POLLNVAL)) != 0;
}

static int look_around(void *context, curl_off_t a, curl_off_t b, curl_off_t c, curl_off_t d) {
  (void)a, (void)b, (void)c, (void)d;
  return is_deserted(((call *)context)->local_socket) ? 1 : 0;
}

static bool connected(call *known) {
  if (curl_easy_perform(known->easy) != CURLE_OK) return false;
  return curl_easy_getinfo(known->easy, CURLINFO_ACTIVESOCKET, &known->remote_socket) == CURLE_OK &&
         known->remote_socket != CURL_SOCKET_BAD;
}

static bool take_near(call *known) {
  way *out = &known->out;
  if (holds(out) || out->is_over) return true;
  int count = recv(known->local_socket, (char *)out->bytes, sizeof out->bytes, 0);
  if (count < 0) return WSAGetLastError() == WSAEWOULDBLOCK;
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
    int count = send(known->local_socket, (char *)back->bytes + back->start, (int)(back->end - back->start), 0);
    if (count < 0) return WSAGetLastError() == WSAEWOULDBLOCK;
    back->start += (size_t)count;
  }
  return true;
}

static bool is_finished(const call *known) {
  return (known->out.is_over && !holds(&known->out)) || (known->back.is_over && !holds(&known->back));
}

static bool await_change(const call *known) {
  short local_socket = (holds(&known->out) ? 0 : POLLIN) | (holds(&known->back) ? POLLOUT : 0);
  short remote_socket = (holds(&known->back) ? 0 : POLLIN) | (holds(&known->out) ? POLLOUT : 0);
  struct pollfd watched[2] = {{.fd = known->local_socket, .events = local_socket}, {.fd = known->remote_socket, .events = remote_socket}};
  return WSAPoll(watched, 2, FOREVER) > 0;
}

static void carry(call *known) {
  while (take_near(known) && give_far(known) && take_far(known) && give_near(known)) {
    if (is_finished(known)) return;
    bool can_go_on = known->may_have_more && !holds(&known->back);
    if (!can_go_on && !await_change(known)) return;
  }
}

static void release_call(call *known) {
  closesocket(known->local_socket);
  curl_easy_cleanup(known->easy);
  curl_slist_free_all(known->through);
  free(known->address);
  free(known);
}

static DWORD WINAPI run_call(void *context) {
  call *known = context;
  if (connected(known)) carry(known);
  shutdown(known->local_socket, SD_BOTH);
  release_call(known);
  return 0;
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

static char *copy_text(const uint8_t *text, size_t length) {
  if (!length || memchr(text, 0, length)) return NULL;
  char *value = malloc(length + 1);
  if (!value) return NULL;
  memcpy(value, text, length);
  value[length] = 0;
  return value;
}

static bool trust(call *known, const uint8_t *certificate, size_t certificate_length,
                  const uint8_t *through, size_t through_length) {
  if (through_length) {
    char *line = copy_text(through, through_length);
    if (!line) return false;
    known->through = curl_slist_append(NULL, line);
    free(line);
    if (!known->through || curl_easy_setopt(known->easy, CURLOPT_CONNECT_TO, known->through) != CURLE_OK)
      return false;
  }
  if (!certificate_length) return true;
  struct curl_blob blob = {.data = (void *)certificate, .len = certificate_length, .flags = CURL_BLOB_COPY};
  return curl_easy_setopt(known->easy, CURLOPT_CAINFO_BLOB, &blob) == CURLE_OK;
}

int32_t codevisor_dial_bridge(SOCKET peer, uint16_t port, const uint8_t *address, size_t length,
                              int32_t is_local, uint64_t patience_ms, const uint8_t *certificate,
                              size_t certificate_length, const uint8_t *through, size_t through_length) {
  SOCKADDR_IN client;
  int size = sizeof(client);
  if (getpeername(peer, (SOCKADDR *)&client, &size) || client.sin_family != AF_INET ||
      client.sin_addr.s_addr != htonl(INADDR_LOOPBACK) || client.sin_port != htons(port)) return -1;
  WSAPROTOCOL_INFOW info;
  if (WSADuplicateSocketW(peer, GetCurrentProcessId(), &info)) return -1;
  ensure_curl();
  call *known = calloc(1, sizeof *known);
  if (!known) return -1;
  known->local_socket = WSASocketW(FROM_PROTOCOL_INFO, FROM_PROTOCOL_INFO, FROM_PROTOCOL_INFO,
                           &info, 0, WSA_FLAG_NO_HANDLE_INHERIT | WSA_FLAG_OVERLAPPED);
  known->easy = curl_easy_init();
  known->address = copy_text(address, length);
  u_long nonblocking = 1;
  if (known->local_socket != INVALID_SOCKET && known->easy && known->address &&
      !ioctlsocket(known->local_socket, FIONBIO, &nonblocking) &&
      trust(known, certificate, certificate_length, through, through_length)) {
    prepare_call(known, is_local != 0, patience_ms);
    HANDLE worker = CreateThread(NULL, 0, run_call, known, 0, NULL);
    if (worker) {
      CloseHandle(worker);
      return 0;
    }
  }
  release_call(known);
  return -1;
}
