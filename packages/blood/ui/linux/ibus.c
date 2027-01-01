// See ibus.h. We speak with IBus's portal, which is on the bus of the session, and where Fcitx takes its place. Nothing
// waits: each key goes out and stays in a queue until the answer comes.
#define _GNU_SOURCE
#include "ibus.h"
#include "bus.h"
#include <string.h>

#define NAME "org.freedesktop.portal.IBus"
#define CONTEXT "org.freedesktop.IBus.InputContext"
#define PATIENCE_NS 1000000000uLL // An input method that hangs must not take the keyboard with it.
enum { QUEUE = 64, NUMBERS = 4 };
// IBusCapabilite, IBusModifierType, IBusInputPurpose, IBusInputHints, IBusPreeditFocusMode and IBusAttrType.
enum { CAN_SHOW_MARKED = 1u, CAN_FOCUS = 8u, STATE_SHIFT = 1u, STATE_CTRL = 4u, STATE_ALT = 8u, STATE_SUPER = 64u };
enum { STATE_RELEASED = 1 << 30, PURPOSE_FREE = 0u, PURPOSE_PASSWORD = 8u, HINT_NONE = 0u, HINT_PRIVATE = 2048u, LEAVING_COMMITS = 1, ATTRIBUTE_BACKGROUND = 3 };

typedef struct {
    Window *window;
    Key key;
    enum { NO_MARK, HAS_MARK, COMMITTED_MARK } composition;
    uint32_t number;
    uint64_t since;
    enum { ANSWER_WAITS, ANSWER_TAKEN, ANSWER_REFUSED } answer;
} Waiting;

static struct {
    enum { METHOD_UNTRIED, METHOD_COMES, METHOD_READY, METHOD_NONE } state;
    char path[128]; // METHOD_READY: its name for our texts.
    Window *window; // Whose text has the keyboard, or NULL.
    Letters letters; // What it was told of that text.
    int32_t at[4];
    Waiting queue[QUEUE];
    uint32_t first, count, last_number;
    // What is typed but not yet decided.
    struct { char *text; enum { MARKED_HIDDEN, MARKED_SHOWN } shown; enum { MARKED_GOES, MARKED_STAYS } on_leaving; int32_t begin, end; } marked;
} method;

// ---- What it is told

static DBusMessage *call(const char *interface, const char *name) { return dbus_message_new_method_call(NAME, method.path, interface, name); }
static void say(const char *name) { bus_say(bus_session(), call(CONTEXT, name)); }
static void say_numbers(const char *name, const uint32_t *all, uint32_t count) {
    DBusMessage *message = call(CONTEXT, name);
    for (uint32_t i = 0; message && i < count; i++) (void)dbus_message_append_args(message, DBUS_TYPE_UINT32, &all[i], DBUS_TYPE_INVALID);
    bus_say(bus_session(), message);
}
static void say_place(void) {
    DBusMessage *message = call(CONTEXT, "SetCursorLocation");
    const int32_t *at = method.at;
    if (message) (void)dbus_message_append_args(message, DBUS_TYPE_INT32, &at[0], DBUS_TYPE_INT32, &at[1], DBUS_TYPE_INT32, &at[2], DBUS_TYPE_INT32, &at[3], DBUS_TYPE_INVALID);
    bus_say(bus_session(), message);
}
static void say_purpose(void) {
    DBusMessage *message = call(DBUS_INTERFACE_PROPERTIES, "Set");
    const char *interface = CONTEXT, *name = "ContentType";
    const bool secret = method.letters == LETTERS_ARE_SECRET;
    const uint32_t purpose = secret ? PURPOSE_PASSWORD : PURPOSE_FREE, hints = secret ? HINT_PRIVATE : HINT_NONE;
    DBusMessageIter at, box, pair;
    if (!message) return;
    (void)dbus_message_append_args(message, DBUS_TYPE_STRING, &interface, DBUS_TYPE_STRING, &name, DBUS_TYPE_INVALID);
    dbus_message_iter_init_append(message, &at);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_VARIANT, "(uu)", &box);
    (void)dbus_message_iter_open_container(&box, DBUS_TYPE_STRUCT, NULL, &pair);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_UINT32, &purpose);
    (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_UINT32, &hints);
    (void)dbus_message_iter_close_container(&box, &pair);
    (void)dbus_message_iter_close_container(&at, &box);
    bus_say(bus_session(), message);
}
static void greet(void) {
    say_purpose();
    say("FocusIn");
    say_place();
}

