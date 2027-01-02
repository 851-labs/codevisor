// One copy of the app at a time, for ../host/app.blood. A lock keeps the second one out, however the first one ends. The
// second then asks it over the session bus to come to the front, with the token that the desktop gave for the click. It
// asks as the desktop itself asks an app, which others can do too.
#define _GNU_SOURCE
#include "bus.h"
#include "desktop.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#define APPLICATION "org.freedesktop.Application"
#define APPLICATION_PATH "/dev/codevisor/Codevisor"
#define LOOK_EVERY_US 50000u

static int lock = -1;

// ---- Links that the desktop opens with the app, the first before the others

enum { MOST_LINKS = 16, LONGEST_LINK = 8192 };
static struct { char *text; size_t size; } links[MOST_LINKS];
static uint32_t link_count;
static void drop_link(void) {
    free(links[0].text);
    memmove(links, links + 1, --link_count * sizeof *links);
}
static void keep_link(const char *text, size_t size) {
    char *copy = size && size <= LONGEST_LINK ? malloc(size) : NULL;
    if (!copy) return;
    memcpy(copy, text, size);
    if (link_count == MOST_LINKS) drop_link();
    links[link_count].text = copy;
    links[link_count++].size = size;
}
uint64_t blood_ui_app_take_link(uint8_t *out, uint64_t capacity) {
    if (!link_count) return 0;
    const size_t size = links[0].size;
    if (size > capacity) return size;
    memcpy(out, links[0].text, size);
    drop_link();
    return size;
}

// Each lock has its own. It isn't the path itself, which every program of this person could read there.
static void name_of(char out[static 64], const uint8_t *path, uint64_t len) {
    uint64_t hash = 14695981039346656037uLL;
    for (uint64_t i = 0; i < len; i++) hash = (hash ^ path[i]) * 1099511628211uLL;
    (void)snprintf(out, 64u, APP_ID ".At%016llx", (unsigned long long)hash);
}

// ---- The first copy

static DBusMessage *answer(DBusMessage *call) {
    const bool opens = dbus_message_is_method_call(call, APPLICATION, "Open");
    if (!opens && !dbus_message_is_method_call(call, APPLICATION, "Activate")) return NULL;
    const char *tokens[] = { "", "" };
    DBusMessageIter at, all, pair;
    bool has_more = dbus_message_iter_init(call, &at);
    if (opens && has_more && dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_ARRAY) {
        dbus_message_iter_recurse(&at, &all);
        for (const char *link; bus_takes(&all, DBUS_TYPE_STRING, &link);) keep_link(link, strlen(link));
        has_more = dbus_message_iter_next(&at);
    }
    if (has_more && dbus_message_iter_get_arg_type(&at) == DBUS_TYPE_ARRAY) {
        dbus_message_iter_recurse(&at, &all);
        for (; dbus_message_iter_get_arg_type(&all) == DBUS_TYPE_DICT_ENTRY; (void)dbus_message_iter_next(&all)) {
            const char *key;
            dbus_message_iter_recurse(&all, &pair);
            if (!bus_takes(&pair, DBUS_TYPE_STRING, &key)) continue;
            if (!strcmp(key, "activation-token")) (void)bus_text(pair, &tokens[0]);
            else if (!strcmp(key, "desktop-startup-id")) (void)bus_text(pair, &tokens[1]);
        }
    }
    app_reopens(*tokens[0] ? tokens[0] : tokens[1]);
    return dbus_message_new_method_return(call);
}

// ---- The second copy

static enum { ASKED_NOBODY, ASKED, CAME_FORWARD, NOBODY_THERE } other;
static void other_answers(void *context, DBusMessage *message) {
    (void)context;
    other = message ? CAME_FORWARD : NOBODY_THERE;
}
static bool has_answer(void) { return other != ASKED; }

// Whether the other copy showed itself. One that only starts has no name on the bus yet, and one that ends has none any
// more, so this is asked again.
static bool call_other(const char *name, const char *link, uint64_t until) {
    DBusConnection *bus = bus_session();
    DBusMessage *call = bus ? dbus_message_new_method_call(name, APPLICATION_PATH, APPLICATION, *link ? "Open" : "Activate") : NULL;
    if (!call) return false;
    dbus_message_set_auto_start(call, FALSE);
    DBusMessageIter at, all;
    dbus_message_iter_init_append(call, &at);
    if (*link) {
        (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "s", &all);
        (void)dbus_message_iter_append_basic(&all, DBUS_TYPE_STRING, &link);
        (void)dbus_message_iter_close_container(&at, &all);
    }
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &all);
    const char *const keys[][2] = { { "activation-token", "XDG_ACTIVATION_TOKEN" }, { "desktop-startup-id", "DESKTOP_STARTUP_ID" } };
    for (uint32_t i = 0; i < 2u; i++) {
        const char *token = getenv(keys[i][1]);
        if (token && dbus_validate_utf8(token, NULL)) bus_option(&all, keys[i][0], DBUS_TYPE_STRING, &token);
    }
    (void)dbus_message_iter_close_container(&at, &all);
    other = ASKED;
    bus_ask(bus, call, other_answers, NULL);
    dbus_connection_flush(bus);
    bus_wait(bus, has_answer, until);
    return other == CAME_FORWARD;
}

static bool is_own_file(int file) {
    struct stat is;
    return fstat(file, &is) == 0 && S_ISREG(is.st_mode) && is.st_uid == geteuid() && fchmod(file, S_IRUSR | S_IWUSR) == 0;
}

uint64_t blood_ui_app_claim(const uint8_t *path, uint64_t len, const uint8_t *link, uint64_t link_len, uint64_t wait_ms) {
    char file[PATH_MAX], name[64], opened[LONGEST_LINK + 1];
    if (!path || !len || len >= sizeof file || memchr(path, 0, len)) return 0;
    memcpy(file, path, len);
    file[len] = 0;
    name_of(name, path, len);
    const size_t size = link && link_len <= LONGEST_LINK ? link_len : 0;
    if (size) memcpy(opened, link, size);
    opened[size] = 0;
    // The bus would close the line for anything else.
    if (strlen(opened) != size || !dbus_validate_utf8(opened, NULL)) *opened = 0;
    const int held = open(file, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR);
    if (held < 0) return 0;
    if (!is_own_file(held)) { close(held); return 0; }
    const uint64_t until = blood_ui_probe_clock() + wait_ms * 1000000uLL;
    while (flock(held, LOCK_EX | LOCK_NB)) {
        const bool taken = errno == EWOULDBLOCK;
        // A copy that is about to end answers nothing, and then this one goes on in its place.
        if (!taken || call_other(name, opened, until) || blood_ui_probe_clock() >= until) {
            if (taken && !bus_session()) (void)fputs("Codevisor runs already. It can't be asked to show itself, because there is no session bus.\n", stderr);
            close(held);
            return taken ? UI_CLAIM_TAKEN : 0;
        }
        (void)usleep(LOOK_EVERY_US);
    }
    if (lock >= 0) close(lock);
    lock = held;
    keep_link(opened, strlen(opened));
    bus_answer_as(name, answer);
    return UI_CLAIM_ALONE;
}
