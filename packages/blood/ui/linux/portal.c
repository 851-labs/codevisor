// The dialogs for files, which the desktop shows for us, and its notices.
#include "portal.h"
#include "bus.h"
#include <stdio.h>
#include <string.h>

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define PORTAL_REQUEST "org.freedesktop.portal.Request"
#define NOTICES "org.freedesktop.Notifications"
#define NOTICES_PATH "/org/freedesktop/Notifications"
// ../menu_host.blood.
enum { ANSWER_DIALOG = 3, PANEL_SAVE = 1, PANEL_FILES = 2, PANEL_MANY = 8 };

// ---- What the person chose

typedef struct Choice {
    struct Choice *next;
    uint64_t host;
    uint32_t token;
    enum { CHOICE_OPEN, CHOICE_MADE } state;
    char request[256]; // CHOICE_OPEN: by which object the portal answers.
    uint8_t *paths;    // CHOICE_MADE: each after its length in four bytes.
    size_t len;
} Choice;
static Choice *choices;

static void drop(Choice *c) {
    for (Choice **at = &choices; *at; at = &(*at)->next) {
        if (*at != c) continue;
        *at = c->next;
        free(c->paths);
        free(c);
        return;
    }
}
static void settle(Choice *c) {
    const bool some = c->len > 0u;
    BORROW(w, c->host);
    if (w) window_push(w, (HostEvent){ .kind = UI_INBOX_EV_MENU, .mods = ANSWER_DIALOG, .a = some, .b = (int32_t)c->token, .t_ns = host_now() });
    c->state = CHOICE_MADE;
    if (!w || !some) drop(c);
}

static int hex(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }
size_t path_of_uri(const char *uri, size_t len, char *out, size_t cap) {
    static const char scheme[] = "file://";
    if (len < sizeof scheme || memcmp(uri, scheme, sizeof scheme - 1u) != 0) return 0u;
    const char *at = uri + sizeof scheme - 1u, *end = uri + len;
    // A name of a computer may stand there, and it is ours.
    at = memchr(at, '/', (size_t)(end - at));
    size_t n = 0u;
    for (; at && at < end; at++) {
        char c = *at;
        if (c == '%') {
            const int high = end - at > 2 ? hex(at[1]) : -1, low = high >= 0 ? hex(at[2]) : -1;
            if (low < 0) return 0u;
            c = (char)(high << 4 | low);
            at += 2;
        }
        if (!c || n + 1u >= cap) return 0u;
        out[n++] = c;
    }
    out[n] = 0;
    return n;
}
static void add_path(Choice *c, const char *uri) {
    char path[4096];
    const size_t n = path_of_uri(uri, strlen(uri), path, sizeof path);
    uint8_t *grown = n ? realloc(c->paths, c->len + 4u + n) : NULL;
    if (!grown) return;
    for (uint32_t i = 0; i < 4u; i++) grown[c->len + i] = (uint8_t)(n >> 8u * i);
    memcpy(grown + c->len + 4u, path, n);
    c->paths = grown;
    c->len += 4u + n;
}
static void take_results(Choice *c, DBusMessageIter at) {
    DBusMessageIter all;
    for (dbus_message_iter_recurse(&at, &all); dbus_message_iter_get_arg_type(&all) == DBUS_TYPE_DICT_ENTRY; dbus_message_iter_next(&all)) {
        DBusMessageIter pair, uris;
        const char *key, *uri;
        dbus_message_iter_recurse(&all, &pair);
        dbus_message_iter_get_basic(&pair, &key);
        dbus_message_iter_next(&pair);
        if (strcmp(key, "uris") != 0 || !bus_enter(&pair) || dbus_message_iter_get_arg_type(&pair) != DBUS_TYPE_ARRAY) continue;
        for (dbus_message_iter_recurse(&pair, &uris); bus_text(uris, &uri); dbus_message_iter_next(&uris)) add_path(c, uri);
    }
}
static Choice *choice_of(const char *request) {
    Choice *c = choices;
    while (c && (c->state != CHOICE_OPEN || strcmp(c->request, request) != 0)) c = c->next;
    return c;
}
static void responded(DBusMessage *signal) {
    DBusMessageIter at;
    dbus_uint32_t how;
    if (!dbus_message_is_signal(signal, PORTAL_REQUEST, "Response") || !dbus_message_has_signature(signal, "ua{sv}")) return;
    Choice *c = choice_of(dbus_message_get_path(signal));
    if (!c) return;
    dbus_message_iter_init(signal, &at);
    dbus_message_iter_get_basic(&at, &how);
    dbus_message_iter_next(&at);
    if (how == 0u) take_results(c, at);
    settle(c);
}
// The portal says by which object it answers, or that it can't ask the person at all.
static void accepted(void *token, DBusMessage *answer) {
    Choice *c = choices;
    while (c && (c->state != CHOICE_OPEN || c->token != (uint32_t)(uintptr_t)token)) c = c->next;
    if (!c) return;
    DBusMessageIter at;
    const char *request;
    if (answer && dbus_message_iter_init(answer, &at) && bus_text(at, &request)) {
        (void)snprintf(c->request, sizeof c->request, "%s", request);
        return;
    }
    (void)fputs("Nothing on this desktop shows a dialog for files. Install xdg-desktop-portal and the part of it for your desktop.\n", stderr);
    settle(c);
}