// ---- The queue

// Keys that it didn't take go on, each only after those before it.
static void let_through(void) {
    while (method.count && method.queue[method.first].answer != ANSWER_WAITS) {
        const Waiting w = method.queue[method.first];
        method.first = (method.first + 1u) % QUEUE;
        method.count--;
        if (w.answer == ANSWER_REFUSED && w.window) {
            Key key = w.key;
            if (w.composition == COMMITTED_MARK) key.mods |= UI_MOD_CONFIRMED;
            keys_enter(w.window, key);
        }
    }
}
static void give_up(void) {
    method.state = METHOD_NONE;
    for (uint32_t i = 0; i < method.count; i++) method.queue[(method.first + i) % QUEUE].answer = ANSWER_REFUSED;
    let_through();
}
static void key_answered(void *number, DBusMessage *answer) {
    dbus_bool_t taken = FALSE;
    const bool good = answer && dbus_message_get_args(answer, NULL, DBUS_TYPE_BOOLEAN, &taken, DBUS_TYPE_INVALID);
    for (uint32_t i = 0; i < method.count; i++) {
        Waiting *w = &method.queue[(method.first + i) % QUEUE];
        if (w->number == (uint32_t)(uintptr_t)number) w->answer = taken ? ANSWER_TAKEN : ANSWER_REFUSED;
    }
    let_through();
    // It ended. Another one may be there when the next text gets the keyboard.
    if (!good && method.state == METHOD_READY) give_up();
}
static DBusMessage *key_call(uint32_t sym, uint32_t code, uint32_t held) {
    DBusMessage *message = call(CONTEXT, "ProcessKeyEvent");
    const uint32_t scan = code - 8u; // As the kernel counts, and not X11.
    if (message) (void)dbus_message_append_args(message, DBUS_TYPE_UINT32, &sym, DBUS_TYPE_UINT32, &scan, DBUS_TYPE_UINT32, &held, DBUS_TYPE_INVALID);
    return message;
}
bool ibus_sees(Window *w, uint32_t code, uint32_t held, Key key) {
    const bool asks = method.state == METHOD_READY && method.window == w && method.count < QUEUE;
    if (!asks && !method.count) return false;
    if (method.count == QUEUE) give_up();
    if (method.count == 0u && !asks) return false;
    const uint32_t number = ++method.last_number;
    method.queue[(method.first + method.count++) % QUEUE] = (Waiting){
        .window = w, .key = key, .number = number, .since = blood_ui_probe_clock(),
        .answer = asks ? ANSWER_WAITS : ANSWER_REFUSED,
        .composition = asks && method.marked.shown == MARKED_SHOWN && method.marked.text && *method.marked.text ? HAS_MARK : NO_MARK,
    };
    if (asks) bus_ask(bus_session(), key_call(key.sym, code, held), key_answered, (void *)(uintptr_t)number);
    return true;
}
void ibus_sees_release(const Window *w, uint32_t code, uint32_t held, uint32_t sym) {
    if (method.state == METHOD_READY && method.window == w) bus_say(bus_session(), key_call(sym, code, held | STATE_RELEASED));
}
uint64_t ibus_due(void) { return method.count ? method.queue[method.first].since + PATIENCE_NS : UINT64_MAX; }
void ibus_run(uint64_t now) { if (now >= ibus_due()) give_up(); }

// ---- What it says

static void show_marked(void) {
    const char *text = method.marked.shown == MARKED_SHOWN && method.marked.text ? method.marked.text : "";
    if (method.window) window_marks(method.window, (const uint8_t *)text, strlen(text), method.marked.begin, method.marked.end);
}
static void forget_marked(void) {
    free(method.marked.text);
    method.marked = (typeof(method.marked)){ 0 };
}
// What was begun stays as it is, or goes, as the input method said.
static void settle(void) {
    const char *text = method.marked.text;
    if (method.window && text && *text && method.marked.shown == MARKED_SHOWN) {
        if (method.marked.on_leaving == MARKED_STAYS) window_types(method.window, (const uint8_t *)text, strlen(text));
        else window_marks(method.window, NULL, 0u, 0, 0);
    }
    forget_marked();
}

