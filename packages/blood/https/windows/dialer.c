// A line to a server for what isn't a request, such as a WebSocket: the app has one end of a pair of sockets, and a
// thread carries the bytes between the other end and the server. Windows encrypts them, and checks who the server is.
//
// Only TLS 1.2. In 1.3 a server sends more of its handshake at any time, and every server of ours has both.
#define SECURITY_WIN32
#define SCHANNEL_USE_BLACKLISTS
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <winternl.h>
#include <winhttp.h>
#include <shlwapi.h>
#include <schannel.h>
#include <security.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

enum { RECORD_BYTES = 16384 + 2048, KEEPALIVE_S = 30, LONGEST_HOST = 255, LONGEST_ADDRESS = LONGEST_HOST + 20, FOREVER = -1 };

typedef struct { uint8_t bytes[2 * RECORD_BYTES]; size_t start, end; bool is_over; } Way;
typedef struct { char host[LONGEST_HOST + 1], port[6]; } Address;
typedef struct {
    SOCKET near_end, far_end;
    Address server;
    bool is_local, has_credentials, has_context;
    uint64_t patience_ms;
    ULONGLONG until;
    CredHandle credentials;
    CtxtHandle context;
    SecPkgContext_StreamSizes sizes;
    // To the server as it goes out, from it as it came, and what of that the app gets.
    Way out, raw, back;
} Call;

static size_t size_of(const Way *way) { return way->end - way->start; }
static void move_to_front(Way *way) {
    memmove(way->bytes, way->bytes + way->start, size_of(way));
    way->end -= way->start;
    way->start = 0;
}

// `https://host`, `http://host:port` or the same without a scheme.
static bool read_address(const char *at, size_t length, const char *usual_port, Address *out) {
    const char *end = at + length;
    for (const char *slash = memchr(at, '/', length); slash && slash[1] == '/'; slash = NULL) at = slash + 2;
    while (end > at && end[-1] == '/') end--;
    const char *port = end;
    while (port > at && port[-1] >= '0' && port[-1] <= '9') port--;
    const bool has_port = port > at && port[-1] == ':' && port < end && end - port < (ptrdiff_t)sizeof out->port;
    const char *host_end = has_port ? port - 1 : end;
    if (host_end - at > 2 && *at == '[' && host_end[-1] == ']') { at++; host_end--; }
    const size_t size = (size_t)(host_end - at);
    if (!size || size > LONGEST_HOST) return false;
    *out = (Address){0};
    memcpy(out->host, at, size);
    if (has_port) memcpy(out->port, port, (size_t)(end - port));
    else strcpy_s(out->port, sizeof out->port, usual_port);
    return true;
}

// ---- The proxy that Windows has for the server

