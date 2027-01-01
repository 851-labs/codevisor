// See a11y.h. Here is the line to the readers, and what they hear without asking.
#define _GNU_SOURCE
#include "a11y_parts.h"
#include "bus.h"
#include <stdio.h>
#include <string.h>

#define REGISTRY "org.a11y.atspi.Registry"
#define OBJECT "org.a11y.atspi.Event.Object"
#define WINDOW "org.a11y.atspi.Event.Window"

static struct {
    enum { READERS_UNASKED, READERS_NONE, READERS_COME, READERS_LISTEN } state;
    struct { char name[64], path[A11Y_PATH]; } around; // The desktop that the registry put the app in.
    uint64_t *windows;
    uint32_t window_count;
    struct { uint64_t host, id; } focus; // What they think has the keyboard. Or none, with 0.
    struct { uint64_t host, id; A11yCaret is; } told; // And where the caret is.
} readers;

// The line goes with the bus, and then there is nobody.
static bool listen(void) {
    if (readers.state == READERS_LISTEN && !bus_line(BUS_READERS)) readers.state = READERS_NONE;
    return readers.state == READERS_LISTEN;
}

// ---- Places

void a11y_path(Place p, char out[A11Y_PATH]) {
    switch (p.is) {
        case AT_NOTHING: (void)strcpy(out, A11Y_NOTHING); return;
        case AT_APP: (void)strcpy(out, A11Y_ROOT); return;
        case AT_WINDOW: (void)snprintf(out, A11Y_PATH, "/org/a11y/atspi/accessible/%llx", (unsigned long long)p.host); return;
        case AT_NODE: (void)snprintf(out, A11Y_PATH, "/org/a11y/atspi/accessible/%llx/%llx", (unsigned long long)p.host, (unsigned long long)p.id); return;
    }
}
A11yWindows a11y_windows(void) { return (A11yWindows){ readers.window_count, readers.windows }; }
const char *a11y_self(void) { return dbus_bus_get_unique_name(bus_line(BUS_READERS)); }
static void add_address(DBusMessageIter *to, const char *name, const char *path) {
    DBusMessageIter pair;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_STRUCT, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_STRING, &name);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_OBJECT_PATH, &path);
    (void)dbus_message_iter_close_container(to, &pair);
}
void a11y_add_place(DBusMessageIter *to, Place p) {
    char path[A11Y_PATH];
    a11y_path(p, path);
    add_address(to, p.is == AT_NOTHING ? "" : a11y_self(), path);
}
void a11y_add_around(DBusMessageIter *to) { add_address(to, readers.around.name, *readers.around.path ? readers.around.path : A11Y_NOTHING); }

// ---- News

typedef struct {
    enum { WITH_NOTHING, WITH_TEXT, WITH_PLACE, WITH_NUMBER } is;
    const char *text;
    Place place;
    double number;
} With;
static void say(Place of, const char *interface, const char *name, const char *detail, int32_t a, int32_t b, With with) {
    static const char *const types[] = { "i", "s", "(so)", "d" };
    char path[A11Y_PATH];
    a11y_path(of, path);
    DBusMessage *signal = dbus_message_new_signal(path, interface, name);
    if (!signal) return;
    DBusMessageIter at, box, notes;
    dbus_message_iter_init_append(signal, &at);
    bus_puts(&at, detail);
    bus_puti(&at, a);
    bus_puti(&at, b);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_VARIANT, types[with.is], &box);
    switch (with.is) {
        case WITH_NOTHING: bus_puti(&box, 0); break;
        case WITH_TEXT: bus_puts(&box, with.text); break;
        case WITH_PLACE: a11y_add_place(&box, with.place); break;
        case WITH_NUMBER: bus_putd(&box, with.number); break;
    }
    (void)dbus_message_iter_close_container(&at, &box);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "{sv}", &notes);
    (void)dbus_message_iter_close_container(&at, &notes);
    bus_say(bus_line(BUS_READERS), signal);
}
static void say_state(Place of, uint32_t state, bool on) { say(of, OBJECT, "StateChanged", a11y_state_name(state), on, 0, (With){ 0 }); }
static Place node_place(const Window *w, uint64_t id) { return id ? (Place){ AT_NODE, w->handle, id } : (Place){ AT_WINDOW, w->handle, 0u }; }