// Goes into the variant with one of its structs, and past the name and the notes that each of them begins with.
static bool enter_struct(DBusMessageIter *at, DBusMessageIter *in) {
    if (!bus_enter(at) || dbus_message_iter_get_arg_type(at) != DBUS_TYPE_STRUCT) return false;
    dbus_message_iter_recurse(at, in);
    return dbus_message_iter_next(in) && dbus_message_iter_next(in);
}
// An IBusText. `all` gets the list of how its parts look.
static const char *text_of(DBusMessageIter at, DBusMessageIter *all) {
    DBusMessageIter in, list;
    const char *text = NULL;
    if (!enter_struct(&at, &in) || !bus_text(in, &text)) return NULL;
    if (all) *all = dbus_message_iter_next(&in) && enter_struct(&in, &list) ? list : (DBusMessageIter){ 0 };
    return text;
}
static int32_t bytes_at(const char *text, int64_t letters) {
    const size_t len = strlen(text);
    size_t i = 0u;
    for (; i < len && letters > 0; letters--) for (i++; i < len && ((uint8_t)text[i] & 0xC0u) == 0x80u;) i++;
    return (int32_t)i;
}
// The part that is being chosen has another background. Without one there is only the caret.
static void find_chosen(DBusMessageIter list, const char *text, int64_t caret) {
    method.marked.begin = method.marked.end = bytes_at(text, caret);
    if (dbus_message_iter_get_arg_type(&list) != DBUS_TYPE_ARRAY) return;
    DBusMessageIter each, in;
    for (dbus_message_iter_recurse(&list, &each); dbus_message_iter_get_arg_type(&each) != DBUS_TYPE_INVALID; (void)dbus_message_iter_next(&each)) {
        DBusMessageIter one = each;
        int64_t is[NUMBERS] = { 0 }; // Its kind, its color, and from which letter to which.
        if (!enter_struct(&one, &in)) continue;
        for (uint32_t i = 0; i < NUMBERS && bus_number(in, &is[i]); i++) if (!dbus_message_iter_next(&in)) break;
        if (is[0] != ATTRIBUTE_BACKGROUND || is[3] <= is[2]) continue;
        method.marked.begin = bytes_at(text, is[2]);
        method.marked.end = bytes_at(text, is[3]);
        return;
    }
}
static void hears_marked(DBusMessageIter at) {
    DBusMessageIter list = { 0 };
    int64_t caret = 0, shown = 1, mode = 0;
    const char *text = text_of(at, &list);
    if (!text) return;
    if (dbus_message_iter_next(&at)) (void)bus_number(at, &caret);
    if (dbus_message_iter_next(&at)) (void)bus_number(at, &shown);
    if (dbus_message_iter_next(&at)) (void)bus_number(at, &mode);
    forget_marked();
    method.marked.text = strdup(text);
    method.marked.shown = shown ? MARKED_SHOWN : MARKED_HIDDEN;
    method.marked.on_leaving = mode == LEAVING_COMMITS ? MARKED_STAYS : MARKED_GOES;
    find_chosen(list, text, caret);
    show_marked();
}
// A key that it made itself, or gives back.
static void hears_key(DBusMessageIter at) {
    int64_t sym = 0, scan = 0, state = 0;
    if (!bus_number(at, &sym) || !dbus_message_iter_next(&at) || !bus_number(at, &scan) || !dbus_message_iter_next(&at) || !bus_number(at, &state)) return;
    if (!method.window || state & STATE_RELEASED) return;
    const uint32_t mods = (state & STATE_SHIFT ? UI_MOD_SHIFT : 0u) | (state & STATE_CTRL ? UI_MOD_CMD : 0u) | (state & STATE_ALT ? UI_MOD_OPT : 0u) | (state & STATE_SUPER ? UI_MOD_CTRL : 0u);
    keys_enter(method.window, keys_named((uint32_t)sym, mods));
}
static void heard(DBusMessage *signal) {
    const char *name = dbus_message_get_member(signal);
    DBusMessageIter at;
    if (method.state != METHOD_READY || !name || !dbus_message_has_path(signal, method.path)) return;
    const bool says = dbus_message_iter_init(signal, &at);
    if (!strcmp(name, "CommitText")) {
        const char *text = says ? text_of(at, NULL) : NULL;
        if (!text || !method.window) return;
        // Hangul can clear the preedit before committing, then give the key back.
        // Mark only the outstanding key that produced the commit.
        if (*text && method.count) {
            Waiting *w = &method.queue[method.first];
            if (w->window == method.window && w->composition == HAS_MARK) w->composition = COMMITTED_MARK;
        }
        window_types(method.window, (const uint8_t *)text, strlen(text));
        // Some say what is marked from now on only when that changed.
        show_marked();
    } else if (!strcmp(name, "UpdatePreeditText") || !strcmp(name, "UpdatePreeditTextWithMode")) {
        if (says) hears_marked(at);
    } else if (!strcmp(name, "ShowPreeditText") || !strcmp(name, "HidePreeditText")) {
        method.marked.shown = *name == 'S' ? MARKED_SHOWN : MARKED_HIDDEN;
        show_marked();
    } else if (!strcmp(name, "ForwardKeyEvent") && says) hears_key(at);
}