// The parts of a list with `;` or spaces between them.
static bool next_part(const WCHAR **list, WCHAR part[LONGEST_ADDRESS]) {
    while (*list && **list) {
        const WCHAR *at = *list;
        const size_t size = wcscspn(at, L"; ");
        *list = at + size + (at[size] != 0);
        if (!size || size >= LONGEST_ADDRESS) continue;
        wmemcpy(part, at, size);
        part[size] = 0;
        return true;
    }
    return false;
}
// `one:8080`, or `http=one:8080;https=two:8080` with one for each kind.
static bool pick_proxy(const WCHAR *list, Address *out) {
    WCHAR part[LONGEST_ADDRESS];
    char text[LONGEST_ADDRESS];
    while (next_part(&list, part)) {
        const WCHAR *kind = wcschr(part, L'=');
        if (kind && _wcsnicmp(part, L"https=", 6)) continue;
        const int size = WideCharToMultiByte(CP_UTF8, 0, kind ? kind + 1 : part, -1, text, sizeof text, NULL, NULL);
        if (size > 1 && read_address(text, (size_t)size - 1, "80", out)) return true;
    }
    return false;
}
static bool goes_direct(const WCHAR *list, const WCHAR *host) {
    WCHAR part[LONGEST_ADDRESS];
    while (next_part(&list, part))
        if (_wcsicmp(part, L"<local>") ? PathMatchSpecW(host, part) : !wcschr(host, L'.')) return true;
    return false;
}
static void drop(WCHAR *text) { if (text) GlobalFree(text); }
static bool find_proxy(const Address *server, Address *out) {
    WINHTTP_CURRENT_USER_IE_PROXY_CONFIG own = {0};
    WCHAR host[LONGEST_HOST + 1], page[LONGEST_ADDRESS];
    if (!MultiByteToWideChar(CP_UTF8, 0, server->host, -1, host, ARRAYSIZE(host)) || !WinHttpGetIEProxyConfigForCurrentUser(&own)) return false;
    swprintf_s(page, ARRAYSIZE(page), wcschr(host, L':') ? L"https://[%s]:%hs/" : L"https://%s:%hs/", host, server->port);
    bool is_told = false, is_found = false;
    if (own.fAutoDetect || own.lpszAutoConfigUrl) {
        WINHTTP_AUTOPROXY_OPTIONS how = {
            .dwFlags = (own.fAutoDetect ? WINHTTP_AUTOPROXY_AUTO_DETECT : 0) | (own.lpszAutoConfigUrl ? WINHTTP_AUTOPROXY_CONFIG_URL : 0),
            .dwAutoDetectFlags = own.fAutoDetect ? WINHTTP_AUTO_DETECT_TYPE_DHCP | WINHTTP_AUTO_DETECT_TYPE_DNS_A : 0,
            .lpszAutoConfigUrl = own.lpszAutoConfigUrl, .fAutoLogonIfChallenged = TRUE,
        };
        WINHTTP_PROXY_INFO said = {0};
        const HINTERNET session = WinHttpOpen(NULL, WINHTTP_ACCESS_TYPE_NO_PROXY, NULL, NULL, 0);
        is_told = session && WinHttpGetProxyForUrl(session, page, &how, &said);
        is_found = is_told && said.dwAccessType == WINHTTP_ACCESS_TYPE_NAMED_PROXY && pick_proxy(said.lpszProxy, out);
        drop(said.lpszProxy);
        drop(said.lpszProxyBypass);
        if (session) WinHttpCloseHandle(session);
    }
    if (!is_told && !goes_direct(own.lpszProxyBypass, host)) is_found = pick_proxy(own.lpszProxy, out);
    drop(own.lpszAutoConfigUrl);
    drop(own.lpszProxy);
    drop(own.lpszProxyBypass);
    return is_found;
}

// ---- The line