static void hears_gone(void *window, uint64_t parent, uint32_t place, uint64_t id) {
    say(node_place(window, parent), OBJECT, "ChildrenChanged", "remove", (int32_t)place, 0, (With){ .is = WITH_PLACE, .place = node_place(window, id) });
}
static void hears_came(void *window, uint64_t parent, uint32_t place, uint64_t id) {
    say(node_place(window, parent), OBJECT, "ChildrenChanged", "add", (int32_t)place, 0, (With){ .is = WITH_PLACE, .place = node_place(window, id) });
}
static bool differ(const char *a, const char *b) { return strcmp(a ? a : "", b ? b : "") != 0; }
// The letters that went and those that came in their place.
static void say_text(Place of, const char *before, const char *now) {
    const size_t old_len = strlen(before), new_len = strlen(now);
    size_t head = 0u, tail = 0u;
    while (head < old_len && head < new_len && before[head] == now[head]) head++;
    while (head && ((uint8_t)before[head] & 0xC0u) == 0x80u) head--;
    while (tail < old_len - head && tail < new_len - head && before[old_len - tail - 1u] == now[new_len - tail - 1u]) tail++;
    while (tail && ((uint8_t)now[new_len - tail] & 0xC0u) == 0x80u) tail--;
    const struct { const char *name, *text; size_t len; } parts[] = { { "delete", before, old_len }, { "insert", now, new_len } };
    for (uint32_t i = 0; i < 2u; i++) {
        const size_t len = parts[i].len - head - tail;
        char *part = len ? strndup(parts[i].text + head, len) : NULL;
        if (part) say(of, OBJECT, "TextChanged", parts[i].name, a11y_letters(now, head), a11y_letters(part, len), (With){ .is = WITH_TEXT, .text = part });
        free(part);
    }
}
static void hears_changed(void *window, const TreeNode *before, const TreeNode *now) {
    Window *w = window;
    const Place at = node_place(w, now->is.id);
    if (differ(a11y_name(before), a11y_name(now))) say(at, OBJECT, "PropertyChange", "accessible-name", 0, 0, (With){ .is = WITH_TEXT, .text = a11y_name(now) });
    if (a11y_is_range(now)) {
        if (differ(before->value, now->value)) say(at, OBJECT, "PropertyChange", "accessible-value", 0, 0, (With){ .is = WITH_NUMBER, .number = a11y_number(now) });
    } else if (a11y_text(now)) {
        const char *old = a11y_text(before);
        if (differ(old, a11y_text(now))) say_text(at, old ? old : "", a11y_text(now));
    }
    char *was = a11y_description(before), *is = a11y_description(now);
    // Where the arrow keys are in a list, as in a menu, the app says by itself.
    if (now->is.role != UI_A11Y_ROLE_LIST && differ(was, is)) say(at, OBJECT, "PropertyChange", "accessible-description", 0, 0, (With){ .is = WITH_TEXT, .text = is ? is : "" });
    free(was);
    free(is);
    const uint64_t states = a11y_states(now), changed = a11y_states(before) ^ states;
    for (uint32_t i = 0; i < 64u; i++) if (changed >> i & 1u) say_state(at, i, states >> i & 1u);
    const TreeNode *around = changed & STATE(SELECTED) && states & STATE(SELECTED) ? tree_around(w->tree, now) : NULL;
    if (around) say(node_place(w, around->is.id), OBJECT, "SelectionChanged", "", 0, 0, (With){ 0 });
}

static void say_window(const Window *w) {
    const bool has = w->focus == WINDOW_FOCUSED;
    const Place at = node_place(w, 0u);
    say(at, WINDOW, has ? "Activate" : "Deactivate", "", 0, 0, (With){ .is = WITH_TEXT, .text = w->title ? w->title : "" });
    say_state(at, STATE_ACTIVE, has);
}
void a11y_renamed(Window *w) {
    if (listen() && w->tree) say(node_place(w, 0u), OBJECT, "PropertyChange", "accessible-name", 0, 0, (With){ .is = WITH_TEXT, .text = w->title });
}
void a11y_focus(Window *w) { if (listen() && w->tree) say_window(w); }