// ---- What the app asks for

typedef struct { const uint8_t *at, *end; } Wire;
typedef struct { const char *at; size_t len; } Words;
static Words next_words(Wire *w) {
    if (w->end - w->at < 4) return (Words){ 0 };
    const size_t len = (size_t)w->at[0] | (size_t)w->at[1] << 8 | (size_t)w->at[2] << 16 | (size_t)w->at[3] << 24;
    w->at += 4;
    if (len > (size_t)(w->end - w->at)) { w->at = w->end; return (Words){ 0 }; }
    const Words out = { (const char *)w->at, len };
    w->at += len;
    return out;
}
static char *text_of(Words w) {
    char *text = w.len && ui_utf8_clamp((const uint8_t *)w.at, w.len, w.len) == w.len && !memchr(w.at, 0, w.len) ? malloc(w.len + 1u) : NULL;
    if (!text) return NULL;
    memcpy(text, w.at, w.len);
    text[w.len] = 0;
    return text;
}
static void option_text(DBusMessageIter *all, const char *name, Words words) {
    char *text = text_of(words);
    if (text) bus_option(all, name, DBUS_TYPE_STRING, &text);
    free(text);
}
// Files that end in one of them, in small or large letters: a(sa(us)).
static void option_types(DBusMessageIter *all, Wire types) {
    DBusMessageIter pair, box, filters, filter, patterns;
    const char *name = "filters";
    char label[256] = "";
    size_t n = 0u;
    for (Wire w = types; w.at < w.end;) {
        const Words t = next_words(&w);
        if (t.len && n < sizeof label) n += (size_t)snprintf(label + n, sizeof label - n, "%s*.%.*s", n ? ", " : "", (int)t.len, t.at);
    }
    label[ui_utf8_clamp((const uint8_t *)label, strlen(label), strlen(label))] = 0;
    if (!label[0]) return;
    const char *shown = label;
    (void)dbus_message_iter_open_container(all, DBUS_TYPE_DICT_ENTRY, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_STRING, &name);
    (void)dbus_message_iter_open_container(&pair, DBUS_TYPE_VARIANT, "a(sa(us))", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_ARRAY, "(sa(us))", &filters);
    (void)dbus_message_iter_open_container(&filters, DBUS_TYPE_STRUCT, NULL, &filter);
    (void)dbus_message_iter_append_basic(&filter, DBUS_TYPE_STRING, &shown);
    (void)dbus_message_iter_open_container(&filter, DBUS_TYPE_ARRAY, "(us)", &patterns);
    while (types.at < types.end) {
        const Words t = next_words(&types);
        char glob[256] = "*.";
        size_t at = 2u;
        for (size_t i = 0; i < t.len && at + 5u < sizeof glob; i++) {
            const char c = t.at[i], other = (char)(c ^ 0x20);
            const bool letter = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
            at += (size_t)snprintf(glob + at, sizeof glob - at, letter ? "[%c%c]" : "%c", c, other);
        }
        if (!t.len || ui_utf8_clamp((const uint8_t *)glob, at, at) != at) continue;
        DBusMessageIter one;
        const dbus_uint32_t by_name = 0u;
        const char *pattern = glob;
        (void)dbus_message_iter_open_container(&patterns, DBUS_TYPE_STRUCT, NULL, &one);
        (void)dbus_message_iter_append_basic(&one, DBUS_TYPE_UINT32, &by_name);
        (void)dbus_message_iter_append_basic(&one, DBUS_TYPE_STRING, &pattern);
        (void)dbus_message_iter_close_container(&patterns, &one);
    }
    (void)dbus_message_iter_close_container(&filter, &patterns);
    (void)dbus_message_iter_close_container(&filters, &filter);
    (void)dbus_message_iter_close_container(&box, &filters);
    (void)dbus_message_iter_close_container(&pair, &box);
    (void)dbus_message_iter_close_container(all, &pair);
}