// ---- Who it is for

static void comes(void *context, DBusMessage *answer) {
    (void)context;
    static enum { HEARS_NOTHING, HEARS_SIGNALS } hears;
    const char *path = NULL;
    const bool good = answer && dbus_message_get_args(answer, NULL, DBUS_TYPE_OBJECT_PATH, &path, DBUS_TYPE_INVALID) && strlen(path) < sizeof method.path;
    method.state = good ? METHOD_READY : METHOD_NONE;
    if (!good) return;
    (void)strcpy(method.path, path);
    if (hears == HEARS_NOTHING) bus_hear(bus_session(), CONTEXT, "type='signal',sender='" NAME "',interface='" CONTEXT "'", heard);
    hears = HEARS_SIGNALS;
    say_numbers("SetCapabilities", (const uint32_t[]){ CAN_SHOW_MARKED | CAN_FOCUS }, 1u);
    if (method.window) greet();
}
// Whether the person chose one of these. Otherwise it is only used if it runs already, as on GNOME.
static bool is_wanted(void) {
    static const char *const from[] = { "XMODIFIERS", "GTK_IM_MODULE", "QT_IM_MODULE" };
    for (size_t i = 0; i < sizeof from / sizeof *from; i++) {
        const char *is = getenv(from[i]);
        if (is && (strstr(is, "ibus") || strstr(is, "fcitx"))) return true;
    }
    return false;
}
static void fetch(void) {
    DBusConnection *bus = bus_session();
    DBusMessage *message = bus ? dbus_message_new_method_call(NAME, "/org/freedesktop/IBus", "org.freedesktop.IBus.Portal", "CreateInputContext") : NULL;
    const char *who = APP_ID;
    method.state = message ? METHOD_COMES : METHOD_NONE;
    if (!message) return;
    (void)dbus_message_append_args(message, DBUS_TYPE_STRING, &who, DBUS_TYPE_INVALID);
    dbus_message_set_auto_start(message, is_wanted());
    bus_ask(bus, message, comes, NULL);
}
void ibus_follows(Window *w, CaretNews news, const int32_t at[4]) {
    const Letters letters = keys_letters(w);
    if (letters == LETTERS_ARE_KEYS) { ibus_leaves(w); return; }
    const bool other = method.window != w, moved = memcmp(at, method.at, sizeof method.at) != 0, secret = letters != method.letters;
    if (other && method.window) ibus_leaves(method.window);
    method.window = w;
    method.letters = letters;
    memcpy(method.at, at, sizeof method.at);
    if ((other || news == CARET_ANEW) && (method.state == METHOD_UNTRIED || method.state == METHOD_NONE)) fetch();
    if (method.state != METHOD_READY) return;
    if (!other && news == CARET_ANEW) {
        // The app has the marked text already.
        forget_marked();
        say("Reset");
    }
    if (other) greet();
    else if (secret) say_purpose();
    if (!other && moved) say_place();
}
void ibus_leaves(Window *w) {
    for (uint32_t i = 0; i < method.count; i++) {
        Waiting *one = &method.queue[(method.first + i) % QUEUE];
        if (one->window == w && one->answer == ANSWER_WAITS) one->answer = ANSWER_REFUSED;
    }
    let_through();
    if (method.window != w) return;
    settle();
    method.window = NULL;
    if (method.state != METHOD_READY) return;
    say("FocusOut");
}