static void settle_focus(const Window *w) {
    const uint64_t host = w ? w->handle : 0u, id = w && w->tree ? w->tree->focus : 0u;
    if (host == readers.focus.host && id == readers.focus.id) return;
    BORROW(before, readers.focus.host);
    if (before && before->tree && readers.focus.id) say_state(node_place(before, readers.focus.id), STATE_FOCUSED, false);
    readers.focus = (typeof(readers.focus)){ host, id };
    readers.told.id = 0u;
    if (id) say_state(node_place(w, id), STATE_FOCUSED, true);
}
static void settle_caret(const Window *w) {
    const TreeNode *n = tree_find(w->tree, w->tree->focus);
    if (!n || !a11y_is_editor(w, n)) return;
    const A11yCaret is = a11y_caret(w, n), was = readers.told.is;
    const bool same_text = readers.told.host == w->handle && readers.told.id == n->is.id;
    if (same_text && is.from == was.from && is.to == was.to) return;
    // Of a selection, the end that moved has the caret.
    const int32_t caret = same_text && is.to == was.to ? is.from : is.to;
    readers.told = (typeof(readers.told)){ w->handle, n->is.id, { is.from, is.to, caret } };
    if (!same_text) return; // Readers ask for it when the focus moves.
    say(node_place(w, n->is.id), OBJECT, "TextCaretMoved", "", caret, 0, (With){ 0 });
    if (is.from != is.to || was.from != was.to) say(node_place(w, n->is.id), OBJECT, "TextSelectionChanged", "", 0, 0, (With){ 0 });
}
// The app may still have been changing what got the keyboard, so a reader hears of it last.
void a11y_settle(void) {
    if (!listen()) return;
    uint64_t keyed = 0u;
    for (uint32_t i = 0; i < readers.window_count; i++) {
        BORROW(w, readers.windows[i]);
        if (w && w->focus == WINDOW_FOCUSED) keyed = w->handle;
    }
    BORROW(w, keyed);
    settle_focus(w);
    if (w && w->tree) settle_caret(w);
}
int32_t a11y_told_caret(const Window *w, const TreeNode *n, A11yCaret is) {
    const bool told = readers.told.host == w->handle && readers.told.id == n->is.id && readers.told.is.from == is.from && readers.told.is.to == is.to;
    return told ? readers.told.is.caret : is.to;
}

uint64_t blood_ui_a11y_update(uint64_t host, const A11yNode *nodes, uint64_t count, const uint64_t *removed, uint64_t removed_count,
                              const uint8_t *text, uint64_t text_len, uint64_t focus, uint64_t focus_changed) {
    BORROW(w, host);
    if (!w || (count && !nodes) || (removed_count && !removed) || (text_len && !text)) return 0;
    if (!w->tree) return 1; // Nobody can read a window without a screen.
    const TreeListener listener = { .context = w, .gone = hears_gone, .came = hears_came, .changed = hears_changed };
    tree_take(w->tree, &(TreeNews){
        .nodes = nodes, .count = count, .removed = removed, .removed_count = removed_count, .text = text, .text_len = text_len,
        .focus_is = focus_changed ? FOCUS_MOVES : FOCUS_STAYS, .focus = focus,
    }, listen() ? &listener : NULL);
    return 1;
}
uint64_t blood_ui_a11y_announce(uint64_t host, const uint8_t *text, uint64_t len, uint64_t polite) {
    enum { LIVE_POLITE = 1, LIVE_ASSERTIVE = 2 }; // AtspiLive
    BORROW(w, host);
    if (!w || !text || !len) return 0;
    char *words = listen() ? strndup((const char *)text, ui_utf8_clamp(text, len, len)) : NULL;
    if (words) say(node_place(w, 0u), OBJECT, "Announcement", "", polite ? LIVE_POLITE : LIVE_ASSERTIVE, 0, (With){ .is = WITH_TEXT, .text = words });
    free(words);
    return 1;
}

// ---- The line

