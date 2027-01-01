// Tells a window once when there is something to read. A thread waits for all of them.
#define _GNU_SOURCE
#include "host.h"
#include <errno.h>
#include <fcntl.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <unistd.h>

typedef struct Watch {
    struct Watch *next;
    uint64_t id, host;
    int fd, own; // `own` is a second name for the file, so that two watches of one file don't meet.
    uint32_t event_kind;
    enum { WATCH_BY_KERNEL, WATCH_ALWAYS_READY } how; // A plain file always has something to read.
} Watch;

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static Watch *all;
static uint64_t last;
static int waits = -1;

static void tell(uint64_t host, uint32_t event_kind, int fd) {
    BORROW(w, host);
    if (!w) return;
    if (event_kind) window_push(w, (HostEvent){ .kind = event_kind, .a = fd, .t_ns = host_now() });
    else (void)eventfd_write(w->wake, 1u);
}

static void *watch(void *context) {
    (void)context;
    for (;;) {
        struct epoll_event ready;
        const int n = epoll_wait(waits, &ready, 1, -1);
        if (n < 0 && errno != EINTR) return NULL;
        if (n < 1) continue;
        pthread_mutex_lock(&mu);
        const Watch *w = all;
        while (w && w->id != ready.data.u64) w = w->next;
        const Watch found = w ? *w : (Watch){ 0 };
        pthread_mutex_unlock(&mu);
        if (found.id) tell(found.host, found.event_kind, found.fd);
    }
}
static void start(void) {
    pthread_t thread;
    waits = epoll_create1(EPOLL_CLOEXEC);
    if (waits >= 0 && pthread_create(&thread, NULL, watch, NULL) == 0) pthread_detach(thread);
}

uint64_t blood_ui_watch_fd(uint64_t host, int32_t fd, uint32_t event_kind) {
    BORROW(w, host);
    if (!w || fd < 0) return 0;
    (void)pthread_once(&once, start);
    Watch *one = calloc(1, sizeof *one);
    const int own = one ? fcntl(fd, F_DUPFD_CLOEXEC, 3) : -1;
    if (own < 0) {
        free(one);
        return 0;
    }
    pthread_mutex_lock(&mu);
    *one = (Watch){ .next = all, .id = ++last, .host = host, .fd = fd, .own = own, .event_kind = event_kind };
    all = one;
    struct epoll_event want = { .events = EPOLLIN | EPOLLRDHUP | EPOLLONESHOT, .data.u64 = one->id };
    if (epoll_ctl(waits, EPOLL_CTL_ADD, own, &want) != 0) one->how = WATCH_ALWAYS_READY;
    const Watch made = *one;
    pthread_mutex_unlock(&mu);
    if (made.how == WATCH_ALWAYS_READY) tell(host, event_kind, fd);
    return made.id;
}

uint64_t blood_ui_rearm_fd(uint64_t id) {
    pthread_mutex_lock(&mu);
    const Watch *w = all;
    while (w && w->id != id) w = w->next;
    const Watch found = w ? *w : (Watch){ 0 };
    struct epoll_event want = { .events = EPOLLIN | EPOLLRDHUP | EPOLLONESHOT, .data.u64 = id };
    const bool armed = w && (w->how == WATCH_ALWAYS_READY || epoll_ctl(waits, EPOLL_CTL_MOD, w->own, &want) == 0);
    pthread_mutex_unlock(&mu);
    if (armed && found.how == WATCH_ALWAYS_READY) tell(found.host, found.event_kind, found.fd);
    return armed;
}

static bool forget(uint64_t id, uint64_t host) {
    bool found = false;
    pthread_mutex_lock(&mu);
    for (Watch **at = &all; *at;) {
        Watch *w = *at;
        if (w->id != id && w->host != host) {
            at = &w->next;
            continue;
        }
        *at = w->next;
        if (w->how == WATCH_BY_KERNEL) (void)epoll_ctl(waits, EPOLL_CTL_DEL, w->own, NULL);
        close(w->own);
        free(w);
        found = true;
    }
    pthread_mutex_unlock(&mu);
    return found;
}
uint64_t blood_ui_unwatch_fd(uint64_t id) { return id && forget(id, 0u); }
void watches_forget(uint64_t host) { (void)forget(0u, host); }
