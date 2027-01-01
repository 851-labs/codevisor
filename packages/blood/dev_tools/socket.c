// The private socket of `--listen`, for drive.blood. Clients come and go between two turns of the app's loop, on its
// thread. Nothing here waits for a client: one that sends half a line, reads nothing or dies costs a slot at most.
#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#else
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

// A client that is gone must not end the app with SIGPIPE.
#ifdef __APPLE__
enum { NO_SIGNAL = 0 };
static bool goes_without_signal(int fd) {
    int on = 1;
    return setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on) == 0;
}
// Lets everything of macOS that waits for the main thread run.
static void run_system(void) { (void)CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.0, false); }
#else
enum { NO_SIGNAL = MSG_NOSIGNAL };
static bool goes_without_signal(int fd) { (void)fd; return true; }
static void run_system(void) {}
#endif

enum { CLIENTS = 8, LONGEST_LINE = 65536 };
// What dev_tools_socket_open says. The numbers of `drive.blood`.
enum { OPENED = 0, IN_USE = 1, TOO_LONG = 2, NOT_PRIVATE = 3, FAILED = 4 };

typedef struct {
    int fd;
    char *in, *out;
    size_t got, len, sent;
    uint64_t heard;  // when it last said something, to know whom a new client can replace
    bool ended;      // it sends no more, but may still read
    bool leaves;     // closed once it has its answer
} Client;

static int g_listener = -1, g_lock = -1;
static Client g_clients[CLIENTS];
static int g_asker = -1;  // whose request the app works on
static uint64_t g_count;
static unsigned g_idle;
static char g_socket[sizeof(((struct sockaddr_un *)0)->sun_path)], g_held[1024];

static void drop(int i) {
    Client *c = &g_clients[i];
    if (c->in == NULL) return;
    close(c->fd);
    free(c->in);
    free(c->out);
    *c = (Client){ 0 };
    if (g_asker == i) g_asker = -1;
}

static size_t line_length(const Client *c) {
    const char *end = c->in ? memchr(c->in, '\n', c->got) : NULL;
    return end ? (size_t)(end - c->in) + 1u : 0u;
}

static void flush(int i) {
    Client *c = &g_clients[i];
    while (c->sent < c->len) {
        ssize_t n = send(c->fd, c->out + c->sent, c->len - c->sent, NO_SIGNAL);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return;
        if (n <= 0) { drop(i); return; }
        c->sent += (size_t)n;
    }
    c->len = c->sent = 0u;
    if (c->leaves) drop(i);
}

static void send_line(int i, const char *bytes, size_t len) {
    Client *c = &g_clients[i];
    char *grown = realloc(c->out, c->len + len + 1u);
    if (!grown) { drop(i); return; }
    c->out = grown;
    memcpy(c->out + c->len, bytes, len);
    c->out[c->len + len] = '\n';
    c->len += len + 1u;
    flush(i);
}

static void hear(int i) {
    Client *c = &g_clients[i];
    while (!c->ended && c->got < LONGEST_LINE) {
        ssize_t n = read(c->fd, c->in + c->got, LONGEST_LINE - c->got);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
        if (n < 0) { drop(i); return; }
        if (n == 0) { c->ended = true; break; }
        c->got += (size_t)n;
        c->heard = ++g_count;
    }
    if (c->got == LONGEST_LINE && line_length(c) == 0u && !c->leaves) {
        static const char why[] = "{\"ok\": false, \"error\": \"a request has 64 KB at most\"}";
        c->leaves = c->ended = true;
        c->got = 0u;
        // What it still sends would turn the close into an error for it.
        (void)shutdown(c->fd, SHUT_RD);
        send_line(i, why, sizeof why - 1u);
    }
}

static void welcome(void) {
    for (;;) {
        int fd = accept(g_listener, NULL, NULL);
        if (fd < 0) return;
        int at = -1;
        for (int i = 0; i < CLIENTS && (at < 0 || g_clients[at].in); i++) {
            if (!g_clients[i].in) at = i;
            else if (i != g_asker && (at < 0 || g_clients[i].heard < g_clients[at].heard)) at = i;
        }
        drop(at);
        char *in = malloc(LONGEST_LINE);
        if (!in || fcntl(fd, F_SETFL, O_NONBLOCK) != 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) != 0
            || !goes_without_signal(fd)) {
            free(in);
            close(fd);
            continue;
        }
        g_clients[at] = (Client){ .fd = fd, .in = in, .heard = ++g_count };
    }
}

// Lets the system run what waits for the main thread, then sleeps for up to `ms` or until a client wants
// something. Returns whether a request is there.
uint64_t dev_tools_socket_wait(uint64_t ms) {
    run_system();
    bool ready = false;
    struct pollfd fds[CLIENTS + 1];
    nfds_t n = 0;
    if (g_listener >= 0) fds[n++] = (struct pollfd){ .fd = g_listener, .events = POLLIN };
    for (int i = 0; i < CLIENTS; i++) {
        Client *c = &g_clients[i];
        if (!c->in) continue;
        if (g_asker < 0 && line_length(c) > 0u) ready = true;
        short events = (short)((c->ended || c->got == LONGEST_LINE ? 0 : POLLIN) | (c->len > c->sent ? POLLOUT : 0));
        // One that ended is left out, because its end would wake the loop again and again.
        if (events) fds[n++] = (struct pollfd){ .fd = c->fd, .events = events };
    }
    (void)poll(fds, n, ready ? 0 : (int)(ms > 1000u ? 1000u : ms));
    if (g_listener < 0) return 0u;
    welcome();
    ready = false;
    for (int i = 0; i < CLIENTS; i++) {
        if (!g_clients[i].in) continue;
        hear(i);
        if (g_clients[i].in && g_clients[i].len > 0u) flush(i);
        if (!g_clients[i].in) continue;
        if (line_length(&g_clients[i]) > 0u) ready = true;
        else if (g_clients[i].ended && i != g_asker && g_clients[i].len == 0u) drop(i);
    }
    return ready && g_asker < 0 ? 1u : 0u;
}

