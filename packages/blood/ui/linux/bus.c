// See bus.h.
#define _GNU_SOURCE
#include "bus.h"
#include "host.h"
#include <stdio.h>
#include <string.h>
#include <unistd.h>

typedef struct { BusAnswer answer; void *context; } Waiting;
typedef struct Hearer {
    struct Hearer *next;
    const char *interface;
    BusNews news;
} Hearer;

enum { SERVES_MOST = 2 }; // The copies of the app, and its item in the tray.

static struct {
    enum { LINE_UNTRIED, LINE_GOOD, LINE_NONE } state;
    DBusConnection *to; // LINE_GOOD
    Hearer *hearers;
    BusServes serves[SERVES_MOST]; // The first ones, and NULL after them.
} lines[BUS_COUNT];

static void add_serve(BusName name, BusServes serve) {
    for (uint32_t i = 0; i < SERVES_MOST; i++) {
        BusServes *at = &lines[name].serves[i];
        if (*at && *at != serve) continue;
        *at = serve;
        return;
    }
}
static DBusMessage *serve(const BusServes *serves, DBusMessage *call) {
    DBusMessage *answer = NULL;
    for (uint32_t i = 0; i < SERVES_MOST && serves[i] && !answer; i++) answer = serves[i](call);
    return answer;
}

