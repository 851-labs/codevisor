// The host against a desktop of our own: this program answers on a private bus as the portals and the notices do, and
// looks at what arrives there and at what the app hears. Run it with test.sh. It needs no screen: its windows are on a
// Desktop that only takes notes.
#define _GNU_SOURCE
#include "bus.h"
#include "drag.h"
#include "portal.h"
#include "../mac/host_numbers_mac.h"
#include "../mac/ui_outlines.h"
#include <assert.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define WAIT_NS 5000000000uLL

// ---- The other side, on a thread of its own

static struct {
    pthread_mutex_t mu;
    pthread_cond_t ready;
    DBusConnection *bus;
    bool up;
    enum { CHOOSES_TWO, CHOOSES_NOTHING, REFUSES, FAILS_LATER } person;
    char heard[4096]; // The last call, as text.
    char paper[64]; // What it got to print.
    uint32_t items; // How often the tray heard of one.
} desk = { .mu = PTHREAD_MUTEX_INITIALIZER, .ready = PTHREAD_COND_INITIALIZER };

static void write_down(DBusMessageIter *at, char *out, size_t cap) {
    for (int type; (type = dbus_message_iter_get_arg_type(at)) != DBUS_TYPE_INVALID; dbus_message_iter_next(at)) {
        const size_t n = strlen(out);
        DBusBasicValue v = { 0 };
        if (dbus_type_is_container(type)) {
            DBusMessageIter in;
            dbus_message_iter_recurse(at, &in);
            write_down(&in, out, cap);
            continue;
        }
        dbus_message_iter_get_basic(at, &v);
        if (type == DBUS_TYPE_STRING || type == DBUS_TYPE_OBJECT_PATH) (void)snprintf(out + n, cap - n, "%s|", v.str);
        else if (type == DBUS_TYPE_BYTE) (void)snprintf(out + n, cap - n, "%c", v.byt ? v.byt : '|');
        else (void)snprintf(out + n, cap - n, "%u|", v.u32);
    }
}
static void add_setting(DBusMessageIter *groups, const char *group, const char *key, int type, const void *value) {
    DBusMessageIter one, pairs;
    (void)dbus_message_iter_open_container(groups, DBUS_TYPE_DICT_ENTRY, NULL, &one);
    (void)dbus_message_iter_append_basic(&one, DBUS_TYPE_STRING, &group);
    (void)dbus_message_iter_open_container(&one, DBUS_TYPE_ARRAY, "{sv}", &pairs);
    bus_option(&pairs, key, type, value);
    (void)dbus_message_iter_close_container(&one, &pairs);
    (void)dbus_message_iter_close_container(groups, &one);
}
static void send_settings(DBusMessage *call) {
    DBusMessage *answer = dbus_message_new_method_return(call);
    DBusMessageIter at, groups;
    const dbus_uint32_t dark = 1u;
    const dbus_int32_t twice = 350;
    const char *buttons = "close:minimize";
    dbus_message_iter_init_append(answer, &at);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sa{sv}}", &groups);
    add_setting(&groups, "org.freedesktop.appearance", "color-scheme", DBUS_TYPE_UINT32, &dark);
    add_setting(&groups, "org.gnome.desktop.wm.preferences", "button-layout", DBUS_TYPE_STRING, &buttons);
    add_setting(&groups, "org.gnome.desktop.peripherals.mouse", "double-click", DBUS_TYPE_INT32, &twice);
    (void)dbus_message_iter_close_container(&at, &groups);
    (void)dbus_connection_send(desk.bus, answer, NULL);
    dbus_message_unref(answer);
}
static void send_change(void) {
    DBusMessage *signal = dbus_message_new_signal(PORTAL_PATH, "org.freedesktop.portal.Settings", "SettingChanged");
    DBusMessageIter at, box, rgb;
    const char *group = "org.freedesktop.appearance", *key = "accent-color";
    const double red = 1.0, none = 0.0;
    dbus_message_iter_init_append(signal, &at);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_STRING, &group);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_STRING, &key);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_VARIANT, "(ddd)", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_STRUCT, NULL, &rgb);
    (void)dbus_message_iter_append_basic(&rgb, DBUS_TYPE_DOUBLE, &red);
    (void)dbus_message_iter_append_basic(&rgb, DBUS_TYPE_DOUBLE, &none);
    (void)dbus_message_iter_append_basic(&rgb, DBUS_TYPE_DOUBLE, &none);
    (void)dbus_message_iter_close_container(&box, &rgb);
    (void)dbus_message_iter_close_container(&at, &box);
    (void)dbus_connection_send(desk.bus, signal, NULL);
    dbus_message_unref(signal);
}
static void put_uris(DBusMessageIter *all) {
    const char *key = "uris", *uris[] = { "file:///tmp/a%20b/%C3%BC.png", "https://example.com/no", "file://here/c%25" };
    DBusMessageIter pair, box, list;
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_STRING, &key);
    (void)dbus_message_iter_open_container(&pair, DBUS_TYPE_VARIANT, "as", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_ARRAY, "s", &list);
    for (uint32_t i = 0; i < 3u; i++) (void)dbus_message_iter_append_basic(&list, DBUS_TYPE_STRING, &uris[i]);
    (void)dbus_message_iter_close_container(&box, &list);
    (void)dbus_message_iter_close_container(&pair, &box);
    (void)dbus_message_iter_close_container(all, &pair);
}
static void put_group(DBusMessageIter *all, const char *name, void (*put)(DBusMessageIter *group)) {
    DBusMessageIter pair, box, group;
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_STRING, &name);
    (void)dbus_message_iter_open_container(&pair, DBUS_TYPE_VARIANT, "a{sv}", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_ARRAY, "{sv}", &group);
    put(&group);
    (void)dbus_message_iter_close_container(&box, &group);
    (void)dbus_message_iter_close_container(&pair, &box);
    (void)dbus_message_iter_close_container(all, &pair);
}
static void put_print_settings(DBusMessageIter *group) {
    static const char *const all[][2] = { { "printer", "Kitchen" }, { "print-pages", "ranges" }, { "page-ranges", "0-2,4,6-5" }, { "duplex", "vertical" } };
    for (uint32_t i = 0; i < 4u; i++) bus_option(group, all[i][0], DBUS_TYPE_STRING, &all[i][1]);
}
static void put_sheet(DBusMessageIter *group) {
    static const struct { const char *name; double is; } all[] = { { "Width", 148.0 }, { "Height", 210.0 }, { "MarginTop", 20.0 }, { "MarginLeft", 15.0 } };
    for (uint32_t i = 0; i < 4u; i++) bus_option(group, all[i].name, DBUS_TYPE_DOUBLE, &all[i].is);
    bus_option(group, "Orientation", DBUS_TYPE_STRING, &(const char *){ "reverse_landscape" });
}
static void put_paper(DBusMessageIter *all) {
    put_group(all, "settings", put_print_settings);
    put_group(all, "page-setup", put_sheet);
    bus_option(all, "token", DBUS_TYPE_UINT32, &(dbus_uint32_t){ 77 });
}
static void put_nothing(DBusMessageIter *all) { (void)all; }
static void take_paper(DBusMessage *call) {
    DBusMessageIter at;
    int file = -1;
    (void)dbus_message_iter_init(call, &at);
    while (dbus_message_iter_get_arg_type(&at) != DBUS_TYPE_UNIX_FD) assert(dbus_message_iter_next(&at));
    dbus_message_iter_get_basic(&at, &file);
    const ssize_t size = read(file, desk.paper, sizeof desk.paper - 1u);
    desk.paper[size > 0 ? size : 0] = 0;
    close(file);
}
static void send_choice(DBusMessage *call, dbus_uint32_t how, void (*put)(DBusMessageIter *all)) {
    // As the portal names it: from the caller and its token.
    const char *token = strstr(desk.heard, "handle_token|");
    char name[64] = "", sender[64], path[256];
    (void)sscanf(token ? token : "", "handle_token|%63[^|]", name);
    (void)snprintf(sender, sizeof sender, "%s", dbus_message_get_sender(call) + 1);
    for (char *c = sender; *c; c++) if (*c == '.') *c = '_';
    (void)snprintf(path, sizeof path, PORTAL_PATH "/request/%s/%s", sender, name);
    const char *handle = path;
    DBusMessage *signal = dbus_message_new_signal(path, "org.freedesktop.portal.Request", "Response"), *answer = dbus_message_new_method_return(call);
    DBusMessageIter at, all;
    dbus_message_iter_init_append(signal, &at);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_UINT32, &how);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &all);
    put(&all);
    (void)dbus_message_iter_close_container(&at, &all);
    (void)dbus_message_append_args(answer, DBUS_TYPE_OBJECT_PATH, &handle, DBUS_TYPE_INVALID);
    // Before the answer, which the portal doesn't promise not to do.
    (void)dbus_connection_send(desk.bus, signal, NULL);
    (void)dbus_connection_send(desk.bus, answer, NULL);
    dbus_message_unref(signal);
    dbus_message_unref(answer);
}
static void send_click(DBusMessage *call) {
    static dbus_uint32_t last = 6u;
    const dbus_uint32_t number = ++last;
    const char *token = "token-of-the-click", *action = "default";
    DBusMessage *answer = dbus_message_new_method_return(call);
    (void)dbus_message_append_args(answer, DBUS_TYPE_UINT32, &number, DBUS_TYPE_INVALID);
    (void)dbus_connection_send(desk.bus, answer, NULL);
    dbus_message_unref(answer);
    for (uint32_t i = 0; i < 2u; i++) {
        DBusMessage *signal = dbus_message_new_signal("/org/freedesktop/Notifications", "org.freedesktop.Notifications", i ? "ActionInvoked" : "ActivationToken");
        (void)dbus_message_append_args(signal, DBUS_TYPE_UINT32, &number, DBUS_TYPE_STRING, i ? &action : &token, DBUS_TYPE_INVALID);
        (void)dbus_connection_send(desk.bus, signal, NULL);
        dbus_message_unref(signal);
    }
}
static DBusHandlerResult serve(DBusConnection *bus, DBusMessage *call, void *context) {
    (void)context;
    if (dbus_message_get_type(call) != DBUS_MESSAGE_TYPE_METHOD_CALL) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    const char *member = dbus_message_get_member(call);
    DBusMessageIter at;
    pthread_mutex_lock(&desk.mu);
    (void)snprintf(desk.heard, sizeof desk.heard, "%s|", member);
    if (dbus_message_iter_init(call, &at)) write_down(&at, desk.heard, sizeof desk.heard);
    if (!strcmp(member, "ReadAll")) { send_settings(call); send_change(); }
    else if (!strcmp(member, "Notify")) send_click(call);
    else if (!strcmp(member, "RegisterStatusNotifierItem")) desk.items++;
    else if (!strcmp(member, "CloseNotification")) {
        uint32_t number, reason = 3;
        assert(dbus_message_get_args(call, NULL, DBUS_TYPE_UINT32, &number, DBUS_TYPE_INVALID));
        DBusMessage *signal = dbus_message_new_signal("/org/freedesktop/Notifications", "org.freedesktop.Notifications", "NotificationClosed");
        (void)dbus_message_append_args(signal, DBUS_TYPE_UINT32, &number, DBUS_TYPE_UINT32, &reason, DBUS_TYPE_INVALID);
        (void)dbus_connection_send(bus, signal, NULL);
        dbus_message_unref(signal);
    }
    else if (desk.person == REFUSES) {
        DBusMessage *no = dbus_message_new_error(call, DBUS_ERROR_UNKNOWN_INTERFACE, "No such interface");
        (void)dbus_connection_send(bus, no, NULL);
        dbus_message_unref(no);
    } else if (!strcmp(member, "Print")) {
        take_paper(call);
        send_choice(call, desk.person == FAILS_LATER ? 2u : 0u, put_nothing);
    } else send_choice(call, desk.person == CHOOSES_NOTHING, strcmp(member, "PreparePrint") ? put_uris : put_paper);
    pthread_mutex_unlock(&desk.mu);
    return DBUS_HANDLER_RESULT_HANDLED;
}
static void *other_side(void *context) {
    (void)context;
    DBusConnection *bus = dbus_bus_get_private(DBUS_BUS_SESSION, NULL);
    assert(bus);
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    (void)dbus_connection_add_filter(bus, serve, NULL, NULL);
    assert(dbus_bus_request_name(bus, PORTAL, 0u, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    assert(dbus_bus_request_name(bus, "org.freedesktop.Notifications", 0u, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    assert(dbus_bus_request_name(bus, "org.kde.StatusNotifierWatcher", DBUS_NAME_FLAG_ALLOW_REPLACEMENT, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    pthread_mutex_lock(&desk.mu);
    desk.bus = bus;
    desk.up = true;
    pthread_cond_signal(&desk.ready);
    pthread_mutex_unlock(&desk.mu);
    while (dbus_connection_read_write_dispatch(bus, -1)) {}
    return NULL;
}

// ---- This side

static char raised[128];
static void note_raise(Window *w, const char *token) { (void)w; (void)snprintf(raised, sizeof raised, "%s", token); }
static const char *note_foreign(Window *w) { (void)w; return "x11:2a"; }
static void nothing(Window *w) { (void)w; }
// What another app has on every board, one type and its bytes.
static struct { const char *type, *text; } other_app;
static const char *const *note_types(Board board, uint32_t *count) { (void)board; *count = other_app.type ? 1u : 0u; return &other_app.type; }
static uint8_t *note_read(Board board, const char *type, size_t *len) {
    (void)board;
    assert(other_app.type && !strcmp(type, other_app.type));
    *len = strlen(other_app.text);
    return (uint8_t *)strdup(other_app.text);
}
static bool note_write(Board board, const Cargo *cargo) { (void)board; (void)cargo; return true; }
static struct { uint32_t ways; DragWay first; } lent_as;
static bool note_drag(Window *w, uint32_t ways, DragWay first, const DragPicture *picture) { (void)w; (void)picture; lent_as = (typeof(lent_as)){ ways, first }; return true; }
static DragWay answered;
static void note_answer(Window *w, DragWay way, uint32_t ways) { (void)w; assert(!way || ways & way); answered = way; }
static bool note_changes(void) { return true; }
static void no_caret(Window *w, CaretNews news) { (void)w; (void)news; }
static void no_cursor(Window *w, uint32_t cursor) { (void)w; (void)cursor; }
static float no_screen(const Window *w) { (void)w; return 0.0f; }
static void note_move(Window *w);
static const Desktop notes = {
    .clipboard_changes = note_changes, .caret = no_caret, .point = no_cursor, .refresh_hz = no_screen,
    .raise = note_raise, .foreign = note_foreign, .close = nothing, .limit = nothing,
    .move = note_move, .types = note_types, .read = note_read, .write = note_write, .drag = note_drag, .answer = note_answer,
};

static HostEvent last_of(uint64_t host, uint32_t kind) {
    HostEvent all[64], found = { 0 };
    const uint64_t n = blood_ui_drain(host, all, 64u);
    for (uint64_t i = 0; i < n; i++) if (all[i].kind == kind) found = all[i];
    return found;
}
static uint64_t waiting_host;
static HostEvent came;
static bool dialog_answered(void) { came = last_of(waiting_host, UI_INBOX_EV_MENU); return came.kind != 0u; }
static bool was_raised(void) { return raised[0] != 0; }
static bool has_accent(void) { return settings()->accent[3] > 0.0f; }

static void put(uint8_t *out, size_t *at, const char *text) {
    const uint32_t n = (uint32_t)strlen(text);
    for (uint32_t i = 0; i < 4u; i++) out[(*at)++] = (uint8_t)(n >> 8u * i);
    memcpy(out + *at, text, n);
    *at += n;
}
static void be(typeof(desk.person) person) {
    pthread_mutex_lock(&desk.mu);
    desk.person = person;
    desk.paper[0] = 0;
    pthread_mutex_unlock(&desk.mu);
}
// Asks for files and gives what the app hears.
static HostEvent ask(uint64_t host, uint8_t how, uint32_t token, typeof(desk.person) person) {
    uint8_t wire[256] = { how };
    size_t n = 1u;
    put(wire, &n, "Add pictures");
    put(wire, &n, "Add");
    put(wire, &n, "/tmp/a b");
    put(wire, &n, "new.png");
    put(wire, &n, "png");
    be(person);
    assert(blood_ui_ask(host, 3u, token, wire, n));
    waiting_host = host;
    bus_wait(bus_session(), dialog_answered, blood_ui_probe_clock() + WAIT_NS);
    return came;
}
static bool heard(const char *what) {
    pthread_mutex_lock(&desk.mu);
    const bool is = strstr(desk.heard, what) != NULL;
    if (!is) (void)fprintf(stderr, "not in: %s\n", desk.heard);
    pthread_mutex_unlock(&desk.mu);
    return is;
}

static void test_settings(uint64_t host) {
    float colors[128];
    BORROW(w, host);
    const uint64_t flags = blood_ui_look(host, colors, 128u);
    assert(flags & LOOK_DARK && (flags >> 32 & 0xFFFFu) == 350u && !w->light);
    assert((flags >> 48 & 15u) == 1u && (flags >> 52 & 15u) == 1u);
    bus_wait(bus_session(), has_accent, blood_ui_probe_clock() + WAIT_NS);
    assert(last_of(host, UI_EV_LOOK).kind);
    (void)blood_ui_look(host, colors, 128u);
    // White words must be readable on it.
    assert(colors[19 * 4] > 0.9f && colors[19 * 4 + 1] == 0.0f && colors[19 * 4 + 3] == 1.0f && colors[4 * 4 + 3] == 0.0f);
    assert(blood_ui_set_appearance(host, APPEARANCE_LIGHT) && !(blood_ui_look(host, colors, 128u) & LOOK_DARK));
    assert(blood_ui_set_appearance(host, APPEARANCE_SYSTEM) && blood_ui_look(host, colors, 128u) & LOOK_DARK);
}
static void test_files(uint64_t host) {
    HostEvent e = ask(host, 2u | 8u, 41u, CHOOSES_TWO);
    assert(e.mods == 3u && e.a == 1 && e.b == 41);
    assert(heard("OpenFile|x11:2a|Add pictures|") && heard("accept_label|Add|") && heard("multiple|1|directory|0|") && heard("current_folder|/tmp/a b|") && heard("filters|Supported Files|0|*.[pP][nN][gG]|"));
    uint8_t paths[256];
    const uint64_t n = blood_ui_answers(host, 41u, NULL, 0u);
    assert(n == 4u + strlen("/tmp/a b/\xC3\xBC.png") + 4u + strlen("/c%") && blood_ui_answers(host, 41u, paths, sizeof paths) == n);
    assert(!memcmp(paths + 4, "/tmp/a b/\xC3\xBC.png", 15u) && !memcmp(paths + n - 3u, "/c%", 3u) && !blood_ui_answers(host, 41u, NULL, 0u));
    e = ask(host, 1u, 42u, CHOOSES_NOTHING);
    assert(e.a == 0 && e.b == 42 && heard("SaveFile|") && heard("current_name|new.png|") && !blood_ui_answers(host, 42u, NULL, 0u));
    e = ask(host, 4u, 43u, REFUSES);
    assert(e.a == 0 && e.b == 43 && heard("directory|1|"));
}
static bool heard_close(void) {
    pthread_mutex_lock(&desk.mu);
    const bool closed = strstr(desk.heard, "CloseNotification|10|") != NULL;
    pthread_mutex_unlock(&desk.mu);
    return closed;
}
static void test_notices(uint64_t host) {
    BORROW(w, host);
    w->focus = WINDOW_FOCUSED;
    assert(!blood_ui_ask(host, 8u, 0u, (const uint8_t *)"Done", 4u));
    w->focus = WINDOW_BLURRED;
    assert(blood_ui_ask(host, 8u, 0u, (const uint8_t *)"Done", 4u));
    bus_wait(bus_session(), was_raised, blood_ui_probe_clock() + WAIT_NS);
    assert(!strcmp(raised, "token-of-the-click") && heard("|Done|") && heard("desktop-entry|" APP_ID "|"));
    Bytes wire = {0};
    assert(bytes_add_text(&wire, "Chat finished", 13) && bytes_add_text(&wire, "A & B < C", 9));
    assert(bytes_add_text(&wire, "message", 7));
    assert(!blood_ui_ask(host, ASK_BANNER, 30, wire.at, wire.len - 1));
    for (uint64_t key = 30; key <= 31; ++key) {
        raised[0] = 0;
        assert(blood_ui_ask(host, ASK_BANNER, key, wire.at, wire.len));
        bus_wait(bus_session(), was_raised, blood_ui_probe_clock() + WAIT_NS);
        assert(was_raised() && heard("|Chat finished|A &amp; B &lt; C|") && heard("sound-name|message|"));
    }
    const uint64_t first = blood_ui_ask(host, ASK_OPENED, 0, NULL, 0);
    const uint64_t second = blood_ui_ask(host, ASK_OPENED, 0, NULL, 0);
    assert((first == 30 && second == 31) || (first == 31 && second == 30));
    assert(!blood_ui_ask(host, ASK_OPENED, 0, NULL, 0));
    // The desktop hasn't yet returned a number. Withdraw anyway and ignore even an immediate click.
    raised[0] = 0;
    assert(blood_ui_ask(host, ASK_BANNER, 32, wire.at, wire.len));
    (void)blood_ui_ask(host, ASK_WITHDRAW, 32, NULL, 0);
    bus_wait(bus_session(), heard_close, blood_ui_probe_clock() + WAIT_NS);
    assert(heard_close() && !was_raised() && !blood_ui_ask(host, ASK_OPENED, 0, NULL, 0));
    bytes_free(&wire);
}
static void test_uris(void) {
    char out[16];
    Bytes uri = { 0 };
    assert(bytes_add_uri(&uri, "/a b/\xC3\xBC%") && uri.len == strlen("file:///a%20b/%C3%BC%25") && !memcmp(uri.at, "file:///a%20b/%C3%BC%25", uri.len));
    assert(path_of_uri((const char *)uri.at, uri.len, out, sizeof out) == 8u && !strcmp(out, "/a b/\xC3\xBC%"));
    bytes_free(&uri);
    assert(path_of_uri("file:///a", 9u, out, sizeof out) == 2u && !strcmp(out, "/a"));
    assert(!path_of_uri("file:///a%0", 11u, out, sizeof out) && !path_of_uri("file:///a%00", 12u, out, sizeof out) && !path_of_uri("http://a/b", 10u, out, sizeof out));
    assert(!path_of_uri("file:///far-too-long-for-it", 27u, out, sizeof out) && !path_of_uri("file://", 7u, out, sizeof out));
}

static bool holds(const Bytes *b, const char *text) { return b && b->len >= strlen(text) && memmem(b->at, b->len, text, strlen(text)); }
// The one parcel that the app reads from `from`, and its source.
static ParcelHead parcel_from(uint64_t host, uint32_t from, char *source, size_t cap) {
    uint8_t wire[1024];
    const uint64_t len = blood_ui_parcels(host, from, NULL, 0u);
    ParcelHead p = { 0 };
    *source = 0;
    if (!len) return p;
    assert(len <= sizeof wire && blood_ui_parcels(host, from, wire, sizeof wire) == len);
    Wire w = wire_of(wire, len);
    (void)wire_struct(&w, &p, sizeof p);
    const Words words = wire_words(&w);
    assert(w.state == WIRE_GOOD && words.len < cap);
    memcpy(source, words.at, words.len);
    source[words.len] = 0;
    return p;
}
static const char two_pixels[] = "P6 2 1 255\n\x7F\1\1\1\1\x7F"; // A picture.
static void test_cargo(const char *folder) {
    char path[256], out[256];
    (void)snprintf(path, sizeof path, "%s/a b.ppm", folder);
    FILE *file = fopen(path, "w");
    assert(file && fputs(two_pixels, file) >= 0 && !fclose(file));
    Cargo *c = cargo_create();
    assert(c && cargo_add_file(c, path) && cargo_add_file(c, "/c"));
    assert(holds(cargo_read(c, TYPE_FILES), "/a%20b.ppm\r\nfile:///c") && holds(cargo_read(c, "UTF8_STRING"), "/a b.ppm\n/c") && !cargo_read(c, TYPE_PNG));
    cargo_free(c);
    c = cargo_create();
    const char *types[CARGO_TYPES];
    assert(c && cargo_add_picture(c, open(path, O_RDONLY | O_CLOEXEC), "../x/Sky.jpeg", PICTURE_WITH_FILE) && cargo_types(c, types) == 2u);
    // It is read from what was open then.
    assert(!remove(path) && holds(cargo_read(c, TYPE_PNG), "\x89PNG"));
    const Bytes *address = cargo_read(c, TYPE_FILES);
    size_t n = address ? path_of_uri((const char *)address->at, strcspn((const char *)address->at, "\r\n"), out, sizeof out) : 0u;
    assert(n && !strcmp(strrchr(out, '/'), "/-x-Sky.png") && !access(out, R_OK));
    cargo_free(c);
    c = cargo_create();
    assert(c && cargo_add_content(c, "a ä.bin", "\0\1", 2u) && cargo_types(c, types) == 1u && (address = cargo_read(c, TYPE_FILES)));
    n = path_of_uri((const char *)address->at, strcspn((const char *)address->at, "\r\n"), out, sizeof out);
    assert(n && !strcmp(strrchr(out, '/'), "/a ä.bin") && !access(out, R_OK));
    cargo_free(c);
    c = cargo_create();
    assert(c && cargo_add_picture(c, open("/dev/null", O_RDONLY | O_CLOEXEC), "no", PICTURE_ALONE) && !cargo_read(c, TYPE_PNG));
    cargo_free(c);
}
static void test_clipboard(uint64_t host) {
    static const char *const markers[] = {
        "org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType", "org.nspasteboard.AutoGeneratedType",
        "x-kde-passwordManagerHint", "text/uri-list", NULL
    };
    for (const char *const *p = markers; *p; ++p) {
        Cargo *item = cargo_create();
        assert(item && cargo_add(item, "text/plain", (const uint8_t *)"draft", 5));
        board_keep(BOARD_CLIPBOARD, item);
        assert(blood_ui_clipboard_shareable(host));
        assert(cargo_add(item, *p, (const uint8_t *)"1", 1));
        assert(!blood_ui_clipboard_shareable(host));
        // Explicit local Paste still works.
        assert(blood_ui_clipboard_read(host, NULL, 0) == 5);
        board_keep(BOARD_CLIPBOARD, NULL);
    }
    const uint64_t before = blood_ui_clipboard_revision(host);
    assert(before && blood_ui_clipboard_revision(host) == before);
    char source[256];
    uint8_t text[16];
    assert(blood_ui_clipboard_write(host, (const uint8_t *)"own", 3u) && blood_ui_clipboard_read(host, NULL, 0u) == 3u);
    const uint64_t ours = blood_ui_clipboard_revision(host);
    assert(ours != before);
    clipboard_changed();
    assert(blood_ui_clipboard_revision(host) != ours);
    board_keep(BOARD_CLIPBOARD, NULL);
    other_app = (typeof(other_app)){ "STRING", "theirs" };
    assert(blood_ui_clipboard_read(host, NULL, 0u) == 6u && blood_ui_clipboard_read(host, text, sizeof text) == 6u && !memcmp(text, "theirs", 6u));
    assert(!parcel_from(host, UI_PARCELS_CLIPBOARD, source, sizeof source).kind && !*source);
    other_app = (typeof(other_app)){ TYPE_FILES, "# from a file manager\r\nfile:///etc/\r\n" };
    const ParcelHead p = parcel_from(host, UI_PARCELS_CLIPBOARD, source, sizeof source);
    assert(p.kind == UI_PARCEL_FOLDER && p.state == UI_PARCEL_READY && !strcmp(source, "file:/etc"));
}
static void test_selected(uint64_t host) {
    Settings *const now = (Settings *)settings();
    uint8_t text[16];
    assert(blood_ui_clipboard_write(host, (const uint8_t *)"copied", 6u) && blood_ui_selected_write(host, (const uint8_t *)"own", 3u));
    assert(blood_ui_selected_read(host, NULL, 0u) == 3u && blood_ui_selected_read(host, text, sizeof text) == 3u && !memcmp(text, "own", 3u));
    assert(blood_ui_clipboard_read(host, NULL, 0u) == 6u);
    board_keep(BOARD_SELECTION, NULL);
    other_app = (typeof(other_app)){ "STRING", "theirs" };
    assert(blood_ui_selected_read(host, NULL, 0u) == 6u);
    now->middle_in_text = MIDDLE_DOES_NOTHING;
    assert(!blood_ui_selected_read(host, NULL, 0u) && blood_ui_selected_write(host, (const uint8_t *)"still told", 10u));
    now->middle_in_text = MIDDLE_PASTES;
    assert(blood_ui_selected_read(host, NULL, 0u) == 10u);
    board_keep(BOARD_SELECTION, NULL);
}
// ---- Fingers

#include "../touch_test.inc"
static struct { uint32_t count; HostEvent first, last; } felt; // Of clicks and scrolling.
static void feel(uint64_t host) {
    HostEvent all[64];
    const uint64_t n = blood_ui_drain(host, all, 64u);
    felt = (typeof(felt)){ 0 };
    for (uint64_t i = 0; i < n; i++) {
        if (all[i].kind != UI_INBOX_EV_DOWN && all[i].kind != UI_INBOX_EV_UP && all[i].kind != UI_INBOX_EV_SCROLL) continue;
        if (!felt.count++) felt.first = all[i];
        felt.last = all[i];
    }
}
static bool felt_click(uint64_t host, uint32_t button) {
    feel(host);
    return felt.count == 2u && felt.first.kind == UI_INBOX_EV_DOWN && felt.last.kind == UI_INBOX_EV_UP && felt.last.mods == button << UI_BUTTON_SHIFT;
}
static void tap_at(uint64_t host, uint32_t id, float x, float y) {
    BORROW(w, host);
    touch_down(w, id, x, y);
    touch_up(id);
}
static uint32_t window_moves;
static void note_move(Window *w) { (void)w; window_moves++; }
static void test_fingers(uint64_t host) {
    BORROW(w, host);
    feel(host);
    tap_at(host, 7u, 20.0f, 100.0f);
    assert(felt_click(host, UI_BUTTON_LEFT) && felt.last.a == 320 && felt.last.b == 1600 && !touch_window(7u));
    // It rested for long enough.
    touch_down(w, 7u, 20.0f, 100.0f);
    assert(touch_due() == w->touch.since + TOUCH_REST_MS * 1000000uLL);
    touch_run(w->touch.since);
    assert(touch_due() != UINT64_MAX);
    touch_run(touch_due());
    assert(touch_due() == UINT64_MAX);
    touch_up(7u);
    assert(felt_click(host, UI_BUTTON_RIGHT));
    // A quick one glides on, and the next finger stops that without a click.
    touch_down(w, 7u, 20.0f, 150.0f);
    for (float y = 140.0f; y > 60.0f; y -= 10.0f) { touch_move(7u, 20.0f, y); usleep(4000); }
    touch_up(7u);
    feel(host);
    assert(felt.first.kind == UI_INBOX_EV_SCROLL && w->glide.state == GLIDE_RUNS);
    tap_at(host, 8u, 20.0f, 100.0f);
    assert(w->glide.state == GLIDE_NONE && (feel(host), !felt.count));
    tap_at(host, 8u, 20.0f, 100.0f);
    assert(felt_click(host, UI_BUTTON_LEFT));
    // The toolbar doesn't scroll, and the window goes with the finger once the app has seen that nothing is there.
    touch_down(w, 9u, 60.0f, 20.0f);
    touch_move(9u, 70.0f, 20.0f);
    feel(host);
    assert(felt.count == 1u && felt.first.kind == UI_INBOX_EV_DOWN && blood_ui_move_window(host) && !window_moves);
    touch_move(9u, 80.0f, 20.0f);
    assert(window_moves == 1u && !w->held && !w->touch.fingers && !touch_window(9u));
    touch_up(9u);
    feel(host);
    assert(!felt.count);
    tap_at(host, 9u, 20.0f, 100.0f);
    assert(felt_click(host, UI_BUTTON_LEFT));
    // The system takes them all.
    touch_down(w, 1u, 20.0f, 100.0f);
    touch_down(w, 2u, 60.0f, 100.0f);
    assert(w->touch.fingers == 2u && touch_window(2u) == w);
    touch_lost();
    assert(!w->touch.fingers && !touch_window(1u) && w->touch.now.kind == NO_TOUCH && (feel(host), !felt.count));
}

// ---- Drops

static uint32_t drop_seen(uint64_t host) { return last_of(host, UI_EV_DROP).mods; }
static void test_drops(uint64_t host) {
    char source[256];
    BORROW(w, host);
    other_app = (typeof(other_app)){ TYPE_FILES, "file:///etc/hosts" };
    // Nothing is read before it lands, and the app answers once for as long as nothing changes.
    assert(!drag_over(w, 10.0f, 20.0f, WAY_COPY | WAY_MOVE, ASKS_NOTHING) && (drop_seen(host) & 7u) == UI_DROP_OVER);
    assert(parcel_from(host, UI_PARCELS_OVER, source, sizeof source).state == UI_PARCEL_LISTED && !strcmp(source, "file:/etc/hosts"));
    assert(drag_way() == WAY_NONE && blood_ui_answer_drop(host, UI_TAKES_MOVE | UI_TAKES_PATHS) && answered == WAY_MOVE);
    assert(drag_over(w, 10.0f, 20.0f, WAY_COPY | WAY_MOVE, ASKS_NOTHING) && drag_way() == WAY_MOVE && !drop_seen(host));
    // The person holds Ctrl: an app that would still move the files doesn't get them.
    assert(!drag_over(w, 10.0f, 20.0f, WAY_COPY | WAY_MOVE, ASKS_COPY) && drop_seen(host) & UI_DROP_OPT && drag_way() == WAY_NONE);
    assert(blood_ui_answer_drop(host, UI_TAKES_COPY | UI_TAKES_PATHS) && answered == WAY_COPY && drag_lands(w) == WAY_COPY);
    assert((drop_seen(host) & 7u) == UI_DROP_LAND && parcel_from(host, UI_PARCELS_LANDED, source, sizeof source).state == UI_PARCEL_READY);
    assert(!blood_ui_answer_drop(host, UI_TAKES_COPY) && drag_lands(w) == WAY_NONE && !drop_seen(host));
    // Where the app takes nothing, nothing lands.
    (void)drag_over(w, 10.0f, 20.0f, WAY_COPY, ASKS_NOTHING);
    assert(blood_ui_answer_drop(host, UI_TAKES_NOT) && answered == WAY_NONE && drag_lands(w) == WAY_NONE && (drop_seen(host) & 7u) == UI_DROP_LEAVE);
}
// A web page in the right half of the window.
static struct { GuestDrag over; char files[64], found[16], pasted[16]; uint32_t drags, lent_as; GuestFinger finger; uint32_t touches, points; GuestPointer pointer; bool has_keys; } page;
static void page_hears(void *guest, const GuestDrag *over, const GuestLoad *load) {
    (void)guest;
    page.over = *over;
    page.drags++;
    if (load) (void)snprintf(page.files, sizeof page.files, "%.*s", (int)load->files_size, (const char *)load->files);
}
static void page_lent(void *guest, uint32_t way, float x, float y) { (void)guest; (void)x; (void)y; page.lent_as = way; }
static void page_lies(void *guest, uint32_t width, uint32_t height, float scale, float each_second) { (void)guest; (void)width; (void)height; (void)scale; (void)each_second; }
static void page_has(void *guest, bool has) { (void)guest; (void)has; }
static void page_keyed(void *guest, bool has) { (void)guest; page.has_keys = has; }
static void page_touched(void *guest, const GuestFinger *what) { (void)guest; page.finger = *what; page.touches++; }
static void page_points(void *guest, const GuestPointer *what) { (void)guest; page.pointer = *what; page.points++; }
static void page_finds(void *guest, const GuestCopy *copy) { (void)guest; (void)snprintf(page.found, sizeof page.found, "%.*s", (int)copy->text_size, (const char *)copy->text); }
static void page_pastes(void *guest, const GuestCopy *copy) { (void)guest; (void)snprintf(page.pasted, sizeof page.pasted, "%.*s", (int)copy->text_size, (const char *)copy->text); }
static bool pastes_in_page(Window *w, const char *text) {
    page.pasted[0] = 0;
    assert(guests_button(w, UI_BUTTON_MIDDLE, true) && guests_button(w, UI_BUTTON_MIDDLE, false));
    return !strcmp(page.pasted, text);
}
static void test_selected_in_page(uint64_t host, uint32_t slot) {
    Settings *const now = (Settings *)settings();
    BORROW(w, host);
    w->at_x = 160.0f;
    w->at_y = 20.0f;
    page.found[0] = 0;
    assert(blood_ui_clipboard_write(host, (const uint8_t *)"copied", 6u) && blood_ui_selected_write(host, (const uint8_t *)"picked", 6u));
    assert(pastes_in_page(w, "picked") && !page.found[0]);
    // It has the clipboard again before anything else could paste.
    assert(guests_button(w, UI_BUTTON_LEFT, true) && !strcmp(page.found, "copied") && guests_button(w, UI_BUTTON_LEFT, false));
    guest_points_as(slot, GUEST_HAND);
    assert(pastes_in_page(w, ""));
    guest_points_as(slot, GUEST_ARROW);
    now->middle_in_text = MIDDLE_DOES_NOTHING;
    assert(pastes_in_page(w, ""));
    now->middle_in_text = MIDDLE_PASTES;
    guest_selects(slot, "in the page", 11u);
    assert(pastes_in_page(w, "in the page") && blood_ui_selected_read(host, NULL, 0u) == 11u);
    board_keep(BOARD_SELECTION, NULL);
    assert(pastes_in_page(w, ""));
}
// A page gets the fingers themselves, also where they leave its place. Only a tap or a rest brings it the keyboard.
static const float page_at[37] = { 150.0f, 0.0f, 150.0f, 200.0f, 150.0f, 0.0f, 150.0f, 200.0f, 0.0f, 0.0f, 0.0f, 0.0f, 1.0f };
static void test_fingers_in_page(uint64_t host, uint32_t slot) {
    BORROW(w, host);
    guest_has_keyboard(slot, false);
    w->focus = WINDOW_FOCUSED;
    // A mouse that rests on the page is out of it as soon as a finger comes, also when something over the page changes.
    input_move(w, 160.0f, 20.0f);
    assert(page.pointer.act == GUEST_MOVES);
    page.points = page.touches = 0u;
    touch_down(w, 3u, 160.0f, 120.0f);
    assert(page.touches == 1u && page.finger.act == GUEST_FINGER_DOWN && page.finger.id == 3u && page.finger.x == 10.0f && page.finger.y == 120.0f);
    assert(blood_ui_place_surfaces(host, &slot, 1u, page_at, 37u) && page.points == 1u && page.pointer.act == GUEST_LEAVES);
    feel(host);
    touch_move(3u, 140.0f, 60.0f);
    touch_down(w, 4u, 20.0f, 60.0f);
    assert(page.touches == 3u && page.finger.act == GUEST_FINGER_DOWN && page.finger.id == 4u && page.finger.x == -130.0f);
    touch_up(4u);
    touch_up(3u);
    feel(host);
    assert(page.touches == 5u && page.finger.act == GUEST_FINGER_UP && !page.has_keys && !felt.count);
    tap_at(host, 3u, 160.0f, 120.0f);
    assert(page.touches == 7u && page.has_keys && felt_click(host, UI_BUTTON_LEFT));
    guest_has_keyboard(slot, false);
    touch_down(w, 3u, 160.0f, 120.0f);
    touch_run(touch_due());
    assert(page.has_keys && felt_click(host, UI_BUTTON_LEFT));
    touch_lost();
    assert(page.finger.act == GUEST_FINGER_LOST && (feel(host), !felt.count));
    tap_at(host, 3u, 20.0f, 120.0f);
    assert(page.touches == 9u && felt_click(host, UI_BUTTON_LEFT));
    w->focus = WINDOW_BLURRED;
}
// ---- Paper

static struct { uint32_t number, times; GuestPrint how; } print;
static void page_prints(void *guest, uint32_t number, const GuestPrint *how) { (void)guest; print = (typeof(print)){ number, print.times + 1u, *how }; }
static bool print_answered(void) { return print.times != 0u; }
static bool got_paper(void) {
    pthread_mutex_lock(&desk.mu);
    const bool got = desk.paper[0];
    pthread_mutex_unlock(&desk.mu);
    return got;
}
static void ask_print(uint32_t slot, uint32_t number, const char *title, typeof(desk.person) person) {
    be(person);
    print.times = 0u;
    guest_prints(slot, number, title, &(GuestPaper){ .width = 210.0f, .height = 297.0f, .top = 10.0f, .right = 10.0f, .bottom = 10.0f, .left = 10.0f }, true);
    bus_wait(bus_session(), print_answered, blood_ui_probe_clock() + WAIT_NS);
    assert(print.times == 1u && print.number == number);
}
static int pages(const char *text) {
    const int file = memfd_create("pages", MFD_CLOEXEC);
    assert(file >= 0 && write(file, text, strlen(text)) == (ssize_t)strlen(text) && lseek(file, 0, SEEK_SET) == 0);
    return file;
}
// A program in place of the one that opens files, which writes down what it got.
static char shown[256];
static bool is_shown(void) {
    FILE *f = fopen(shown, "re");
    if (!f) return false;
    const bool has = fgetc(f) != EOF;
    fclose(f);
    return has;
}
static void test_print(uint32_t slot, const char *folder) {
    ask_print(slot, 1u, "A page", CHOOSES_TWO);
    assert(heard("PreparePrint|x11:2a|A page|orientation|portrait|PPDName|A4|") && heard("supported_output_file_formats|pdf|has_selected_pages|1|"));
    const GuestPrint *how = &print.how;
    assert(how->what == GUEST_PRINTS_PAGES && how->page_count == 2u && how->pages[0].first == 0u && how->pages[0].last == 2u && how->pages[1].first == 4u && how->pages[1].last == 4u);
    assert(how->paper.width == 148.0f && how->paper.height == 210.0f && how->paper.top == 20.0f && how->paper.left == 15.0f && how->paper.right == 10.0f && how->paper.is_across);
    guest_printed(1u, "A page", pages("the pages"));
    bus_wait(bus_session(), got_paper, blood_ui_probe_clock() + WAIT_NS);
    assert(heard("Print||A page|") && heard("token|77|") && !strcmp(desk.paper, "the pages"));
    // Nobody has to choose the same printer and paper again, but all pages are asked for anew.
    ask_print(slot, 2u, "\xff", CHOOSES_NOTHING);
    assert(heard("PreparePrint|x11:2a|Web Page|orientation|landscape|printer|Kitchen|duplex|vertical|PPDName|A5|") && print.how.what == GUEST_PRINTS_NOTHING);
    be(CHOOSES_TWO);
    guest_printed(2u, "Nobody wants it", pages("no"));
    guest_stops_printing(slot);
    bus_wait(bus_session(), got_paper, blood_ui_probe_clock() + 50000000uLL);
    assert(!got_paper());

    // Where no portal prints, or it fails, an app for PDF files gets the pages.
    char opener[256], line[512], path[4096];
    (void)snprintf(shown, sizeof shown, "%s/shown", folder);
    (void)snprintf(opener, sizeof opener, "%s/xdg-open", folder);
    FILE *f = fopen(opener, "we");
    assert(f && fprintf(f, "#!/bin/sh\ncat \"$1\" > '%s.new'; echo \" $1\" >> '%s.new'; mv '%s.new' '%s'\n", shown, shown, shown, shown) > 0 && !fclose(f) && !chmod(opener, 0700));
    const char *before = getenv("PATH");
    (void)snprintf(path, sizeof path, "%s:%s", folder, before);
    char *const old = strdup(before);
    assert(old && !setenv("PATH", path, 1));
    for (uint32_t i = 0; i < 2u; i++) {
        ask_print(slot, 3u + i, "To/day", i ? FAILS_LATER : REFUSES);
        assert(print.how.what == (i ? GUEST_PRINTS_PAGES : GUEST_PRINTS_ALL) && (i || print.how.paper.width == 210.0f));
        guest_printed(3u + i, "To/day", pages("%PDF"));
        bus_wait(bus_session(), is_shown, blood_ui_probe_clock() + WAIT_NS);
        for (uint32_t ms = 0; !is_shown() && ms < 5000u; ms += 10u) usleep(10000);
        assert((f = fopen(shown, "re")) && fgets(line, sizeof line, f) && !fclose(f));
        assert(!strncmp(line, "%PDF /", 6u) && strstr(line, "/To-day.pdf\n") && !remove(shown));
    }
    assert(!setenv("PATH", old, 1) && !remove(opener));
    free(old);
}
static void test_page(uint64_t host, const char *folder) {
    enum { PAGE = 5 };
    static const GuestCalls calls = { .lies = page_lies, .shows = page_has, .has_keyboard = page_keyed, .points = page_points, .touches = page_touched, .finds = page_finds, .pastes = page_pastes, .drags = page_hears, .lent = page_lent, .prints = page_prints };
    BORROW(w, host);
    assert(blood_ui_place_surfaces(host, &(uint32_t){ PAGE }, 1u, page_at, 37u) && guest_arrives(host, PAGE, &calls, &page));
    guest_appears(PAGE);
    // The page hears of a drag as soon as it is over it, with all that it carries, and the app that it left.
    other_app = (typeof(other_app)){ TYPE_FILES, "file:///etc/hosts" };
    (void)drag_over(w, 10.0f, 20.0f, WAY_COPY | WAY_MOVE, ASKS_NOTHING);
    assert((drop_seen(host) & 7u) == UI_DROP_OVER && !page.drags);
    assert(!drag_over(w, 160.0f, 20.0f, WAY_COPY | WAY_MOVE, ASKS_NOTHING) && (drop_seen(host) & 7u) == UI_DROP_LEAVE && !strcmp(page.files, "/etc/hosts"));
    assert(page.over.act == GUEST_DRAG_COMES && !page.over.is_own && page.over.ways == (GUEST_COPY | GUEST_MOVE) && page.over.x == 10.0f && drag_way() == WAY_NONE);
    guest_takes(PAGE, GUEST_COPY);
    assert(answered == WAY_COPY && !blood_ui_answer_drop(host, UI_TAKES_MOVE) && drag_way() == WAY_COPY && drag_lands(w) == WAY_COPY);
    assert(page.over.act == GUEST_DRAG_LANDS && !drop_seen(host));
    // One that goes on into the app.
    (void)drag_over(w, 160.0f, 20.0f, WAY_COPY, ASKS_NOTHING);
    (void)drag_over(w, 10.0f, 20.0f, WAY_COPY, ASKS_NOTHING);
    assert(page.over.act == GUEST_DRAG_LEAVES && (drop_seen(host) & 7u) == UI_DROP_OVER);
    drag_leaves(w);

    // It can lend something only while the button is down in it. It may take that back in a way that the system doesn't know.
    const GuestLoan loan = { .ways = GUEST_COPY | GUEST_LINK, .load = { .link = (const uint8_t *)"https://a.test/", .link_size = 15u }, .name = "" };
    assert(!guest_lends(PAGE, &loan));
    w->at_x = 160.0f;
    w->at_y = 20.0f;
    // The app hears of a press with any button, because its keyboard goes there.
    assert(guests_move(w, true) && guests_button(w, UI_BUTTON_RIGHT, true) && last_of(host, UI_INBOX_EV_DOWN).kind && guests_button(w, UI_BUTTON_RIGHT, false));
    assert(guests_button(w, UI_BUTTON_LEFT, true) && guest_lends(PAGE, &loan) && !guests_hold(w));
    assert(lent_as.ways == (WAY_COPY | WAY_LINK) && holds(cargo_read(board_cargo(BOARD_DRAG), TYPE_TEXT), "https://a.test/") && !guest_lends(PAGE, &loan));
    (void)drag_over(w, 160.0f, 20.0f, WAY_COPY, ASKS_NOTHING);
    guest_takes(PAGE, GUEST_LINK);
    assert(page.over.is_own && answered == WAY_COPY);
    drag_leaves(w);
    drag_ends(WAY_COPY);
    assert(page.lent_as == WAY_COPY && !board_cargo(BOARD_DRAG));
    test_selected_in_page(host, PAGE);
    test_fingers_in_page(host, PAGE);
    test_print(PAGE, folder);
    guest_leaves(PAGE);
    assert(!drag_over(w, 160.0f, 20.0f, WAY_COPY, ASKS_NOTHING) && (drop_seen(host) & 7u) == UI_DROP_OVER);
    drag_leaves(w);
}
static void test_lending(uint64_t host) {
    BORROW(w, host);
    Bytes wire = { 0 };
    const LentFile file = { .w = 20.0f, .h = 20.0f, .path_bytes = 10u };
    assert(bytes_add_number(&wire, 1u) && bytes_add(&wire, &file, sizeof file) && bytes_add(&wire, "/etc/hosts", 10u));
    assert(!blood_ui_lend_files(host, 1u, wire.at, wire.len));
    Bytes two = { 0 };
    assert(bytes_add_number(&two, 2u));
    for (int i = 0; i < 2; i++) assert(bytes_add(&two, &file, sizeof file) && bytes_add(&two, "/etc/hosts", 10u));
    assert(blood_ui_copy_files(host, two.at, two.len) && !blood_ui_copy_files(host, two.at, two.len - 1u) && !blood_ui_copy_files(host, NULL, 0u));
    assert(holds(cargo_read(board_cargo(BOARD_CLIPBOARD), TYPE_FILES), "file:///etc/hosts\r\nfile:///etc/hosts"));
    bytes_free(&two);
    w->held = 1u << UI_BUTTON_LEFT;
    const uint64_t number = blood_ui_lend_files(host, 1u, wire.at, wire.len);
    assert(number && !w->held && lent_as.ways == (WAY_COPY | WAY_MOVE | WAY_LINK) && lent_as.first == WAY_MOVE && drop_seen(host) == UI_DROP_LENT);
    assert(holds(cargo_read(board_cargo(BOARD_DRAG), TYPE_FILES), "file:///etc/hosts") && !blood_ui_lent(host));
    // Over the window that it came from, it is known as its own.
    assert(!drag_over(w, 1.0f, 1.0f, WAY_COPY | WAY_MOVE | WAY_LINK, ASKS_NOTHING) && drop_seen(host) & UI_DROP_OWN);
    drag_leaves(w);
    drag_ends(WAY_COPY);
    drag_ends(WAY_COPY);
    assert(blood_ui_lent(host) == (number << 8 | UI_TAKES_COPY) && !blood_ui_lent(host) && !board_cargo(BOARD_DRAG));
    bytes_free(&wire);
}

// The tray, which asks on a line of its own while this side answers.
#define TRAY_WATCHER "org.kde.StatusNotifierWatcher"
static const float square_at[] = { 0, 0, 10, 0, 10, 10, 0, 10 };
static const uint8_t square_layers[] = { 100 };
static const UiOutline square[] = { { .name = "test.square", .view_box = { -5, -5, 20, 20 }, .commands = "MLLLZ", .at = square_at, .layers = square_layers } };
UI_OUTLINES(square);
static uint32_t items_met(void) {
    pthread_mutex_lock(&desk.mu);
    const uint32_t items = desk.items;
    pthread_mutex_unlock(&desk.mu);
    return items;
}
static bool met_once(void) { return items_met() == 1u; }
static bool met_again(void) { return items_met() > 1u; }
static DBusMessage *tray_asks(DBusConnection *tray, const char *path, const char *interface, const char *member, int type, ...) {
    char name[64];
    DBusPendingCall *waits;
    (void)snprintf(name, sizeof name, "org.kde.StatusNotifierItem-%d-1", (int)getpid());
    DBusMessage *call = dbus_message_new_method_call(name, path, interface, member);
    va_list words;
    va_start(words, type);
    assert(call && dbus_message_append_args_valist(call, type, words));
    va_end(words);
    assert(dbus_connection_send_with_reply(tray, call, &waits, 5000) && waits);
    while (!dbus_pending_call_get_completed(waits)) {
        (void)dbus_connection_read_write_dispatch(tray, 5);
        bus_read();
    }
    DBusMessage *answer = dbus_pending_call_steal_reply(waits);
    dbus_pending_call_unref(waits);
    dbus_message_unref(call);
    return answer;
}
static void tray_reads(DBusMessage *answer, char *out, size_t cap) {
    DBusMessageIter at;
    *out = 0;
    if (dbus_message_iter_init(answer, &at)) write_down(&at, out, cap);
    dbus_message_unref(answer);
}
static size_t put_item(uint8_t *out, const char *label) {
    static const uint8_t menu[] = {
        2, 1, 1, 1, 0, 0, 0, 9, 0, 'S', 'h', 'o', 'w', ' ', 'm', '_', 'e', '!', 2, // An item, and a line.
        3, 4, 0, 'M', 'o', 'r', 'e', 0, 0, 1, 2, 2, 0, 0, 0, 3, 0, 'O', 'f', 'f', 4, // One that is checked and can't be chosen, in another menu.
        6, 10, 1, 5, 3, 0, 0, 0, 4, 0, 'Q', 'u', 'i', 't', 'q', 0, 0, 0, 4, 0, // One with a key, after one of the window's.
    };
    size_t n = 0;
    put(out, &n, "test.square");
    put(out, &n, label);
    memcpy(out + n, menu, sizeof menu);
    return n + sizeof menu;
}
static void test_tray(uint64_t host) {
    const char *item = "org.kde.StatusNotifierItem", *path = "/StatusNotifierItem", *menu = "com.canonical.dbusmenu", *rows = "/StatusNotifierItem/Menu", *token = "token-of-the-tray";
    const char *clicked = "clicked", *hovered = "hovered", *none = "", *const *names = &none;
    const dbus_int32_t root = 0, all = -1, here = 0, *no_rows = &root;
    uint8_t wire[256];
    static char said[65536]; // The pictures are in it too.
    BORROW(w, host);
    w->shown = WINDOW_SHOWN;
    w->role = WINDOW_STANDARD;
    DBusConnection *tray = dbus_bus_get_private(DBUS_BUS_SESSION, NULL);
    dbus_connection_set_exit_on_disconnect(tray, FALSE);
    const uint64_t app = blood_ui_app_open(0u);
    assert(!blood_ui_app_set_item(app, 7u, wire, 3u));
    assert(blood_ui_app_set_item(app, 7u, wire, put_item(wire, "Test")));
    bus_wait(bus_session(), met_once, blood_ui_probe_clock() + WAIT_NS);
    assert(met_once() && heard("RegisterStatusNotifierItem|org.kde.StatusNotifierItem-"));

    DBusMessage *is = tray_asks(tray, path, DBUS_INTERFACE_PROPERTIES, "Get", DBUS_TYPE_STRING, &item, DBUS_TYPE_STRING, &(const char *){ "IconPixmap" }, DBUS_TYPE_INVALID);
    DBusMessageIter at, one, bytes;
    dbus_int32_t side;
    const uint8_t *pixels;
    int count;
    assert(dbus_message_iter_init(is, &at) && bus_enter(&at));
    dbus_message_iter_recurse(&at, &one);
    dbus_message_iter_recurse(&one, &bytes);
    assert(bus_takes(&bytes, DBUS_TYPE_INT32, &side) && side == 22 && bus_takes(&bytes, DBUS_TYPE_INT32, &side) && side == 22);
    dbus_message_iter_recurse(&bytes, &at);
    dbus_message_iter_get_fixed_array(&at, &pixels, &count);
    // A white square in the middle of it, on nothing.
    assert(count == 22 * 22 * 4 && !memcmp(pixels + (11 * 22 + 11) * 4, "\xff\xff\xff\xff", 4u) && !pixels[0] && !pixels[(11 * 22 + 3) * 4]);
    dbus_message_unref(is);
    tray_reads(tray_asks(tray, path, DBUS_INTERFACE_PROPERTIES, "GetAll", DBUS_TYPE_STRING, &item, DBUS_TYPE_INVALID), said, sizeof said);
    assert(strstr(said, "Title|Test|") && strstr(said, "ItemIsMenu|0|Menu|/StatusNotifierItem/Menu|"));

    tray_reads(tray_asks(tray, rows, menu, "GetLayout", DBUS_TYPE_INT32, &root, DBUS_TYPE_INT32, &all, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &names, 0, DBUS_TYPE_INVALID), said, sizeof said);
    assert(strstr(said, "|1|label|Show m__e!|enabled|1|visible|1|") && strstr(said, "type|separator|") && strstr(said, "label|More|enabled|1|visible|1|children-display|submenu|2|label|Off|enabled|0|visible|1|toggle-type|checkmark|toggle-state|1|3|label|Quit|"));
    assert(!strstr(said, "10|"));
    tray_reads(tray_asks(tray, rows, menu, "GetLayout", DBUS_TYPE_INT32, &root, DBUS_TYPE_INT32, &(dbus_int32_t){ 1 }, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &names, 0, DBUS_TYPE_INVALID), said, sizeof said);
    assert(strstr(said, "label|More|") && !strstr(said, "label|Off|"));
    is = tray_asks(tray, rows, menu, "GetLayout", DBUS_TYPE_INT32, &(dbus_int32_t){ 99 }, DBUS_TYPE_INT32, &all, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &names, 0, DBUS_TYPE_INVALID);
    assert(dbus_message_get_type(is) == DBUS_MESSAGE_TYPE_ERROR);
    dbus_message_unref(is);
    tray_reads(tray_asks(tray, rows, menu, "GetGroupProperties", DBUS_TYPE_ARRAY, DBUS_TYPE_INT32, &no_rows, 0, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &names, 0, DBUS_TYPE_INVALID), said, sizeof said);
    assert(strstr(said, "label|Show m__e!|") && strstr(said, "label|Quit|"));

    (void)last_of(app, UI_INBOX_EV_MENU);
    dbus_message_unref(tray_asks(tray, rows, menu, "Event", DBUS_TYPE_INT32, &(dbus_int32_t){ 3 }, DBUS_TYPE_STRING, &hovered, DBUS_TYPE_INVALID));
    dbus_message_unref(tray_asks(tray, rows, menu, "Event", DBUS_TYPE_INT32, &(dbus_int32_t){ 2 }, DBUS_TYPE_STRING, &clicked, DBUS_TYPE_INVALID));
    assert(!last_of(app, UI_INBOX_EV_MENU).kind);
    dbus_message_unref(tray_asks(tray, rows, menu, "Event", DBUS_TYPE_INT32, &(dbus_int32_t){ 3 }, DBUS_TYPE_STRING, &clicked, DBUS_TYPE_INVALID));
    const HostEvent chosen = last_of(app, UI_INBOX_EV_MENU);
    assert(chosen.mods == 5u && chosen.a == 3 && chosen.b == 7);

    raised[0] = 0;
    dbus_message_unref(tray_asks(tray, path, item, "ProvideXdgActivationToken", DBUS_TYPE_STRING, &token, DBUS_TYPE_INVALID));
    dbus_message_unref(tray_asks(tray, path, item, "Activate", DBUS_TYPE_INT32, &here, DBUS_TYPE_INT32, &here, DBUS_TYPE_INVALID));
    assert(!strcmp(raised, token) && last_of(app, UI_EV_REOPEN).a == 1);

    // The app waits by itself while it has no window, and hears the click then too.
    char name[64];
    HostEvent first = { 0 };
    (void)snprintf(name, sizeof name, "org.kde.StatusNotifierItem-%d-1", (int)getpid());
    DBusMessage *click = dbus_message_new_method_call(name, path, item, "Activate");
    while (blood_ui_poll(app, 0u, &first, 1u)) {}
    first = (HostEvent){ 0 };
    assert(dbus_connection_send(tray, click, NULL));
    dbus_connection_flush(tray);
    dbus_message_unref(click);
    const uint64_t asked_at = blood_ui_probe_clock();
    while (!first.kind && blood_ui_probe_clock() < asked_at + WAIT_NS) (void)blood_ui_poll(app, 500u, &first, 1u);
    assert(first.kind == UI_EV_REOPEN);

    // Another panel takes the place of this one.
    assert(dbus_bus_request_name(tray, TRAY_WATCHER, DBUS_NAME_FLAG_REPLACE_EXISTING, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    assert(dbus_bus_release_name(tray, TRAY_WATCHER, NULL) == DBUS_RELEASE_NAME_REPLY_RELEASED);
    bus_wait(bus_session(), met_again, blood_ui_probe_clock() + WAIT_NS);
    assert(met_again());

    assert(blood_ui_app_set_item(app, 8u, wire, put_item(wire, "Other")));
    tray_reads(tray_asks(tray, path, DBUS_INTERFACE_PROPERTIES, "Get", DBUS_TYPE_STRING, &item, DBUS_TYPE_STRING, &(const char *){ "Title" }, DBUS_TYPE_INVALID), said, sizeof said);
    assert(!strcmp(said, "Other|"));
    assert(blood_ui_app_set_item(app, 0u, NULL, 0u));
    is = tray_asks(tray, path, item, "Activate", DBUS_TYPE_INT32, &here, DBUS_TYPE_INT32, &here, DBUS_TYPE_INVALID);
    assert(dbus_message_get_type(is) == DBUS_MESSAGE_TYPE_ERROR);
    dbus_message_unref(is);
    (void)blood_ui_close(app);
    dbus_connection_close(tray);
    dbus_connection_unref(tray);
}

// A second copy of the app is another process, which comes back here as `main COPY FILE WAIT_MS LINK`.
extern char **environ;
static pid_t start_copy(const char *file, const char *wait_ms, const char *link) {
    char self[4096] = { 0 };
    assert(readlink("/proc/self/exe", self, sizeof self - 1u) > 0);
    pid_t copy;
    assert(setenv("XDG_ACTIVATION_TOKEN", "token-of-the-start", 1) == 0);
    assert(posix_spawn(&copy, self, NULL, NULL, (char *[]){ self, "COPY", (char *)file, (char *)wait_ms, (char *)link, NULL }, environ) == 0);
    assert(unsetenv("XDG_ACTIVATION_TOKEN") == 0);
    return copy;
}
static uint64_t claim_with(const char *file, const char *link, uint64_t wait_ms) {
    return blood_ui_app_claim((const uint8_t *)file, strlen(file), (const uint8_t *)link, strlen(link), wait_ms);
}
static uint64_t claim(const char *file, uint64_t wait_ms) { return claim_with(file, "", wait_ms); }
static bool has_link(const char *link) {
    char out[64] = { 0 };
    const uint64_t size = blood_ui_app_take_link(NULL, 0u);
    return size == strlen(link) && (!size || (blood_ui_app_take_link((uint8_t *)out, sizeof out) == size && !strcmp(out, link)));
}
static uint64_t claim_of(pid_t copy) {
    int how;
    assert(waitpid(copy, &how, 0) == copy && WIFEXITED(how));
    return (uint64_t)WEXITSTATUS(how);
}
static void test_copies(uint64_t host) {
    char file[512], another[512], link[512];
    (void)snprintf(file, sizeof file, "%s/app.lock", getenv("HOME"));
    (void)snprintf(another, sizeof another, "%s/another.lock", getenv("HOME"));
    (void)snprintf(link, sizeof link, "%s/link.lock", getenv("HOME"));
    const uint64_t app = blood_ui_app_open(0u);
    {
        BORROW(w, host);
        w->shown = WINDOW_SHOWN;
        w->role = WINDOW_STANDARD;
    }
    assert(!claim("", 0u) && !claim("/nowhere/app.lock", 0u) && !symlink(another, link) && !claim(link, 0u));
    assert(claim(file, 0u) == UI_CLAIM_ALONE);
    raised[0] = 0;
    pid_t copy = start_copy(file, "10000", "");
    bus_wait(bus_session(), was_raised, blood_ui_probe_clock() + WAIT_NS);
    bus_read();
    assert(!strcmp(raised, "token-of-the-start") && claim_of(copy) == UI_CLAIM_TAKEN);
    const HostEvent asked = last_of(app, UI_EV_REOPEN);
    assert(asked.kind && asked.a == 1 && has_link(""));
    // The desktop starts another one for a link, and that one gives it on.
    const char *const opened[] = { "codevisor://first", "codevisor://second?of=two" };
    for (uint32_t i = 0; i < 2u; i++) {
        raised[0] = 0;
        copy = start_copy(file, "10000", opened[i]);
        bus_wait(bus_session(), was_raised, blood_ui_probe_clock() + WAIT_NS);
        bus_read();
        assert(!strcmp(raised, "token-of-the-start") && claim_of(copy) == UI_CLAIM_TAKEN && last_of(app, UI_EV_REOPEN).a == 1);
    }
    assert(has_link(opened[0]) && has_link(opened[1]) && has_link(""));
    // Without a window to bring forward it is the app that hears it, also while it waits by itself.
    {
        BORROW(w, host);
        w->shown = WINDOW_HIDDEN;
    }
    copy = start_copy(file, "10000", "");
    HostEvent alone = { 0 };
    const uint64_t started = blood_ui_probe_clock();
    while (alone.kind != UI_EV_REOPEN && blood_ui_probe_clock() < started + WAIT_NS) (void)blood_ui_poll(app, 500u, &alone, 1u);
    assert(alone.kind == UI_EV_REOPEN && alone.a == 0 && claim_of(copy) == UI_CLAIM_TAKEN);
    // Now this one hangs.
    copy = start_copy(file, "200", "");
    assert(claim_of(copy) == UI_CLAIM_TAKEN);
    (void)blood_ui_close(app);
    // And then it ends, without its lock and its line to the bus. The other copy goes on in its place.
    copy = start_copy(file, "10000", "");
    (void)usleep(300000u);
    // The first copy of all can come from a link too.
    assert(claim_with(another, opened[0], 0u) == UI_CLAIM_ALONE && has_link(opened[0]) && has_link(""));
    dbus_connection_close(bus_session());
    assert(claim_of(copy) == UI_CLAIM_ALONE);
}

int main(int count, char **words) {
    if (count == 5) return (int)claim_with(words[2], words[4], strtoull(words[3], NULL, 10));
    pthread_t thread;
    (void)dbus_threads_init_default();
    assert(pthread_create(&thread, NULL, other_side, NULL) == 0);
    pthread_mutex_lock(&desk.mu);
    while (!desk.up) pthread_cond_wait(&desk.ready, &desk.mu);
    pthread_mutex_unlock(&desk.mu);
    const uint64_t host = blood_ui_open(300u, 200u, (const uint8_t *)"Test", 4u, UI_WINDOW_HEADLESS_DAEMON);
    assert(host);
    {
        BORROW(w, host);
        w->desktop = &notes;
    }
    test_settings(host);
    test_files(host);
    test_notices(host);
    test_uris();
    test_cargo(getenv("HOME"));
    test_clipboard(host);
    test_selected(host);
    test_gestures();
    test_fingers(host);
    test_drops(host);
    test_lending(host);
    test_page(host, getenv("HOME"));
    test_tray(host);
    test_copies(host);
    {
        BORROW(w, host);
        w->desktop = NULL;
    }
    (void)blood_ui_close(host);
    (void)puts("desktop: ok");
    return 0;
}