// Moves the next request to `out` without its line break and returns its length. Its client gets the next answer.
uint64_t dev_tools_socket_take(uint8_t *out, uint64_t cap) {
    if (g_asker >= 0) return 0u;
    int next = -1;
    for (int i = 0; i < CLIENTS; i++) {
        if (line_length(&g_clients[i]) > 0u && (next < 0 || g_clients[i].heard < g_clients[next].heard)) next = i;
    }
    if (next < 0) return 0u;
    Client *c = &g_clients[next];
    size_t whole = line_length(c), len = whole - 1u;
    if (len > cap) len = (size_t)cap;
    memcpy(out, c->in, len);
    c->got -= whole;
    memmove(c->in, c->in + whole, c->got);
    g_asker = next;
    if (g_idle) alarm(g_idle);
    // An empty line is a request too. It gets an answer like any other that makes no sense.
    if (len == 0u && cap > 0u) { out[0] = ' '; len = 1u; }
    return len;
}

void dev_tools_socket_answer(const uint8_t *bytes, uint64_t len) {
    int to = g_asker;
    g_asker = -1;
    if (to >= 0) send_line(to, (const char *)bytes, (size_t)len);
}

static void end_idle(int signal) {
    (void)signal;
    static const char why[] = "drive: nobody asked for anything for so long that the app has ended\n";
    (void)!write(STDERR_FILENO, why, sizeof why - 1u);
    unlink(g_socket);
    unlink(g_held);
    _exit(0);
}

// Opens `name`.sock in `folder`, which only this person can open, and holds `name`.lock while the app lives. The app
// ends once nobody asked for anything for `idle` seconds, even if its loop hangs.
uint64_t dev_tools_socket_open(const uint8_t *folder, uint64_t folder_len, const uint8_t *name, uint64_t name_len, uint64_t idle) {
    char where[900];
    struct sockaddr_un at = { .sun_family = AF_UNIX };
    if (g_listener >= 0) return FAILED;
    if (folder_len >= sizeof where || folder_len + name_len + sizeof "/.sock" > sizeof at.sun_path) return TOO_LONG;
    memcpy(where, folder, (size_t)folder_len);
    where[folder_len] = '\0';
    if (mkdir(where, 0700) != 0 && errno != EEXIST) return FAILED;
    struct stat st;
    if (lstat(where, &st) != 0) return FAILED;
    if (!S_ISDIR(st.st_mode) || st.st_uid != getuid() || (st.st_mode & 077) != 0) return NOT_PRIVATE;
    snprintf(at.sun_path, sizeof at.sun_path, "%s/%.*s.sock", where, (int)name_len, (const char *)name);
    snprintf(g_held, sizeof g_held, "%s/%.*s.lock", where, (int)name_len, (const char *)name);
    int lock = open(g_held, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (lock < 0) return FAILED;
    // `drive list` holds the lock for a moment to see whether anybody else does.
    for (int tries = 0; flock(lock, LOCK_EX | LOCK_NB) != 0; tries++) {
        if (tries == 20) { close(lock); return IN_USE; }
        usleep(5000);
    }
    (void)ftruncate(lock, 0);
    dprintf(lock, "%d\n", getpid());
    // Whoever had the name is gone, so the socket is a leftover.
    unlink(at.sun_path);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    mode_t mask = umask(0177);
    bool ok = fd >= 0 && fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 && fcntl(fd, F_SETFL, O_NONBLOCK) == 0
        && bind(fd, (struct sockaddr *)&at, sizeof at) == 0 && chmod(at.sun_path, 0600) == 0 && listen(fd, CLIENTS) == 0;
    umask(mask);
    if (!ok) {
        if (fd >= 0) close(fd);
        unlink(g_held);
        close(lock);
        return FAILED;
    }
    g_listener = fd;
    g_lock = lock;
    memcpy(g_socket, at.sun_path, sizeof g_socket);
    g_idle = (unsigned)idle;
    if (g_idle) {
        signal(SIGALRM, end_idle);
        alarm(g_idle);
    }
    return OPENED;
}

// Gives the last answers half a second to leave.
void dev_tools_socket_close(void) {
    if (g_listener < 0) return;
    alarm(0);
    unlink(g_socket);
    for (int i = 0; i < CLIENTS; i++) {
        struct pollfd one = { .fd = g_clients[i].fd, .events = POLLOUT };
        while (g_clients[i].in && g_clients[i].len > 0u && poll(&one, 1u, 500) > 0) flush(i);
        drop(i);
    }
    close(g_listener);
    unlink(g_held);
    close(g_lock);
    g_listener = g_lock = -1;
}