static DBusHandlerResult heard(DBusConnection *from, DBusMessage *message, void *line) {
    if (dbus_message_get_type(message) == DBUS_MESSAGE_TYPE_METHOD_CALL) {
        DBusMessage *answer = serve(((typeof(&lines[0]))line)->serves, message);
        if (answer && !dbus_message_get_no_reply(message)) (void)dbus_connection_send(from, answer, NULL);
        if (answer) dbus_message_unref(answer);
        return answer ? DBUS_HANDLER_RESULT_HANDLED : DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    if (dbus_message_get_type(message) != DBUS_MESSAGE_TYPE_SIGNAL) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    const char *interface = dbus_message_get_interface(message);
    for (const Hearer *h = ((typeof(&lines[0]))line)->hearers; interface && h; h = h->next) if (!strcmp(h->interface, interface)) h->news(message);
    return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
}

static DBusConnection *connect_to(BusName name, const char *address) {
    typeof(&lines[0]) line = &lines[name];
    line->state = LINE_NONE;
    DBusConnection *to = dbus_connection_open_private(address, NULL);
    if (!to) return NULL;
    // Otherwise the app would end with the bus.
    dbus_connection_set_exit_on_disconnect(to, FALSE);
    if (!dbus_bus_register(to, NULL) || !dbus_connection_add_filter(to, heard, line, NULL)) {
        dbus_connection_close(to);
        dbus_connection_unref(to);
        return NULL;
    }
    line->to = to;
    line->state = LINE_GOOD;
    return to;
}

DBusConnection *bus_session(void) {
    if (lines[BUS_SESSION].state != LINE_UNTRIED) return lines[BUS_SESSION].to;
    // Not what libdbus does without an address: it would start a bus of its own, where nobody is.
    const char *address = getenv("DBUS_SESSION_BUS_ADDRESS"), *folder = getenv("XDG_RUNTIME_DIR");
    char usual[512];
    if (!address || !*address) {
        const int n = folder && *folder == '/' ? snprintf(usual, sizeof usual, "unix:path=%s/bus", folder) : 0;
        address = n > 0 && (size_t)n < sizeof usual && access(usual + strlen("unix:path="), W_OK) == 0 ? usual : NULL;
    }
    if (address) return connect_to(BUS_SESSION, address);
    lines[BUS_SESSION].state = LINE_NONE;
    return NULL;
}

void bus_answer_as(const char *name, BusServes serve) {
    DBusConnection *to = bus_session();
    add_serve(BUS_SESSION, serve);
    if (to) (void)dbus_bus_request_name(to, name, DBUS_NAME_FLAG_DO_NOT_QUEUE, NULL);
}
void bus_forget_name(const char *name) { if (bus_line(BUS_SESSION)) (void)dbus_bus_release_name(bus_line(BUS_SESSION), name, NULL); }
DBusConnection *bus_line(BusName name) { return lines[name].state == LINE_GOOD ? lines[name].to : NULL; }
DBusConnection *bus_readers(const char *address, BusServes serve) {
    if (lines[BUS_READERS].state == LINE_GOOD) return lines[BUS_READERS].to;
    add_serve(BUS_READERS, serve);
    return connect_to(BUS_READERS, address);
}

static void answered(DBusPendingCall *call, void *context) {
    const Waiting *w = context;
    DBusMessage *answer = dbus_pending_call_steal_reply(call);
    const bool good = answer && dbus_message_get_type(answer) == DBUS_MESSAGE_TYPE_METHOD_RETURN;
    w->answer(w->context, good ? answer : NULL);
    if (answer) dbus_message_unref(answer);
}
void bus_ask(DBusConnection *to, DBusMessage *call, BusAnswer answer, void *context) {
    DBusPendingCall *pending = NULL;
    Waiting *w = malloc(sizeof *w);
    if (w) *w = (Waiting){ .answer = answer, .context = context };
    // The bus itself says when the other side is gone, so there is no time limit. A person may take an hour to choose.
    const bool sent = w && to && call && dbus_connection_send_with_reply(to, call, &pending, DBUS_TIMEOUT_INFINITE) && pending;
    if (!sent || !dbus_pending_call_set_notify(pending, answered, w, free)) {
        if (pending) dbus_pending_call_cancel(pending);
        free(w);
        answer(context, NULL);
    }
    if (pending) dbus_pending_call_unref(pending);
    if (call) dbus_message_unref(call);
}
void bus_say(DBusConnection *to, DBusMessage *message) {
    if (!message) return;
    dbus_message_set_no_reply(message, TRUE);
    if (to) (void)dbus_connection_send(to, message, NULL);
    dbus_message_unref(message);
}
void bus_hear(DBusConnection *to, const char *interface, const char *rule, BusNews news) {
    Hearer *h = to ? malloc(sizeof *h) : NULL;
    for (uint32_t i = 0; h && i < BUS_COUNT; i++) {
        if (lines[i].to != to) continue;
        *h = (Hearer){ .next = lines[i].hearers, .interface = interface, .news = news };
        lines[i].hearers = h;
        dbus_bus_add_match(to, rule, NULL);
        return;
    }
    free(h);
}

static void handle(DBusConnection *to) { while (dbus_connection_dispatch(to) == DBUS_DISPATCH_DATA_REMAINS) {} }
// The lost ones stay closed. What they were for isn't there any more, and the app goes on without it.
static void check(typeof(&lines[0]) line) {
    if (line->state != LINE_GOOD || dbus_connection_get_is_connected(line->to)) return;
    dbus_connection_close(line->to);
    dbus_connection_unref(line->to);
    line->to = NULL;
    line->state = LINE_NONE;
}
void bus_handle(void) {
    for (uint32_t i = 0; i < BUS_COUNT; i++) {
        if (lines[i].state == LINE_GOOD) handle(lines[i].to);
        check(&lines[i]);
    }
}
void bus_sleeps(struct pollfd out[BUS_COUNT]) {
    for (uint32_t i = 0; i < BUS_COUNT; i++) {
        out[i] = (struct pollfd){ .fd = -1 };
        if (lines[i].state != LINE_GOOD || !dbus_connection_get_unix_fd(lines[i].to, &out[i].fd)) continue;
        out[i].events = (short)(POLLIN | (dbus_connection_has_messages_to_send(lines[i].to) ? POLLOUT : 0));
    }
}
void bus_read(void) {
    for (uint32_t i = 0; i < BUS_COUNT; i++) if (lines[i].state == LINE_GOOD) (void)dbus_connection_read_write(lines[i].to, 0);
    bus_handle();
}
void bus_wait(DBusConnection *to, bool (*done)(void), uint64_t until) {
    for (handle(to); !done(); handle(to)) {
        const uint64_t now = blood_ui_probe_clock();
        if (now >= until || !dbus_connection_read_write(to, (int)((until - now) / 1000000uLL) + 1)) return;
    }
}

bool bus_takes(DBusMessageIter *at, int type, void *out) {
    if (dbus_message_iter_get_arg_type(at) != type) return false;
    dbus_message_iter_get_basic(at, out);
    (void)dbus_message_iter_next(at);
    return true;
}
bool bus_enter(DBusMessageIter *at) {
    while (dbus_message_iter_get_arg_type(at) == DBUS_TYPE_VARIANT) {
        DBusMessageIter in;
        dbus_message_iter_recurse(at, &in);
        *at = in;
    }
    return dbus_message_iter_get_arg_type(at) != DBUS_TYPE_INVALID;
}
bool bus_text(DBusMessageIter at, const char **out) {
    if (!bus_enter(&at)) return false;
    const int type = dbus_message_iter_get_arg_type(&at);
    if (type != DBUS_TYPE_STRING && type != DBUS_TYPE_OBJECT_PATH) return false;
    dbus_message_iter_get_basic(&at, out);
    return true;
}
bool bus_number(DBusMessageIter at, int64_t *out) {
    if (!bus_enter(&at)) return false;
    DBusBasicValue v = { 0 };
    const int type = dbus_message_iter_get_arg_type(&at);
    if (!dbus_type_is_basic(type) || type == DBUS_TYPE_UNIX_FD) return false;
    dbus_message_iter_get_basic(&at, &v);
    switch (type) {
        case DBUS_TYPE_BYTE: *out = v.byt; return true;
        case DBUS_TYPE_BOOLEAN: *out = v.bool_val != FALSE; return true;
        case DBUS_TYPE_INT16: *out = v.i16; return true;
        case DBUS_TYPE_UINT16: *out = v.u16; return true;
        case DBUS_TYPE_INT32: *out = v.i32; return true;
        case DBUS_TYPE_UINT32: *out = v.u32; return true;
        case DBUS_TYPE_INT64: *out = v.i64; return true;
        default: return false;
    }
}
bool bus_fraction(DBusMessageIter at, double *out) {
    if (!bus_enter(&at) || dbus_message_iter_get_arg_type(&at) != DBUS_TYPE_DOUBLE) return false;
    dbus_message_iter_get_basic(&at, out);
    return true;
}

static void put_property(const BusProperty *property, DBusMessageIter *to) {
    DBusMessageIter box;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_VARIANT, property->type, &box);
    property->put(&box);
    (void)dbus_message_iter_close_container(to, &box);
}
DBusMessage *bus_properties(DBusMessage *call, const char *interface, const BusProperty *all, size_t count) {
    const char *of, *name;
    DBusMessageIter in, out, pairs, pair;
    if (!dbus_message_has_interface(call, DBUS_INTERFACE_PROPERTIES) || !dbus_message_iter_init(call, &in)) return NULL;
    if (!bus_takes(&in, DBUS_TYPE_STRING, &of) || strcmp(of, interface)) return NULL;
    if (dbus_message_has_member(call, "Get")) {
        if (!bus_takes(&in, DBUS_TYPE_STRING, &name)) return NULL;
        for (size_t i = 0; i < count; i++) {
            if (strcmp(all[i].name, name)) continue;
            DBusMessage *answer = dbus_message_new_method_return(call);
            dbus_message_iter_init_append(answer, &out);
            put_property(&all[i], &out);
            return answer;
        }
        return dbus_message_new_error(call, DBUS_ERROR_UNKNOWN_PROPERTY, name);
    }
    if (!dbus_message_has_member(call, "GetAll")) return NULL;
    DBusMessage *answer = dbus_message_new_method_return(call);
    dbus_message_iter_init_append(answer, &out);
    (void)dbus_message_iter_open_container(&out, DBUS_TYPE_ARRAY, "{sv}", &pairs);
    for (size_t i = 0; i < count; i++) {
        (void)dbus_message_iter_open_container(&pairs, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
        bus_puts(&pair, all[i].name);
        put_property(&all[i], &pair);
        (void)dbus_message_iter_close_container(&pairs, &pair);
    }
    (void)dbus_message_iter_close_container(&out, &pairs);
    return answer;
}

void bus_puts(DBusMessageIter *to, const char *text) { (void)dbus_message_iter_append_basic(to, DBUS_TYPE_STRING, &text); }
void bus_puti(DBusMessageIter *to, int32_t number) { (void)dbus_message_iter_append_basic(to, DBUS_TYPE_INT32, &number); }
void bus_putb(DBusMessageIter *to, bool is) { (void)dbus_message_iter_append_basic(to, DBUS_TYPE_BOOLEAN, &(dbus_bool_t){ is }); }
void bus_putd(DBusMessageIter *to, double number) { (void)dbus_message_iter_append_basic(to, DBUS_TYPE_DOUBLE, &number); }

bool bus_option_of(const DBusMessageIter *all, const char *name, DBusMessageIter *out) {
    DBusMessageIter from = *all, one;
    if (!bus_enter(&from) || dbus_message_iter_get_arg_type(&from) != DBUS_TYPE_ARRAY) return false;
    for (dbus_message_iter_recurse(&from, &one); dbus_message_iter_get_arg_type(&one) == DBUS_TYPE_DICT_ENTRY; dbus_message_iter_next(&one)) {
        const char *key;
        dbus_message_iter_recurse(&one, out);
        if (bus_takes(out, DBUS_TYPE_STRING, &key) && !strcmp(key, name)) return bus_enter(out);
    }
    return false;
}
void bus_option(DBusMessageIter *all, const char *name, int type, const void *value) {
    DBusMessageIter pair, box;
    const char of[2] = { (char)type, 0 };
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_STRING, &name);
    (void)dbus_message_iter_open_container(&pair, DBUS_TYPE_VARIANT, of, &box);
    (void)dbus_message_iter_append_basic(&box, type, value);
    (void)dbus_message_iter_close_container(&pair, &box);
    (void)dbus_message_iter_close_container(all, &pair);
}
void bus_option_path(DBusMessageIter *all, const char *name, const char *path) {
    DBusMessageIter pair, box, bytes;
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_STRING, &name);
    (void)dbus_message_iter_open_container(&pair, DBUS_TYPE_VARIANT, "ay", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_ARRAY, "y", &bytes);
    (void)dbus_message_iter_append_fixed_array(&bytes, DBUS_TYPE_BYTE, &path, (int)strlen(path) + 1);
    (void)dbus_message_iter_close_container(&box, &bytes);
    (void)dbus_message_iter_close_container(&pair, &box);
    (void)dbus_message_iter_close_container(all, &pair);
}