static void embedded(void *context, DBusMessage *answer) {
    (void)context;
    DBusMessageIter at, pair;
    const char *name, *path;
    if (!answer || !dbus_message_has_signature(answer, "(so)") || !dbus_message_iter_init(answer, &at)) return;
    dbus_message_iter_recurse(&at, &pair);
    if (!bus_text(pair, &name) || !dbus_message_iter_next(&pair) || !bus_text(pair, &path)) return;
    (void)snprintf(readers.around.name, sizeof readers.around.name, "%s", name);
    (void)snprintf(readers.around.path, sizeof readers.around.path, "%s", path);
    // A reader that runs already hears where the person is.
    for (uint32_t i = 0; i < readers.window_count; i++) {
        BORROW(w, readers.windows[i]);
        if (w && w->focus == WINDOW_FOCUSED) a11y_focus(w);
    }
}
static void address_comes(void *context, DBusMessage *answer) {
    (void)context;
    const char *address;
    const bool good = answer && dbus_message_get_args(answer, NULL, DBUS_TYPE_STRING, &address, DBUS_TYPE_INVALID) && *address;
    DBusConnection *to = good ? bus_readers(address, a11y_answer) : NULL;
    readers.state = to ? READERS_LISTEN : READERS_NONE;
    DBusMessage *message = to ? dbus_message_new_method_call(REGISTRY, A11Y_ROOT, "org.a11y.atspi.Socket", "Embed") : NULL;
    if (!message) return;
    DBusMessageIter at;
    dbus_message_iter_init_append(message, &at);
    a11y_add_place(&at, (Place){ .is = AT_APP });
    bus_ask(to, message, embedded, NULL);
}
static void connect_readers(void) {
    if (readers.state == READERS_COME || listen()) return;
    readers.state = READERS_COME;
    bus_ask(bus_session(), dbus_message_new_method_call("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress"), address_comes, NULL);
}
// Looks for a yes to IsEnabled or ScreenReaderEnabled in a list of settings.
static void read_status(DBusMessageIter at) {
    DBusMessageIter all, pair;
    if (dbus_message_iter_get_arg_type(&at) != DBUS_TYPE_ARRAY) return;
    for (dbus_message_iter_recurse(&at, &all); dbus_message_iter_get_arg_type(&all) == DBUS_TYPE_DICT_ENTRY; (void)dbus_message_iter_next(&all)) {
        const char *name;
        int64_t on = 0;
        dbus_message_iter_recurse(&all, &pair);
        if (!bus_text(pair, &name) || !dbus_message_iter_next(&pair) || !bus_number(pair, &on) || !on) continue;
        if (!strcmp(name, "IsEnabled") || !strcmp(name, "ScreenReaderEnabled")) connect_readers();
    }
}
static void status_comes(void *context, DBusMessage *answer) {
    (void)context;
    DBusMessageIter at;
    if (answer && dbus_message_iter_init(answer, &at)) read_status(at);
}
static void ask_status(void) {
    DBusMessage *message = dbus_message_new_method_call("org.a11y.Bus", "/org/a11y/bus", DBUS_INTERFACE_PROPERTIES, "GetAll");
    const char *interface = "org.a11y.Status";
    if (!message) return;
    (void)dbus_message_append_args(message, DBUS_TYPE_STRING, &interface, DBUS_TYPE_INVALID);
    // Without it running there is no reader either. We hear when it starts.
    dbus_message_set_auto_start(message, FALSE);
    bus_ask(bus_session(), message, status_comes, NULL);
}
static void status_changed(DBusMessage *signal) {
    DBusMessageIter at;
    if (!dbus_message_has_path(signal, "/org/a11y/bus") || !dbus_message_iter_init(signal, &at) || !dbus_message_iter_next(&at)) return;
    read_status(at);
}
static void owner_changed(DBusMessage *signal) {
    const char *name, *was, *is;
    if (!dbus_message_get_args(signal, NULL, DBUS_TYPE_STRING, &name, DBUS_TYPE_STRING, &was, DBUS_TYPE_STRING, &is, DBUS_TYPE_INVALID)) return;
    if (!strcmp(name, "org.a11y.Bus") && *is) ask_status();
}

void a11y_opens(Window *w) {
    uint64_t *grown = realloc(readers.windows, (readers.window_count + 1u) * sizeof *grown);
    w->tree = calloc(1, sizeof *w->tree);
    if (!grown || !w->tree) return;
    readers.windows = grown;
    readers.windows[readers.window_count++] = w->handle;
    if (listen()) {
        const Place at = { AT_WINDOW, w->handle, 0u };
        say((Place){ .is = AT_APP }, OBJECT, "ChildrenChanged", "add", (int32_t)readers.window_count - 1, 0, (With){ .is = WITH_PLACE, .place = at });
        say(at, WINDOW, "Create", "", 0, 0, (With){ .is = WITH_TEXT, .text = w->title ? w->title : "" });
    }
    if (readers.state != READERS_UNASKED) return;
    readers.state = READERS_NONE;
    DBusConnection *bus = bus_session();
    if (!bus) return;
    bus_hear(bus, DBUS_INTERFACE_PROPERTIES, "type='signal',sender='org.a11y.Bus',interface='" DBUS_INTERFACE_PROPERTIES "',path='/org/a11y/bus'", status_changed);
    bus_hear(bus, DBUS_INTERFACE_DBUS, "type='signal',sender='" DBUS_SERVICE_DBUS "',member='NameOwnerChanged',arg0='org.a11y.Bus'", owner_changed);
    ask_status();
}
void a11y_closes(Window *w) {
    for (uint32_t i = 0; i < readers.window_count; i++) {
        if (readers.windows[i] != w->handle) continue;
        memmove(readers.windows + i, readers.windows + i + 1u, (--readers.window_count - i) * sizeof *readers.windows);
        const Place at = { AT_WINDOW, w->handle, 0u };
        if (!listen()) break;
        say(at, WINDOW, "Destroy", "", 0, 0, (With){ .is = WITH_TEXT, .text = w->title ? w->title : "" });
        say((Place){ .is = AT_APP }, OBJECT, "ChildrenChanged", "remove", (int32_t)i, 0, (With){ .is = WITH_PLACE, .place = at });
        break;
    }
    if (w->tree) tree_free(w->tree);
    free(w->tree);
    w->tree = NULL;
}
