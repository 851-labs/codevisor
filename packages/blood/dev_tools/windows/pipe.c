#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <aclapi.h>

// Each drive connection owns one outstanding operation. Only the app thread advances it.
enum { CLIENTS = 8, LIMIT = 65536 };
typedef struct {
    HANDLE pipe;
    OVERLAPPED op;
    enum { CONNECTING, READING, READY, ANSWERING, WRITING } state;
    union {
        struct {
            uint8_t bytes[LIMIT];
            DWORD used;
        } request;
        uint8_t *reply;
    };
} Client;
static Client clients[CLIENTS];
static HANDLE held, timer;
static DWORD idle_ms;

static void connect_client(Client *c) {
    DisconnectNamedPipe(c->pipe);
    c->state = CONNECTING;
    ResetEvent(c->op.hEvent);
    if (!ConnectNamedPipe(c->pipe, &c->op) && GetLastError() == ERROR_PIPE_CONNECTED)
        SetEvent(c->op.hEvent);
}

static void receive(Client *c) {
    c->state = READING;
    DWORD used = c->request.used;
    if (used == LIMIT ||
        (!ReadFile(c->pipe, c->request.bytes + used, LIMIT - used, NULL, &c->op) && GetLastError() != ERROR_IO_PENDING))
        connect_client(c);
}

static void advance(Client *c) {
    DWORD n;
    switch (c->state) {
    case CONNECTING:
        c->request.used = 0;
        receive(c);
        break;
    case READING:
        if (!GetOverlappedResult(c->pipe, &c->op, &n, FALSE) || !n) {
            connect_client(c);
            break;
        }
        c->request.used += n;
        if (c->request.bytes[c->request.used - 1] == '\n')
            c->state = READY;
        else
            receive(c);
        break;
    case WRITING:
        free(c->reply);
        if (!GetOverlappedResult(c->pipe, &c->op, &n, FALSE))
            connect_client(c);
        else {
            c->request.used = 0;
            receive(c);
        }
        break;
    case READY:
    case ANSWERING:
        break;
    }
}

uint64_t dev_tools_socket_wait(uint64_t ms) {
    HANDLE events[CLIENTS];
    if (!held)
        return 0;
    for (int i = 0; i < CLIENTS; i++) {
        if (clients[i].state == READY)
            return 1;
        if (clients[i].state == ANSWERING)
            return 0;
        events[i] = clients[i].op.hEvent;
    }
    ULONGLONG until = GetTickCount64() + ms;
    do {
        ULONGLONG now = GetTickCount64();
        DWORD index = WaitForMultipleObjects(CLIENTS, events, FALSE, now < until ? (DWORD)(until - now) : 0);
        if (index >= CLIENTS)
            break;
        advance(&clients[index]);
        if (clients[index].state == READY)
            return 1;
    } while (GetTickCount64() < until);
    return 0;
}

uint64_t dev_tools_socket_take(uint8_t *out, uint64_t cap) {
    for (int i = 0; i < CLIENTS; i++) {
        Client *c = &clients[i];
        if (c->state != READY)
            continue;
        c->state = ANSWERING;
        if (timer)
            ChangeTimerQueueTimer(NULL, timer, idle_ms, 0);
        DWORD n = c->request.used - 1;
        if (!n && cap) {
            out[0] = ' ';
            return 1;
        }
        memcpy(out, c->request.bytes, min(cap, n));
        return min(cap, n);
    }
    return 0;
}

void dev_tools_socket_answer(const uint8_t *bytes, uint64_t len) {
    for (int i = 0; i < CLIENTS; i++) {
        Client *c = &clients[i];
        if (c->state != ANSWERING)
            continue;
        if (len >= MAXDWORD || !(c->reply = malloc(len + 1))) {
            connect_client(c);
            return;
        }
        memcpy(c->reply, bytes, len);
        c->reply[len] = '\n';
        c->state = WRITING;
        if (!WriteFile(c->pipe, c->reply, (DWORD)len + 1, NULL, &c->op) && GetLastError() != ERROR_IO_PENDING) {
            free(c->reply);
            connect_client(c);
        }
        return;
    }
}