bool portal_files(Window *w, uint32_t token, const uint8_t *wire, size_t len) {
    static uint32_t last;
    DBusConnection *bus = len ? bus_session() : NULL;
    Choice *c = bus ? calloc(1, sizeof *c) : NULL;
    if (!c) return false;
    *c = (Choice){ .next = choices, .host = w->handle, .token = token };
    choices = c;
    static enum { RESPONSES_UNHEARD, RESPONSES_HEARD } responses;
    if (responses == RESPONSES_UNHEARD) bus_hear(bus, PORTAL_REQUEST, "type='signal',interface='" PORTAL_REQUEST "',member='Response'", responded);
    responses = RESPONSES_HEARD;
    // The answer may come before we hear by which object, so it gets a name that we know already.
    char name[32], sender[128];
    (void)snprintf(name, sizeof name, "codevisor%u", ++last);
    (void)snprintf(sender, sizeof sender, "%s", dbus_bus_get_unique_name(bus) + 1);
    for (char *at = sender; *at; at++) if (*at == '.') *at = '_';
    (void)snprintf(c->request, sizeof c->request, PORTAL_PATH "/request/%s/%s", sender, name);

    Wire in = { wire + 1, wire + len };
    const uint8_t how = wire[0];
    const Words message = next_words(&in), prompt = next_words(&in), folder = next_words(&in), file = next_words(&in);
    DBusMessage *call = dbus_message_new_method_call(PORTAL, PORTAL_PATH, "org.freedesktop.portal.FileChooser", how & PANEL_SAVE ? "SaveFile" : "OpenFile");
    if (!call) { drop(c); return false; }
    DBusMessageIter at, all;
    char *title = text_of(message), *start = text_of(folder);
    const char *parent = w->desktop->foreign(w), *words = title ? title : "", *handle = name;
    const dbus_bool_t yes = TRUE, many = (how & PANEL_MANY) != 0, folders = !(how & PANEL_FILES);
    dbus_message_iter_init_append(call, &at);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_STRING, &parent);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_STRING, &words);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &all);
    bus_option(&all, "handle_token", DBUS_TYPE_STRING, &handle);
    bus_option(&all, "modal", DBUS_TYPE_BOOLEAN, &yes);
    option_text(&all, "accept_label", prompt);
    if (how & PANEL_SAVE) option_text(&all, "current_name", file);
    else {
        bus_option(&all, "multiple", DBUS_TYPE_BOOLEAN, &many);
        bus_option(&all, "directory", DBUS_TYPE_BOOLEAN, &folders);
    }
    if (start) bus_option_path(&all, "current_folder", start);
    option_types(&all, in);
    (void)dbus_message_iter_close_container(&at, &all);
    free(title);
    free(start);
    bus_ask(bus, call, accepted, (void *)(uintptr_t)token);
    return true;
}

