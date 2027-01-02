#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winhttp.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { DONE = 0, FAILED = -1, UNTRUSTED = 60, MOST_ROUNDS = 4, LONGEST_TEXT = 1 << 20, LONGEST_HEADER = 16384, PIECE = 16384 };
enum { AUTOMATIC_PROXY = 4, DECOMPRESSION = 118, GZIP_AND_DEFLATE = 3, SIGN_IN_TO_PROXY_ONLY = 3 };

typedef struct {
    HINTERNET session, connection, request;
    wchar_t *headers;
    bool is_local;
    DWORD status;
    uint8_t *body;
    size_t length, capacity, limit;
} exchange;

static exchange *exchange_of(uint64_t handle) { return (exchange *)(uintptr_t)handle; }

static wchar_t *wide_of(const uint8_t *text, size_t length) {
    if (!length || length > LONGEST_TEXT) return nullptr;
    const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)length, nullptr, 0);
    wchar_t *wide = count ? calloc((size_t)count + 1, sizeof *wide) : nullptr;
    if (wide) MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)length, wide, count);
    return wide;
}

uint64_t codevisor_https_open(uint64_t limit) {
    exchange *known = calloc(1, sizeof *known);
    if (known) known->limit = limit;
    return (uint64_t)(uintptr_t)known;
}

void codevisor_https_stay_local(uint64_t handle) { exchange_of(handle)->is_local = true; }
void codevisor_https_stay_put(uint64_t handle) { (void)handle; }

int32_t codevisor_https_header(uint64_t handle, const uint8_t *line, size_t length) {
    exchange *known = exchange_of(handle);
    wchar_t *added = wide_of(line, length);
    if (!added) return FAILED;
    const size_t before = known->headers ? wcslen(known->headers) : 0, more = wcslen(added);
    wchar_t *all = realloc(known->headers, (before + more + 3) * sizeof *all);
    if (all) {
        memcpy(all + before, added, more * sizeof *all);
        memcpy(all + before + more, L"\r\n", 3 * sizeof *all);
        known->headers = all;
    }
    free(added);
    return all ? DONE : FAILED;
}

static bool connect_to(exchange *known, const wchar_t *url, const wchar_t *method, int timeout_ms) {
    wchar_t host[256];
    URL_COMPONENTS parts = {.dwStructSize = sizeof parts, .lpszHostName = host, .dwHostNameLength = 256, .dwUrlPathLength = 1};
    const INTERNET_SCHEME wanted = known->is_local ? INTERNET_SCHEME_HTTP : INTERNET_SCHEME_HTTPS;
    if (!WinHttpCrackUrl(url, 0, 0, &parts) || parts.nScheme != wanted) return false;
    known->session = WinHttpOpen(nullptr, known->is_local ? WINHTTP_ACCESS_TYPE_NO_PROXY : AUTOMATIC_PROXY, nullptr, nullptr, 0);
    if (!known->session || !WinHttpSetTimeouts(known->session, timeout_ms, timeout_ms, timeout_ms, timeout_ms)) return false;
    known->connection = WinHttpConnect(known->session, host, parts.nPort, 0);
    if (!known->connection) return false;
    const wchar_t *path = parts.lpszUrlPath && *parts.lpszUrlPath ? parts.lpszUrlPath : L"/";
    known->request = WinHttpOpenRequest(known->connection, method, path, nullptr, WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES, known->is_local ? 0 : WINHTTP_FLAG_SECURE);
    return known->request != nullptr;
}

static bool set_limits(HINTERNET request, DWORD timeout_ms) {
    DWORD off = WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS;
    DWORD packed = GZIP_AND_DEFLATE, never = WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH, proxy = SIGN_IN_TO_PROXY_ONLY;
    if (!WinHttpSetOption(request, WINHTTP_OPTION_AUTOLOGON_POLICY, &never, sizeof never)) return false;
    WinHttpSetOption(request, WINHTTP_OPTION_AUTOLOGON_POLICY, &proxy, sizeof proxy);
    WinHttpSetOption(request, DECOMPRESSION, &packed, sizeof packed);
    return WinHttpSetOption(request, WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, &timeout_ms, sizeof timeout_ms) &&
           WinHttpSetOption(request, WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof off);
}

static bool keep(exchange *known, const uint8_t *bytes, size_t added) {
    if (added > known->limit - known->length) return false;
    if (known->length + added > known->capacity) {
        const size_t capacity = (known->length + added) * 2;
        uint8_t *grown = realloc(known->body, capacity);
        if (!grown) return false;
        known->body = grown;
        known->capacity = capacity;
    }
    memcpy(known->body + known->length, bytes, added);
    known->length += added;
    return true;
}