void dev_tools_socket_close(void) {
    if (timer)
        DeleteTimerQueueTimer(NULL, timer, INVALID_HANDLE_VALUE);
    timer = NULL;
    for (int i = 0; i < CLIENTS; i++) {
        Client *c = &clients[i];
        if (c->pipe && c->pipe != INVALID_HANDLE_VALUE) {
            CancelIoEx(c->pipe, NULL);
            DWORD n;
            GetOverlappedResult(c->pipe, &c->op, &n, TRUE);
            CloseHandle(c->pipe);
        }
        if (c->op.hEvent)
            CloseHandle(c->op.hEvent);
        if (c->state == WRITING)
            free(c->reply);
        *c = (Client){0};
    }
    if (held)
        CloseHandle(held);
    held = NULL;
}

static void CALLBACK expired(void *context, BOOLEAN fired) { ExitProcess(0); }

// Restrict pipe instances to the signed-in user. The PID in the name is verified by the driver.
static bool open_pipes(DWORD pid) {
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token))
        return false;
    union {
        TOKEN_USER user;
        BYTE space[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    } identity;
    DWORD size;
    BOOL ok = GetTokenInformation(token, TokenUser, &identity, sizeof(identity), &size);
    CloseHandle(token);
    if (!ok)
        return false;
    SECURITY_DESCRIPTOR security;
    BYTE acl[sizeof(ACL) + sizeof(ACCESS_ALLOWED_ACE) + SECURITY_MAX_SID_SIZE];
    PACL permissions = (PACL)acl;
    if (!InitializeAcl(permissions, sizeof(acl), ACL_REVISION) ||
        !AddAccessAllowedAce(permissions, ACL_REVISION, GENERIC_ALL, identity.user.User.Sid) ||
        !InitializeSecurityDescriptor(&security, SECURITY_DESCRIPTOR_REVISION) ||
        !SetSecurityDescriptorDacl(&security, TRUE, permissions, FALSE))
        return false;
    SECURITY_ATTRIBUTES attributes = {sizeof(attributes), &security, FALSE};
    WCHAR path[64];
    swprintf_s(path, 64, L"\\\\.\\pipe\\codevisor-drive-%lu", pid);
    for (int i = 0; i < CLIENTS; i++) {
        Client *c = &clients[i];
        c->op.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
        if (!c->op.hEvent)
            return false;
        c->pipe =
            CreateNamedPipeW(path, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (i ? 0 : FILE_FLAG_FIRST_PIPE_INSTANCE),
                             PIPE_REJECT_REMOTE_CLIENTS, CLIENTS, LIMIT, LIMIT, 0, &attributes);
        if (c->pipe == INVALID_HANDLE_VALUE)
            return false;
        connect_client(c);
    }
    return true;
}

uint64_t dev_tools_socket_open(const uint8_t *folder, uint64_t length, const uint8_t *name, uint64_t count,
                               uint64_t idle) {
    if (held)
        return 1;
    if (!length || length > 32700 || !count || count > 32)
        return 2;
    WCHAR path[32768];
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)folder, (int)length, path, 32700);
    if (!n)
        return 4;
    path[n] = 0;
    if (!CreateDirectoryW(path, NULL) && GetLastError() != ERROR_ALREADY_EXISTS)
        return 4;
    path[n++] = L'\\';
    for (size_t i = 0; i < count; i++) {
        if (!isalnum(name[i]) && name[i] != '-')
            return 4;
        path[n++] = name[i];
    }
    wcscpy_s(path + n, 32768 - n, L".lock");
    HANDLE lock = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS,
                              FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (lock == INVALID_HANDLE_VALUE)
        return 4;
    // Match std.sys.Fs.lock on Windows. Lock beyond EOF so readers can still read the PID.
    OVERLAPPED at = {.OffsetHigh = 0x7fffffff};
    if (!LockFileEx(lock, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &at)) {
        CloseHandle(lock);
        return 1;
    }
    held = lock;
    DWORD pid = GetCurrentProcessId(), written;
    char text[32];
    int bytes = sprintf_s(text, sizeof(text), "%lu\n", pid);
    idle_ms = (DWORD)idle * 1000;
    if (!open_pipes(pid) || !WriteFile(lock, text, bytes, &written, NULL) || !SetEndOfFile(lock) ||
        (idle_ms && !CreateTimerQueueTimer(&timer, NULL, expired, NULL, idle_ms, 0, WT_EXECUTEONLYONCE))) {
        dev_tools_socket_close();
        return 4;
    }
    return 0;
}
