// See request.h.
#include "request.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define REQUEST "org.freedesktop.portal.Request"

struct Request {
    Request *next;
    uint32_t number;
    RequestAnswer answer;
    void *context;
    char path[256]; // Of the object that answers.
};
static Request *requests;

static void take_out(const Request *r) {
    Request **at = &requests;
    while (*at && *at != r) at = &(*at)->next;
    if (*at) *at = r->next;
}
static void end(Request *r, RequestEnd how, const DBusMessageIter *results) {
    take_out(r);
    r->answer(r->context, how, results);
    free(r);
}
static void responded(DBusMessage *signal) {
    DBusMessageIter at;
    dbus_uint32_t how;
    if (!dbus_message_is_signal(signal, REQUEST, "Response") || !dbus_message_has_signature(signal, "ua{sv}")) return;
    Request *r = requests;
    while (r && strcmp(r->path, dbus_message_get_path(signal)) != 0) r = r->next;
    if (!r) return;
    (void)dbus_message_iter_init(signal, &at);
    dbus_message_iter_get_basic(&at, &how);
    (void)dbus_message_iter_next(&at);
    end(r, how <= REQUEST_CANCELLED ? (RequestEnd)how : REQUEST_FAILED, &at);
}
// The portal says by which object it answers, or that it can't ask the person at all.
static void accepted(void *number, DBusMessage *answer) {
    Request *r = requests;
    while (r && r->number != (uint32_t)(uintptr_t)number) r = r->next;
    DBusMessageIter at;
    const char *path;
    if (!r) return;
    if (answer && dbus_message_iter_init(answer, &at) && bus_text(at, &path)) (void)snprintf(r->path, sizeof r->path, "%s", path);
    else end(r, REQUEST_UNKNOWN, NULL);
}

Request *request_new(RequestAnswer answer, void *context) {
    static uint32_t last;
    DBusConnection *bus = bus_session();
    Request *r = bus ? calloc(1, sizeof *r) : NULL;
    if (!r) return NULL;
    static enum { RESPONSES_UNHEARD, RESPONSES_HEARD } responses;
    if (responses == RESPONSES_UNHEARD) bus_hear(bus, REQUEST, "type='signal',interface='" REQUEST "',member='Response'", responded);
    responses = RESPONSES_HEARD;
    *r = (Request){ .next = requests, .number = ++last, .answer = answer, .context = context };
    // The answer may come before we hear by which object, so it gets a name that we know already.
    char sender[128];
    (void)snprintf(sender, sizeof sender, "%s", dbus_bus_get_unique_name(bus) + 1);
    for (char *at = sender; *at; at++) if (*at == '.') *at = '_';
    (void)snprintf(r->path, sizeof r->path, PORTAL_PATH "/request/%s/codevisor%u", sender, r->number);
    return requests = r;
}
void request_name(const Request *r, DBusMessageIter *options) {
    char name[32];
    (void)snprintf(name, sizeof name, "codevisor%u", r->number);
    bus_option(options, "handle_token", DBUS_TYPE_STRING, &(const char *){ name });
    bus_option(options, "modal", DBUS_TYPE_BOOLEAN, &(dbus_bool_t){ TRUE });
}
void request_send(Request *r, DBusMessage *call) { bus_ask(bus_session(), call, accepted, (void *)(uintptr_t)r->number); }
void request_drop(Request *r) {
    bus_say(bus_session(), dbus_message_new_method_call(PORTAL, r->path, REQUEST, "Close"));
    take_out(r);
    free(r);
}