size_t portal_chosen(uint64_t host, uint32_t token, uint8_t *out, size_t cap) {
    Choice *c = choices;
    while (c && (c->state != CHOICE_MADE || c->host != host || c->token != token)) c = c->next;
    if (!c) return 0u;
    const size_t len = c->len;
    if (!out || cap < len) return len;
    memcpy(out, c->paths, len);
    drop(c);
    return len;
}

void portal_forget(uint64_t host) {
    for (Choice *c = choices, *next; c; c = next) {
        next = c->next;
        if (c->host != host) continue;
        if (c->state == CHOICE_OPEN) bus_say(bus_session(), dbus_message_new_method_call(PORTAL, c->request, PORTAL_REQUEST, "Close"));
        drop(c);
    }
}

// ---- Notices

// The last one. The next takes its place, so they don't pile up.
static struct {
    uint64_t host;
    dbus_uint32_t number;
    char token[128]; // By which the window may come to the front.
} notice;

static void notice_news(DBusMessage *signal) {
    dbus_uint32_t number = 0u;
    const char *text = NULL;
    if (!dbus_message_get_args(signal, NULL, DBUS_TYPE_UINT32, &number, DBUS_TYPE_STRING, &text, DBUS_TYPE_INVALID) || !number || number != notice.number) return;
    if (dbus_message_is_signal(signal, NOTICES, "ActivationToken")) (void)snprintf(notice.token, sizeof notice.token, "%s", text);
    if (!dbus_message_is_signal(signal, NOTICES, "ActionInvoked")) return;
    BORROW(w, notice.host);
    if (w && w->desktop) w->desktop->raise(w, notice.token);
    notice.token[0] = 0;
}
static void notice_sent(void *context, DBusMessage *answer) {
    (void)context;
    if (!answer || !dbus_message_get_args(answer, NULL, DBUS_TYPE_UINT32, &notice.number, DBUS_TYPE_INVALID)) notice.number = 0u;
}
bool portal_notice(Window *w, const uint8_t *text, size_t len) {
    // Nobody has to be told what they see.
    if (w->focus == WINDOW_FOCUSED) return false;
    DBusConnection *bus = bus_session();
    char *summary = bus ? text_of((Words){ (const char *)text, len }) : NULL;
    DBusMessage *call = summary ? dbus_message_new_method_call(NOTICES, NOTICES_PATH, NOTICES, "Notify") : NULL;
    if (!call) { free(summary); return false; }
    static enum { CLICKS_UNHEARD, CLICKS_HEARD } clicks;
    if (clicks == CLICKS_UNHEARD) bus_hear(bus, NOTICES, "type='signal',interface='" NOTICES "',path='" NOTICES_PATH "'", notice_news);
    clicks = CLICKS_HEARD;
    notice.host = w->handle;
    const char *app = w->title && w->title[0] ? w->title : "Codevisor", *icon = APP_ID, *body = "", *id = APP_ID;
    const char *actions[] = { "default", "Open" }, *const *offered = actions;
    const dbus_int32_t until_read = -1;
    (void)dbus_message_append_args(call, DBUS_TYPE_STRING, &app, DBUS_TYPE_UINT32, &notice.number, DBUS_TYPE_STRING, &icon, DBUS_TYPE_STRING, &summary,
        DBUS_TYPE_STRING, &body, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &offered, 2, DBUS_TYPE_INVALID);
    DBusMessageIter at, hints;
    dbus_message_iter_init_append(call, &at);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &hints);
    bus_option(&hints, "desktop-entry", DBUS_TYPE_STRING, &id);
    (void)dbus_message_iter_close_container(&at, &hints);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_INT32, &until_read);
    free(summary);
    bus_ask(bus, call, notice_sent, NULL);
    return true;
}
