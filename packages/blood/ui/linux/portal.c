// The dialogs for files, which the desktop shows for us, and its notices.
#include "portal.h"
#include "bus.h"
#include "cargo.h"
#include <stdio.h>
#include <string.h>

bool sound_play(Words path);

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

static void option_text(DBusMessageIter *all, const char *name, Words words) {
    char *text = words_copy(words);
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
        const Words t = wire_words(&w);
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
        const Words t = wire_words(&types);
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

    Wire in = wire_of(wire + 1, len - 1u);
    const uint8_t how = wire[0];
    const Words message = wire_words(&in), prompt = wire_words(&in), folder = wire_words(&in), file = wire_words(&in);
    DBusMessage *call = dbus_message_new_method_call(PORTAL, PORTAL_PATH, "org.freedesktop.portal.FileChooser", how & PANEL_SAVE ? "SaveFile" : "OpenFile");
    if (!call) { drop(c); return false; }
    DBusMessageIter at, all;
    char *title = words_copy(message), *start = words_copy(folder);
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

static void forget_notices(uint64_t host);
void portal_forget(uint64_t host) {
    forget_notices(host);
    for (Choice *c = choices, *next; c; c = next) {
        next = c->next;
        if (c->host != host) continue;
        if (c->state == CHOICE_OPEN) bus_say(bus_session(), dbus_message_new_method_call(PORTAL, c->request, PORTAL_REQUEST, "Close"));
        drop(c);
    }
}

// ---- Notices
// One slot per in-flight or displayed notice. Never reuse one while its Notify reply could still arrive.
// When full, refuse the request immediately. Zero is reserved for the original untargeted notice.
typedef struct {
    enum { AVAILABLE, SENDING, WITHDRAWN, ACCEPTED, DISPLAYED, OPENED, CLOSED, FAILED } state;
    uint64_t host, key;
    uint32_t number;
    char activation[256];
} Notice;
enum { NOTICE_LIMIT = 128 };
static Notice notices[NOTICE_LIMIT];

static void close_notice(Notice *n) {
    if (n->state == SENDING) { n->state = WITHDRAWN; return; }
    if (n->state == WITHDRAWN) return;
    if (n->state == DISPLAYED || n->state == ACCEPTED || n->state == OPENED) {
        DBusMessage *call = dbus_message_new_method_call(NOTICES, NOTICES_PATH, NOTICES, "CloseNotification");
        if (call) {
            (void)dbus_message_append_args(call, DBUS_TYPE_UINT32, &n->number, DBUS_TYPE_INVALID);
            bus_say(bus_session(), call);
        }
    }
    *n = (Notice){0};
}
static void forget_notices(uint64_t host) {
    for (Notice *n = notices; n < notices + NOTICE_LIMIT; ++n) if (n->host == host) close_notice(n);
}
static void notice_news(DBusMessage *signal) {
    uint32_t number, reason;
    const char *text = NULL;
    const bool closed = dbus_message_is_signal(signal, NOTICES, "NotificationClosed");
    if (closed) {
        if (!dbus_message_get_args(signal, NULL, DBUS_TYPE_UINT32, &number, DBUS_TYPE_UINT32, &reason, DBUS_TYPE_INVALID)) return;
    } else if (!dbus_message_get_args(signal, NULL, DBUS_TYPE_UINT32, &number, DBUS_TYPE_STRING, &text, DBUS_TYPE_INVALID)) return;
    for (Notice *n = notices; n < notices + NOTICE_LIMIT; ++n) {
        if ((n->state != DISPLAYED && n->state != ACCEPTED) || n->number != number) continue;
        if (closed) n->state = n->key ? CLOSED : AVAILABLE;
        else if (dbus_message_is_signal(signal, NOTICES, "ActivationToken"))
            (void)snprintf(n->activation, sizeof n->activation, "%s", text);
        else if (dbus_message_is_signal(signal, NOTICES, "ActionInvoked") && !strcmp(text, "default")) {
            n->state = n->key ? OPENED : AVAILABLE;
            BORROW(w, n->host);
            if (w && w->desktop) w->desktop->raise(w, n->activation);
        }
        return;
    }
}
static void notice_sent(void *context, DBusMessage *answer) {
    Notice *n = context;
    const bool withdrawn = n->state == WITHDRAWN;
    if (!answer || !dbus_message_get_args(answer, NULL, DBUS_TYPE_UINT32, &n->number, DBUS_TYPE_INVALID) || !n->number) {
        n->state = withdrawn || !n->key ? AVAILABLE : FAILED;
        return;
    }
    n->state = n->key ? ACCEPTED : DISPLAYED;
    if (withdrawn) close_notice(n);
}
static bool send_notice(Window *w, uint64_t key, const char *summary, const char *body, const char *sound) {
    DBusConnection *bus = bus_session();
    if (!bus) return false;
    Notice *slot = NULL;
    for (Notice *n = notices; n < notices + NOTICE_LIMIT; ++n) {
        if (n->host == w->handle && n->key == key) close_notice(n);
        if (n->state == AVAILABLE) slot = n;
    }
    if (!slot) return false;
    DBusMessage *call = dbus_message_new_method_call(NOTICES, NOTICES_PATH, NOTICES, "Notify");
    if (!call) return false;
    static enum { CLICKS_UNHEARD, CLICKS_HEARD } clicks;
    if (clicks == CLICKS_UNHEARD) bus_hear(bus, NOTICES, "type='signal',sender='" NOTICES "',interface='" NOTICES "',path='" NOTICES_PATH "'", notice_news);
    clicks = CLICKS_HEARD;
    *slot = (Notice){ .state = SENDING, .host = w->handle, .key = key };
    const char *app = "Codevisor", *icon = APP_ID, *id = APP_ID;
    const char *actions[] = { "default", "Open" }, *const *offered = actions;
    const dbus_int32_t until_read = -1;
    (void)dbus_message_append_args(call, DBUS_TYPE_STRING, &app, DBUS_TYPE_UINT32, &slot->number, DBUS_TYPE_STRING, &icon, DBUS_TYPE_STRING, &summary,
        DBUS_TYPE_STRING, &body, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &offered, 2, DBUS_TYPE_INVALID);
    DBusMessageIter at, hints;
    dbus_message_iter_init_append(call, &at);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &hints);
    bus_option(&hints, "desktop-entry", DBUS_TYPE_STRING, &id);
    if (sound && *sound && *sound != '/') bus_option(&hints, "sound-name", DBUS_TYPE_STRING, &sound);
    else if (sound) {
        const dbus_bool_t quiet = TRUE;
        if (*sound) (void)sound_play((Words){ sound, strlen(sound) });
        bus_option(&hints, "suppress-sound", DBUS_TYPE_BOOLEAN, &quiet);
    }
    (void)dbus_message_iter_close_container(&at, &hints);
    (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_INT32, &until_read);
    bus_ask(bus, call, notice_sent, slot);
    return true;
}
bool portal_notice(Window *w, const uint8_t *text, size_t len) {
    if (w->focus == WINDOW_FOCUSED) return false;
    char *summary = words_copy((Words){ (const char *)text, len });
    const bool sent = summary && send_notice(w, 0, summary, "", NULL);
    free(summary);
    return sent;
}
// Chat text is plain text, even when the desktop accepts markup in a notification body.
static char *plain_body(Words words) {
    char *text = words_copy(words);
    if (!text || !strpbrk(text, "<>&")) return text;
    Bytes escaped = {0};
    for (char *p = text; ; ++p) {
        const char *entity = *p == '<' ? "&lt;" : *p == '>' ? "&gt;" : *p == '&' ? "&amp;" : NULL;
        if (!bytes_add(&escaped, entity ? entity : p, entity ? strlen(entity) : 1)) { bytes_free(&escaped); break; }
        if (!*p) break;
    }
    free(text);
    return (char *)escaped.at;
}
uint64_t portal_alert(Window *w, uint64_t kind, uint64_t key, const uint8_t *wire, size_t len) {
    if (kind == ASK_PLAY) return sound_play((Words){ (const char *)wire, len });
    if (kind == ASK_BANNER) {
        if (!key || !len) return 0;
        Wire in = wire_of(wire, len);
        const Words title = wire_words(&in), body = wire_words(&in), sound = wire_words(&in);
        if (in.state != WIRE_GOOD || in.at != in.end) return 0;
        char *a = words_copy(title), *b = plain_body(body), *c = words_copy(sound);
        const bool sent = a && (b || !body.len) && (c || !sound.len) && send_notice(w, key, a, b ? b : "", c ? c : "");
        free(a); free(b); free(c);
        return sent;
    }
    for (Notice *n = notices; n < notices + NOTICE_LIMIT; ++n) {
        if (n->host != w->handle || !n->key) continue;
        if (kind == ASK_SENT && n->state == ACCEPTED) { n->state = DISPLAYED; return n->key; }
        if (kind == ASK_WITHDRAW && n->key == key) { close_notice(n); continue; }
        if ((kind == ASK_OPENED && n->state == OPENED) || (kind == ASK_CLOSED && n->state == CLOSED) ||
            (kind == ASK_FAILED && n->state == FAILED)) {
            const uint64_t result = n->key;
            close_notice(n);
            return result;
        }
    }
    return 0;
}