static bool exchange_heads(exchange *known, const uint8_t *body, DWORD length) {
    for (int round = 0; round < MOST_ROUNDS; round++) {
        if (WinHttpSendRequest(known->request, known->headers, known->headers ? (DWORD)-1 : 0,
                               length ? (void *)body : nullptr, length, length, 0) &&
            WinHttpReceiveResponse(known->request, nullptr)) return true;
        if (GetLastError() != ERROR_WINHTTP_RESEND_REQUEST) return false;
    }
    return false;
}

static int32_t problem(void) {
    switch (GetLastError()) {
        case ERROR_WINHTTP_SECURE_FAILURE:
        case ERROR_WINHTTP_SECURE_CERT_DATE_INVALID:
        case ERROR_WINHTTP_SECURE_CERT_CN_INVALID:
        case ERROR_WINHTTP_SECURE_INVALID_CA:
        case ERROR_WINHTTP_SECURE_INVALID_CERT:
        case ERROR_WINHTTP_SECURE_CERT_REVOKED:
        case ERROR_WINHTTP_SECURE_CERT_WRONG_USAGE: return UNTRUSTED;
        default: return FAILED;
    }
}

static bool receive(exchange *known, ULONGLONG deadline) {
    DWORD size = sizeof known->status;
    if (!WinHttpQueryHeaders(known->request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr,
                             &known->status, &size, nullptr)) return false;
    for (uint8_t piece[PIECE];;) {
        DWORD count = 0;
        if (GetTickCount64() >= deadline || !WinHttpReadData(known->request, piece, sizeof piece, &count)) return false;
        if (!count) return true;
        if (!keep(known, piece, count)) return false;
    }
}

int32_t codevisor_https_send(uint64_t handle, const uint8_t *url, size_t url_length, const uint8_t *method,
                             size_t method_length, const uint8_t *body, size_t body_length, uint64_t timeout_ms) {
    exchange *known = exchange_of(handle);
    if (known->session || body_length > UINT32_MAX || !timeout_ms || timeout_ms > INT32_MAX) return FAILED;
    const ULONGLONG deadline = GetTickCount64() + timeout_ms;
    wchar_t *address = wide_of(url, url_length), *verb = wide_of(method, method_length);
    const bool is_ready = address && verb && connect_to(known, address, verb, (int)timeout_ms) &&
                          set_limits(known->request, (DWORD)timeout_ms);
    free(address);
    free(verb);
    if (!is_ready) return FAILED;
    if (!exchange_heads(known, body, (DWORD)body_length)) return problem();
    return receive(known, deadline) ? DONE : FAILED;
}

uint64_t codevisor_https_status(uint64_t handle) { return exchange_of(handle)->status; }
uint64_t codevisor_https_body_length(uint64_t handle) { return exchange_of(handle)->length; }

uint64_t codevisor_https_body(uint64_t handle, uint8_t *out, size_t capacity) {
    const exchange *known = exchange_of(handle);
    const size_t length = known->length < capacity ? known->length : capacity;
    if (length) memcpy(out, known->body, length);
    return length;
}

uint64_t codevisor_https_answer_header(uint64_t handle, const uint8_t *name, size_t length, uint8_t *out, size_t capacity) {
    const exchange *known = exchange_of(handle);
    wchar_t value[LONGEST_HEADER], *wanted = wide_of(name, length);
    DWORD size = sizeof value;
    const bool found = wanted && known->request &&
                       WinHttpQueryHeaders(known->request, WINHTTP_QUERY_CUSTOM, wanted, value, &size, nullptr);
    free(wanted);
    if (!found || !size || capacity > INT32_MAX) return 0;
    return (uint64_t)WideCharToMultiByte(CP_UTF8, 0, value, (int)(size / sizeof *value), (char *)out, (int)capacity, nullptr, nullptr);
}

void codevisor_https_close(uint64_t handle) {
    exchange *known = exchange_of(handle);
    if (known->request) WinHttpCloseHandle(known->request);
    if (known->connection) WinHttpCloseHandle(known->connection);
    if (known->session) WinHttpCloseHandle(known->session);
    free(known->headers);
    free(known->body);
    free(known);
}

int32_t codevisor_dial_open(const uint8_t *address, size_t length, int32_t local, uint64_t timeout_ms) {
    (void)address;
    (void)length;
    (void)local;
    (void)timeout_ms;
    return FAILED;
}
