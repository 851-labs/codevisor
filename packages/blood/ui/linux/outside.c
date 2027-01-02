// Other apps that the person starts from a window: the browser for a link, and the file manager for a file. They come to
// the front only with a token, which the system gives to the window that the person used. It is asked for on the thread
// that polls, while the calls here come from a worker, which waits.
#define _GNU_SOURCE
#include "bus.h"
#include "cargo.h"
#include "desktop.h"
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>

#define OPENER "xdg-open"
#define FILES "org.freedesktop.FileManager1"
#define FILES_PATH "/org/freedesktop/FileManager1"
enum { TOKEN_MS = 1000, START_MS = 1500, FILES_MS = 5000 };
extern char **environ;

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t news;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static struct {
    enum { TOKEN_NONE, TOKEN_WANTED, TOKEN_ASKED, TOKEN_GIVEN } state;
    char text[256];
} token;

static void make_news(void) {
    pthread_condattr_t as;
    (void)pthread_condattr_init(&as);
    (void)pthread_condattr_setclock(&as, CLOCK_MONOTONIC);
    (void)pthread_cond_init(&news, &as);
    (void)pthread_condattr_destroy(&as);
}
static struct timespec in_ms(long ms) {
    struct timespec at;
    (void)clock_gettime(CLOCK_MONOTONIC, &at);
    at.tv_sec += ms / 1000;
    at.tv_nsec += ms % 1000 * 1000000;
    if (at.tv_nsec >= 1000000000) { at.tv_sec++; at.tv_nsec -= 1000000000; }
    return at;
}

// ---- The token

void outside_serve(void) {
    pthread_mutex_lock(&mu);
    const bool wanted = token.state == TOKEN_WANTED;
    if (wanted) token.state = TOKEN_ASKED;
    pthread_mutex_unlock(&mu);
    if (wanted && !desktop_asks_token()) outside_token("");
}
void outside_token(const char *text) {
    (void)pthread_once(&once, make_news);
    pthread_mutex_lock(&mu);
    if (token.state == TOKEN_ASKED) {
        (void)snprintf(token.text, sizeof token.text, "%s", text);
        token.state = TOKEN_GIVEN;
        (void)pthread_cond_broadcast(&news);
    }
    pthread_mutex_unlock(&mu);
}
// "" when nobody gives one in time. Then the system decides what becomes of the other app.
static void take_token(char *out, size_t cap) {
    pthread_mutex_lock(&mu);
    token.state = TOKEN_WANTED;
    token.text[0] = 0;
    pthread_mutex_unlock(&mu);
    desktop_nudge();
    const struct timespec until = in_ms(TOKEN_MS);
    pthread_mutex_lock(&mu);
    while (token.state != TOKEN_GIVEN && pthread_cond_timedwait(&news, &mu, &until) == 0) {}
    (void)snprintf(out, cap, "%s", token.text);
    token.state = TOKEN_NONE;
    pthread_mutex_unlock(&mu);
}

// ---- Starting a program

typedef struct {
    enum { RUN_GOES_ON, RUN_DID_IT, RUN_FAILED, RUN_LEFT } state; // Left: nobody waits for it any more.
    char *what, token[256];
} Run;
static void free_run(Run *r) { free(r->what); free(r); }