static bool is_ready(SOCKET socket, short events, ULONGLONG until) {
    WSAPOLLFD one = {.fd = socket, .events = events};
    const ULONGLONG now = GetTickCount64();
    return now < until && WSAPoll(&one, 1, (INT)min(until - now, INT_MAX)) > 0 && !(one.revents & (POLLERR | POLLNVAL));
}
static SOCKET reach(const ADDRINFOA *at, ULONGLONG until) {
    u_long on = 1;
    BOOL keeps = TRUE;
    const DWORD idle = KEEPALIVE_S;
    const SOCKET socket = WSASocketW(at->ai_family, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
    if (socket == INVALID_SOCKET) return socket;
    setsockopt(socket, SOL_SOCKET, SO_KEEPALIVE, (const char *)&keeps, sizeof keeps);
    setsockopt(socket, IPPROTO_TCP, TCP_KEEPIDLE, (const char *)&idle, sizeof idle);
    setsockopt(socket, IPPROTO_TCP, TCP_NODELAY, (const char *)&keeps, sizeof keeps);
    const bool is_asked = !ioctlsocket(socket, FIONBIO, &on) &&
                          (!connect(socket, at->ai_addr, (int)at->ai_addrlen) || WSAGetLastError() == WSAEWOULDBLOCK);
    if (is_asked && is_ready(socket, POLLOUT, until)) return socket;
    closesocket(socket);
    return INVALID_SOCKET;
}
// One address after the other. Each has its share of the time that is left, as one can be dead.
static bool reach_any(Call *call, const Address *there) {
    const ADDRINFOA wanted = {.ai_socktype = SOCK_STREAM, .ai_protocol = IPPROTO_TCP};
    ADDRINFOA *all = NULL;
    size_t count = 0;
    call->far_end = INVALID_SOCKET;
    if (getaddrinfo(there->host, there->port, &wanted, &all)) return false;
    for (const ADDRINFOA *at = all; at; at = at->ai_next) count++;
    for (const ADDRINFOA *at = all; at && call->far_end == INVALID_SOCKET; at = at->ai_next, count--) {
        const ULONGLONG now = GetTickCount64();
        if (now >= call->until) break;
        call->far_end = reach(at, now + (call->until - now) / count);
    }
    freeaddrinfo(all);
    return call->far_end != INVALID_SOCKET;
}
static bool send_whole(Call *call, const uint8_t *bytes, size_t size) {
    while (size) {
        const int sent = send(call->far_end, (const char *)bytes, (int)size, 0);
        if (sent < 0 && (WSAGetLastError() != WSAEWOULDBLOCK || !is_ready(call->far_end, POLLOUT, call->until))) return false;
        if (sent > 0) { bytes += sent; size -= (size_t)sent; }
    }
    return true;
}
// Takes more from the server. False if it said that it is done, or the line is gone.
static bool take_raw(Call *call) {
    Way *raw = &call->raw;
    move_to_front(raw);
    if (raw->end == sizeof raw->bytes) return false;
    const int count = recv(call->far_end, (char *)raw->bytes + raw->end, (int)(sizeof raw->bytes - raw->end), 0);
    if (count < 0) return WSAGetLastError() == WSAEWOULDBLOCK;
    raw->end += (size_t)count;
    return count > 0;
}

// The proxy carries everything after its answer. It can't ask for a password here.
static bool ask_proxy(Call *call) {
    Way *raw = &call->raw;
    char asked[2 * LONGEST_ADDRESS + 40];
    const char *form = strchr(call->server.host, ':') ? "[%s]:%s" : "%s:%s";
    char server[LONGEST_ADDRESS];
    sprintf_s(server, sizeof server, form, call->server.host, call->server.port);
    const int size = sprintf_s(asked, sizeof asked, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", server, server);
    if (size < 0 || !send_whole(call, (const uint8_t *)asked, (size_t)size)) return false;
    for (;;) {
        if (!is_ready(call->far_end, POLLIN, call->until) || !take_raw(call)) return false;
        for (size_t i = raw->start; i + 4 <= raw->end; i++) {
            if (memcmp(raw->bytes + i, "\r\n\r\n", 4)) continue;
            const char *line = (const char *)raw->bytes + raw->start;
            const bool is_open = i - raw->start >= 12 && !memcmp(line, "HTTP/1.", 7) && !memcmp(line + 8, " 2", 2);
            raw->start = i + 4;
            return is_open;
        }
    }
}
static bool reach_server(Call *call) {
    Address proxy;
    const bool has_proxy = !call->is_local && find_proxy(&call->server, &proxy);
    call->until = GetTickCount64() + call->patience_ms;
    return reach_any(call, has_proxy ? &proxy : &call->server) && (!has_proxy || ask_proxy(call));
}

// ---- The encryption

static bool shake_hands(Call *call) {
    TLS_PARAMETERS only = {.grbitDisabledProtocols = ~(DWORD)SP_PROT_TLS1_2_CLIENT};
    SCH_CREDENTIALS how = {.dwVersion = SCH_CREDENTIALS_VERSION, .cTlsParameters = 1, .pTlsParameters = &only,
                           .dwFlags = SCH_CRED_AUTO_CRED_VALIDATION | SCH_CRED_NO_DEFAULT_CREDS | SCH_USE_STRONG_CRYPTO};
    if (AcquireCredentialsHandleA(NULL, UNISP_NAME_A, SECPKG_CRED_OUTBOUND, NULL, &how, NULL, NULL, &call->credentials, NULL) != SEC_E_OK) return false;
    call->has_credentials = true;
    const ULONG wanted = ISC_REQ_SEQUENCE_DETECT | ISC_REQ_REPLAY_DETECT | ISC_REQ_CONFIDENTIALITY | ISC_REQ_ALLOCATE_MEMORY | ISC_REQ_STREAM;
    for (;;) {
        Way *raw = &call->raw;
        SecBuffer came[2] = {{(ULONG)size_of(raw), SECBUFFER_TOKEN, raw->bytes + raw->start}, {0, SECBUFFER_EMPTY, NULL}};
        SecBuffer goes[1] = {{0, SECBUFFER_TOKEN, NULL}};
        SecBufferDesc from = {SECBUFFER_VERSION, 2, came}, to = {SECBUFFER_VERSION, 1, goes};
        ULONG got = 0;
        const SECURITY_STATUS said = InitializeSecurityContextA(&call->credentials, call->has_context ? &call->context : NULL, call->server.host, wanted, 0, 0,
                                                                call->has_context ? &from : NULL, 0, &call->context, &to, &got, NULL);
        if (SUCCEEDED(said)) call->has_context = true;
        if (said != SEC_E_INCOMPLETE_MESSAGE) {
            const bool is_sent = !goes[0].cbBuffer || send_whole(call, goes[0].pvBuffer, goes[0].cbBuffer);
            if (goes[0].pvBuffer) FreeContextBuffer(goes[0].pvBuffer);
            if (!is_sent || (said != SEC_E_OK && said != SEC_I_CONTINUE_NEEDED)) return false;
            // What came behind this part belongs to the next, or is already the first of the server's bytes.
            raw->start = raw->end - (came[1].BufferType == SECBUFFER_EXTRA ? came[1].cbBuffer : 0);
            if (said == SEC_E_OK) return QueryContextAttributesA(&call->context, SECPKG_ATTR_STREAM_SIZES, &call->sizes) == SEC_E_OK;
            if (size_of(raw)) continue;
        }
        if (!is_ready(call->far_end, POLLIN, call->until) || !take_raw(call)) return false;
    }
}
// What the app said, as records for the server.
static bool take_near(Call *call) {
    Way *out = &call->out;
    if (size_of(out) || out->is_over) return true;
    const size_t before = call->is_local ? 0 : call->sizes.cbHeader, room = call->is_local ? RECORD_BYTES : call->sizes.cbMaximumMessage;
    const int count = recv(call->near_end, (char *)out->bytes + before, (int)room, 0);
    if (count < 0) return WSAGetLastError() == WSAEWOULDBLOCK;
    out->start = 0;
    out->end = (size_t)count;
    out->is_over = !count;
    if (call->is_local || !count) return true;
    SecBuffer parts[4] = {
        {call->sizes.cbHeader, SECBUFFER_STREAM_HEADER, out->bytes},
        {(ULONG)count, SECBUFFER_DATA, out->bytes + before},
        {call->sizes.cbTrailer, SECBUFFER_STREAM_TRAILER, out->bytes + before + count},
        {0, SECBUFFER_EMPTY, NULL},
    };
    SecBufferDesc record = {SECBUFFER_VERSION, 4, parts};
    if (EncryptMessage(&call->context, 0, &record, 0) != SEC_E_OK) return false;
    out->end = (size_t)parts[0].cbBuffer + parts[1].cbBuffer + parts[2].cbBuffer;
    return true;
}
// The next record of the server, if a whole one is there.
static bool read_record(Call *call) {
    Way *raw = &call->raw, *back = &call->back;
    if (size_of(back) || !size_of(raw)) return true;
    if (call->is_local) {
        back->start = 0;
        back->end = size_of(raw);
        memcpy(back->bytes, raw->bytes + raw->start, back->end);
        raw->start = raw->end = 0;
        return true;
    }
    SecBuffer parts[4] = {{(ULONG)size_of(raw), SECBUFFER_DATA, raw->bytes + raw->start}, {0, SECBUFFER_EMPTY, NULL}, {0, SECBUFFER_EMPTY, NULL}, {0, SECBUFFER_EMPTY, NULL}};
    SecBufferDesc record = {SECBUFFER_VERSION, 4, parts};
    const SECURITY_STATUS said = DecryptMessage(&call->context, &record, 0, NULL);
    if (said == SEC_E_INCOMPLETE_MESSAGE) return true;
    if (said == SEC_I_CONTEXT_EXPIRED) { back->is_over = true; return true; }
    if (said != SEC_E_OK) return false;
    size_t left = 0;
    back->start = back->end = 0;
    for (int i = 0; i < 4; i++) {
        if (parts[i].BufferType == SECBUFFER_DATA) memcpy(back->bytes, parts[i].pvBuffer, back->end = parts[i].cbBuffer);
        if (parts[i].BufferType == SECBUFFER_EXTRA) left = parts[i].cbBuffer;
    }
    raw->start = raw->end - left;
    return true;
}
static bool give(SOCKET to, Way *way) {
    while (size_of(way)) {
        const int count = send(to, (const char *)way->bytes + way->start, (int)size_of(way), 0);
        if (count < 0) return WSAGetLastError() == WSAEWOULDBLOCK;
        way->start += (size_t)count;
    }
    return true;
}
static void carry(Call *call) {
    for (;;) {
        // Every whole record that is there first: nothing wakes this thread for one that came already.
        size_t before;
        do {
            before = size_of(&call->raw);
            if (!read_record(call) || !give(call->near_end, &call->back)) return;
        } while (!size_of(&call->back) && size_of(&call->raw) && size_of(&call->raw) < before);
        if (!take_near(call) || !give(call->far_end, &call->out)) return;
        if ((call->out.is_over && !size_of(&call->out)) || (call->back.is_over && !size_of(&call->back))) return;
        WSAPOLLFD both[2] = {{.fd = call->near_end, .events = (size_of(&call->out) ? 0 : POLLIN) | (size_of(&call->back) ? POLLOUT : 0)},
                             {.fd = call->far_end, .events = (size_of(&call->back) ? 0 : POLLIN) | (size_of(&call->out) ? POLLOUT : 0)}};
        if (WSAPoll(both, 2, FOREVER) <= 0) return;
        if (both[1].revents & (POLLIN | POLLHUP | POLLERR) && !size_of(&call->back) && !take_raw(call)) return;
        if (both[0].revents & (POLLERR | POLLNVAL)) return;
    }
}
static void release(Call *call) {
    if (call->has_context) DeleteSecurityContext(&call->context);
    if (call->has_credentials) FreeCredentialsHandle(&call->credentials);
    if (call->far_end != INVALID_SOCKET) closesocket(call->far_end);
    if (call->near_end != INVALID_SOCKET) closesocket(call->near_end);
    SecureZeroMemory(call, sizeof *call);
    free(call);
}
static DWORD WINAPI run(void *context) {
    Call *call = context;
    if (reach_server(call) && (call->is_local || shake_hands(call))) carry(call);
    shutdown(call->near_end, SD_BOTH);
    release(call);
    return 0;
}

// `near_end` is one end of a pair of loopback sockets, and the other one has `port`. The thread has a copy of its own.
int32_t codevisor_dial_bridge(SOCKET near_end, uint16_t port, const uint8_t *address, uint64_t length, int32_t is_local, uint64_t patience_ms) {
    SOCKADDR_IN other;
    int size = sizeof other;
    WSAPROTOCOL_INFOW about;
    u_long on = 1;
    // Another program could have been quicker to call the socket that made the pair.
    if (getpeername(near_end, (SOCKADDR *)&other, &size) || other.sin_family != AF_INET || other.sin_addr.s_addr != htonl(INADDR_LOOPBACK) ||
        other.sin_port != htons(port) || WSADuplicateSocketW(near_end, GetCurrentProcessId(), &about)) return -1;
    Call *call = calloc(1, sizeof *call);
    if (!call) return -1;
    call->is_local = is_local != 0;
    call->patience_ms = patience_ms;
    call->far_end = INVALID_SOCKET;
    call->near_end = WSASocketW(FROM_PROTOCOL_INFO, FROM_PROTOCOL_INFO, FROM_PROTOCOL_INFO, &about, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
    const bool is_fine = call->near_end != INVALID_SOCKET && !ioctlsocket(call->near_end, FIONBIO, &on) && read_address((const char *)address, length, call->is_local ? "80" : "443", &call->server);
    const HANDLE thread = is_fine ? CreateThread(NULL, 0, run, call, 0, NULL) : NULL;
    if (!thread) { release(call); return -1; }
    CloseHandle(thread);
    return 0;
}