// What this process has, and the token under both names: an X11 app on Wayland knows only the older one.
static char **with_token(const char *text, char **own, size_t cap) {
    static const char *const names[] = { "XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID" };
    size_t count = 0u, n = 0u;
    while (environ[count]) count++;
    char **const all = calloc(count + 3u, sizeof *all);
    for (char **at = environ; all && *at; at++) {
        bool old = false;
        for (size_t i = 0; i < 2u; i++) old = old || (!strncmp(*at, names[i], strlen(names[i])) && (*at)[strlen(names[i])] == '=');
        if (!old) all[n++] = *at;
    }
    for (size_t i = 0; all && *text && i < 2u; i++) {
        (void)snprintf(own[i], cap, "%s=%s", names[i], text);
        all[n++] = own[i];
    }
    return all;
}
static pid_t start(const Run *r) {
    char first[300], second[300], *own[] = { first, second };
    char **const all = with_token(r->token, own, sizeof first);
    if (!all) return -1;
    posix_spawn_file_actions_t files;
    posix_spawnattr_t how;
    sigset_t usual, none;
    (void)posix_spawn_file_actions_init(&files);
    for (int i = 0; i < 3; i++) (void)posix_spawn_file_actions_addopen(&files, i, "/dev/null", O_RDWR, 0);
    (void)posix_spawnattr_init(&how);
    (void)sigemptyset(&none);
    (void)sigemptyset(&usual);
    (void)sigaddset(&usual, SIGPIPE);
    (void)posix_spawnattr_setsigmask(&how, &none);
    (void)posix_spawnattr_setsigdefault(&how, &usual);
    (void)posix_spawnattr_setflags(&how, POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
    pid_t child = -1;
    char *const words[] = { OPENER, r->what, NULL };
    if (posix_spawnp(&child, OPENER, &files, &how, words, all) != 0) child = -1;
    (void)posix_spawnattr_destroy(&how);
    (void)posix_spawn_file_actions_destroy(&files);
    free(all);
    return child;
}
static void *run(void *context) {
    Run *const r = context;
    const pid_t child = start(r);
    int status = -1;
    while (child > 0 && waitpid(child, &status, 0) < 0 && errno == EINTR) {}
    pthread_mutex_lock(&mu);
    const bool left = r->state == RUN_LEFT;
    r->state = child > 0 && WIFEXITED(status) && WEXITSTATUS(status) == 0 ? RUN_DID_IT : RUN_FAILED;
    (void)pthread_cond_broadcast(&news);
    pthread_mutex_unlock(&mu);
    if (left) free_run(r);
    return NULL;
}
// On a desktop that xdg-open doesn't know, it is the browser itself until that is closed. So whatever still runs after a
// moment has opened.
static bool open_with_system(const char *what, const char *with) {
    Run *const r = calloc(1, sizeof *r);
    if (!r) return false;
    r->what = strdup(what);
    (void)snprintf(r->token, sizeof r->token, "%s", with);
    pthread_attr_t alone;
    pthread_t thread;
    (void)pthread_attr_init(&alone);
    (void)pthread_attr_setdetachstate(&alone, PTHREAD_CREATE_DETACHED);
    const bool begun = r->what && pthread_create(&thread, &alone, run, r) == 0;
    (void)pthread_attr_destroy(&alone);
    if (!begun) { free_run(r); return false; }
    const struct timespec until = in_ms(START_MS);
    pthread_mutex_lock(&mu);
    while (r->state == RUN_GOES_ON && pthread_cond_timedwait(&news, &mu, &until) == 0) {}
    const bool goes_on = r->state == RUN_GOES_ON, good = goes_on || r->state == RUN_DID_IT;
    if (goes_on) r->state = RUN_LEFT;
    pthread_mutex_unlock(&mu);
    if (!goes_on) free_run(r);
    return good;
}

// ---- A file in its folder

// Every file manager answers to this name, and it marks the file. The line is the worker's own.
static bool mark_in_folder(const char *path, const char *with) {
    DBusConnection *const bus = dbus_bus_get_private(DBUS_BUS_SESSION, NULL);
    if (!bus) return false;
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    Bytes uri = { 0 };
    DBusError why = DBUS_ERROR_INIT;
    DBusMessage *const call = dbus_message_new_method_call(FILES, FILES_PATH, FILES, "ShowItems");
    DBusMessage *answer = NULL;
    if (call && bytes_add_uri(&uri, path) && bytes_add(&uri, "", 1u)) {
        const char *const one = (const char *)uri.at, *const *const all = &one;
        (void)dbus_message_append_args(call, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &all, 1, DBUS_TYPE_STRING, &with, DBUS_TYPE_INVALID);
        answer = dbus_connection_send_with_reply_and_block(bus, call, FILES_MS, &why);
    }
    // One that takes its time to start has the call already.
    const bool good = answer || dbus_error_has_name(&why, DBUS_ERROR_NO_REPLY);
    dbus_error_free(&why);
    if (answer) dbus_message_unref(answer);
    if (call) dbus_message_unref(call);
    bytes_free(&uri);
    dbus_connection_close(bus);
    dbus_connection_unref(bus);
    return good;
}

// ---- What a worker calls, one at a time

static pthread_mutex_t turn = PTHREAD_MUTEX_INITIALIZER;

// A web address, a folder or a file, with the app that the system has for it.
uint64_t blood_linux_open_outside(const uint8_t *what, uint64_t len) {
    (void)pthread_once(&once, make_news);
    char with[256], *const text = what && len ? words_copy((Words){ (const char *)what, len }) : NULL;
    // A word that starts with a dash would be an option.
    if (!text || *text == '-') { free(text); return 0; }
    pthread_mutex_lock(&turn);
    take_token(with, sizeof with);
    const bool good = open_with_system(text, with);
    pthread_mutex_unlock(&turn);
    free(text);
    return good;
}
// A file where it lies, marked in its folder where the file manager can do that.
uint64_t blood_linux_show_outside(const uint8_t *path, uint64_t len) {
    (void)pthread_once(&once, make_news);
    struct stat is;
    char with[256], *const text = path && len ? words_copy((Words){ (const char *)path, len }) : NULL;
    if (!text || *text != '/' || stat(text, &is) != 0) { free(text); return 0; }
    pthread_mutex_lock(&turn);
    take_token(with, sizeof with);
    bool good = mark_in_folder(text, with);
    if (!good) {
        char *const slash = strrchr(text, '/');
        slash[slash == text] = 0;
        good = open_with_system(text, with);
    }
    pthread_mutex_unlock(&turn);
    free(text);
    return good;
}
