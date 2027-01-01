// The keyboard with an input method that this program plays itself, on a private bus. Run it with test.sh.
#define _GNU_SOURCE
#include "bus.h"
#include "ibus.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <xkbcommon/xkbcommon.h>

#define CONTEXT "org.freedesktop.IBus.InputContext"
#define PATH "/org/freedesktop/IBus/InputContext_1"
#define WAIT_NS 5000000000uLL
// Keys of an American keyboard. Each makes the input method do something else.
enum { KEY_RETURN = 36, KEY_NEXT = 104 /* keypad Enter */,
       KEY_MARKS = 38 /* a */, KEY_TYPES = 10 /* 1 */, KEY_REFUSED = 53 /* x */, KEY_LATE = 40 /* d */, KEY_HANGS = 43 /* h */, KEY_MENU = 135 };

// ---- The input method, on a thread of its own

static struct {
    pthread_mutex_t mu;
    pthread_cond_t ready;
    bool up;
    DBusMessage *late;
    char heard[4096]; // The names of all calls, and what comes with the last of each.
} method = { .mu = PTHREAD_MUTEX_INITIALIZER, .ready = PTHREAD_COND_INITIALIZER };

static void add_struct(DBusMessageIter *at, const char *of, const char *name, DBusMessageIter *box, DBusMessageIter *in) {
    DBusMessageIter notes;
    (void)dbus_message_iter_open_container(at, DBUS_TYPE_VARIANT, of, box);
    (void)dbus_message_iter_open_container(box, DBUS_TYPE_STRUCT, NULL, in);
    (void)dbus_message_iter_append_basic(in, DBUS_TYPE_STRING, &name);
    (void)dbus_message_iter_open_container(in, DBUS_TYPE_ARRAY, "{sv}", &notes);
    (void)dbus_message_iter_close_container(in, &notes);
}
static void end_struct(DBusMessageIter *at, DBusMessageIter *box, DBusMessageIter *in) {
    (void)dbus_message_iter_close_container(box, in);
    (void)dbus_message_iter_close_container(at, box);
}
// An IBusText, whose letters from `lo` to `hi` have another background.
static void add_text(DBusMessageIter *at, const char *text, uint32_t lo, uint32_t hi) {
    DBusMessageIter box, in, list_box, list, each, one_box, one;
    add_struct(at, "(sa{sv}sv)", "IBusText", &box, &in);
    (void)dbus_message_iter_append_basic(&in, DBUS_TYPE_STRING, &text);
    add_struct(&in, "(sa{sv}av)", "IBusAttrList", &list_box, &list);
    (void)dbus_message_iter_open_container(&list, DBUS_TYPE_ARRAY, "v", &each);
    const uint32_t looks[2][4] = { { 1u, 1u, 0u, 9u }, { 3u, 0xFFu, lo, hi } }; // Everything has a line under it.
    for (uint32_t i = 0; i < 2u; i++) {
        add_struct(&each, "(sa{sv}uuuu)", "IBusAttribute", &one_box, &one);
        for (uint32_t k = 0; k < 4u; k++) (void)dbus_message_iter_append_basic(&one, DBUS_TYPE_UINT32, &looks[i][k]);
        end_struct(&each, &one_box, &one);
    }
    (void)dbus_message_iter_close_container(&list, &each);
    end_struct(&in, &list_box, &list);
    end_struct(at, &box, &in);
}
static void send_text(DBusConnection *bus, const char *to, const char *name, const char *text) {
    DBusMessage *signal = dbus_message_new_signal(PATH, CONTEXT, name);
    DBusMessageIter at;
    (void)dbus_message_set_destination(signal, to);
    dbus_message_iter_init_append(signal, &at);
    add_text(&at, text, 1u, 2u);
    if (*name == 'U') {
        const uint32_t caret = 2u, mode = 1u;
        const dbus_bool_t shown = TRUE;
        (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_UINT32, &caret);
        (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_BOOLEAN, &shown);
        (void)dbus_message_iter_append_basic(&at, DBUS_TYPE_UINT32, &mode);
    }
    (void)dbus_connection_send(bus, signal, NULL);
    dbus_message_unref(signal);
}
static void answer(DBusConnection *bus, DBusMessage *call, dbus_bool_t taken) {
    DBusMessage *yes = dbus_message_new_method_return(call);
    (void)dbus_message_append_args(yes, DBUS_TYPE_BOOLEAN, &taken, DBUS_TYPE_INVALID);
    (void)dbus_connection_send(bus, yes, NULL);
    dbus_message_unref(yes);
}
static void take_key(DBusConnection *bus, DBusMessage *call, uint32_t code) {
    const char *to = dbus_message_get_sender(call);
    switch (code + 8u) {
        case KEY_MARKS: send_text(bus, to, "UpdatePreeditTextWithMode", "\xE3\x81\x82\xE3\x81\x84"); answer(bus, call, TRUE); break;
        case KEY_TYPES: send_text(bus, to, "CommitText", "\xE4\xBD\xA0\xE5\xA5\xBD"); answer(bus, call, TRUE); break;
        case KEY_RETURN:
            send_text(bus, to, "UpdatePreeditText", "");
            send_text(bus, to, "CommitText", "ok");
            answer(bus, call, FALSE);
            break;
        case KEY_LATE: method.late = dbus_message_ref(call); break;
        case KEY_HANGS: break;
        default:
            answer(bus, call, FALSE);
            if (!method.late) break;
            answer(bus, method.late, FALSE);
            dbus_message_unref(method.late);
            method.late = NULL;
    }
}
static DBusHandlerResult serve(DBusConnection *bus, DBusMessage *call, void *context) {
    (void)context;
    if (dbus_message_get_type(call) != DBUS_MESSAGE_TYPE_METHOD_CALL) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    const char *member = dbus_message_get_member(call), *path = PATH;
    uint32_t sym = 0u, code = 0u, state = 0u;
    int32_t at[4] = { 0 };
    pthread_mutex_lock(&method.mu);
    size_t n = strlen(method.heard);
    (void)snprintf(method.heard + n, sizeof method.heard - n, " %s", member);
    n = strlen(method.heard);
    if (!strcmp(member, "CreateInputContext")) {
        DBusMessage *made = dbus_message_new_method_return(call);
        (void)dbus_message_append_args(made, DBUS_TYPE_OBJECT_PATH, &path, DBUS_TYPE_INVALID);
        (void)dbus_connection_send(bus, made, NULL);
        dbus_message_unref(made);
    } else if (!strcmp(member, "SetCursorLocation")) {
        assert(dbus_message_get_args(call, NULL, DBUS_TYPE_INT32, &at[0], DBUS_TYPE_INT32, &at[1], DBUS_TYPE_INT32, &at[2], DBUS_TYPE_INT32, &at[3], DBUS_TYPE_INVALID));
        (void)snprintf(method.heard + n, sizeof method.heard - n, "=%d,%d,%d,%d", at[0], at[1], at[2], at[3]);
    } else if (!strcmp(member, "Set")) {
        DBusMessageIter all;
        int64_t purpose = 0;
        assert(dbus_message_has_signature(call, "ssv") && dbus_message_iter_init(call, &all) && dbus_message_iter_next(&all) && dbus_message_iter_next(&all) && bus_enter(&all));
        DBusMessageIter pair;
        dbus_message_iter_recurse(&all, &pair);
        assert(bus_number(pair, &purpose));
        (void)snprintf(method.heard + n, sizeof method.heard - n, "=%d", (int)purpose);
    } else if (!strcmp(member, "ProcessKeyEvent")) {
        assert(dbus_message_get_args(call, NULL, DBUS_TYPE_UINT32, &sym, DBUS_TYPE_UINT32, &code, DBUS_TYPE_UINT32, &state, DBUS_TYPE_INVALID));
        (void)snprintf(method.heard + n, sizeof method.heard - n, "=%c%s", (char)sym, state >> 30 ? "-up" : "");
        if (!(state >> 30)) take_key(bus, call, code);
    }
    pthread_mutex_unlock(&method.mu);
    return DBUS_HANDLER_RESULT_HANDLED;
}
static void *other_side(void *context) {
    (void)context;
    DBusConnection *bus = dbus_bus_get_private(DBUS_BUS_SESSION, NULL);
    assert(bus);
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    (void)dbus_connection_add_filter(bus, serve, NULL, NULL);
    assert(dbus_bus_request_name(bus, "org.freedesktop.portal.IBus", 0u, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    pthread_mutex_lock(&method.mu);
    method.up = true;
    pthread_cond_signal(&method.ready);
    pthread_mutex_unlock(&method.mu);
    while (dbus_connection_read_write_dispatch(bus, -1)) {}
    return NULL;
}

// ---- This side

static void nothing(Window *w) { (void)w; }
static void caret(Window *w, CaretNews news) { ibus_follows(w, news, (const int32_t[]){ (int32_t)w->caret.x, (int32_t)w->caret.y, 1, 20 }); }
static const Desktop screen = { .close = nothing, .limit = nothing, .caret = caret };

// What the app heard, as text: typed letters, [marked text|from|to], <committed text> and {keys}.
static char told[1024];
static const char *awaited;
static uint64_t app;
static void tell(const char *form, const char *text, int from, int to) {
    const size_t n = strlen(told);
    (void)snprintf(told + n, sizeof told - n, form, text, from, to);
}
static void hear(void) {
    HostEvent all[64];
    uint8_t text[256];
    const uint64_t n = blood_ui_drain(app, all, 64u);
    for (uint64_t i = 0; i < n; i++) {
        const HostEvent e = all[i];
        if (e.kind == UI_INBOX_EV_TEXT) { text[0] = (uint8_t)e.b; text[1] = 0; tell("%s", (const char *)text, 0, 0); }
        if (e.kind == UI_INBOX_EV_KEY) tell("{%s%d}", e.mods & UI_MOD_CONFIRMED ? "confirmed " : e.mods & UI_MOD_SHIFT ? "shift " : "", e.a, 0);
        if (e.kind == UI_EV_PREEDIT) { text[blood_ui_ime_preedit(app, text, sizeof text - 1u)] = 0; tell("[%s|%d|%d]", (const char *)text, e.a, e.b); }
        if (e.kind == UI_EV_COMMIT) { text[blood_ui_ime_commit(app, text, sizeof text - 1u)] = 0; tell("<%s>", (const char *)text, 0, 0); }
    }
}
static bool has_heard(void) { hear(); return strstr(told, awaited) != NULL; }
static bool was_told(void) {
    pthread_mutex_lock(&method.mu);
    const bool is = strstr(method.heard, awaited) != NULL;
    pthread_mutex_unlock(&method.mu);
    return is;
}
static void expect(bool (*side)(void), const char *what) {
    awaited = what;
    bus_wait(bus_session(), side, blood_ui_probe_clock() + WAIT_NS);
    if (!side()) (void)fprintf(stderr, "waited for %s\nthe app heard %s\nthe method heard %s\n", what, told, method.heard);
    assert(side());
    if (side == has_heard) { told[0] = 0; return; }
    pthread_mutex_lock(&method.mu);
    method.heard[0] = 0;
    pthread_mutex_unlock(&method.mu);
}
static void press(Window *w, uint32_t code) { keys_press(w, code, false); keys_release(w, code); }
static void put_caret(uint32_t active, uint32_t epoch, float x) { assert(blood_ui_set_ime_cursor(app, &(ImeCursor){ .x = x, .y = 5.0f, .w = 1.0f, .h = 20.0f, .active = active, .pad = epoch }, 1u)); }

// What ui.KeyLayout hears of a keyboard, and of a shortcut on it: the same key, also where it types an accent.
static void test_layouts(Window *w) {
    static const struct { const char *name; uint32_t at, types, code; } all[] = {
        { "de", 15u, 0xF6u, 47u }, { "de", 13u, '+', 35u }, { "fr", 0u, '&', 10u }, { "fr", 12u, '^', 34u }, { "jp", 11u, '^', 21u },
        { "us", 12u, '[', 34u }, { "us,ru", 12u, '[', 34u },
    };
    put_caret(0u, 0u, 0.0f);
    for (size_t i = 0; i < sizeof all / sizeof *all; i++) {
        uint32_t typed[51];
        HostEvent got[32];
        keys_take_map(xkb_keymap_new_from_names(keys_context(), &(struct xkb_rule_names){ .layout = all[i].name }, XKB_KEYMAP_COMPILE_NO_FLAGS));
        // Russian is the second layout there, and shortcuts go by the first.
        const uint32_t group = strchr(all[i].name, ',') ? 1u : 0u;
        keys_set_mods(NULL, 0u, 0u, 0u, group);
        assert(!blood_ui_key_layout(app, typed, 50u) && blood_ui_key_layout(app, typed, 51u));
        assert(typed[all[i].at] == all[i].types);
        (void)blood_ui_drain(app, got, 32u);
        keys_set_mods(NULL, 4u, 0u, 0u, group); // Control, as X11 counts.
        press(w, all[i].code);
        bool found = false;
        const uint64_t n = blood_ui_drain(app, got, 32u);
        for (uint64_t k = 0; k < n; k++) found = found || (got[k].kind == UI_INBOX_EV_KEY && got[k].a == (int32_t)all[i].types && got[k].mods == UI_MOD_CMD);
        assert(found);
    }
}
// What a key is with others held: {+mods name}, and {+mods name types letter} for the program in a terminal.
static const char *held(Window *w, uint32_t code, uint32_t mods) {
    static char said[64];
    HostEvent all[8];
    said[0] = 0;
    keys_set_mods(w, mods, 0u, 0u, 0u);
    press(w, code);
    const uint64_t n = blood_ui_drain(app, all, 8u);
    for (uint64_t i = 0; i < n; i++) {
        const size_t at = strlen(said);
        if (all[i].kind == UI_INBOX_EV_KEY) (void)snprintf(said + at, sizeof said - at, "{+%u %c}", all[i].mods, all[i].a);
        if (all[i].kind == UI_INBOX_EV_TEXT) (void)snprintf(said + at, sizeof said - at, "{+%u %c types %c}", all[i].mods, all[i].a ? all[i].a : '-', all[i].b);
    }
    keys_set_mods(w, 0u, 0u, 0u, 0u);
    return said;
}
static void use_layout(const char *name) {
    keys_take_map(xkb_keymap_new_from_names(keys_context(), &(struct xkb_rule_names){ .layout = name }, XKB_KEYMAP_COMPILE_NO_FLAGS));
}
static void test_shortcuts(Window *w) {
    enum { SHIFT = 1u, CTRL = 4u, ALT = 8u, KEY_1 = 10, KEY_F = 41, KEY_PERIOD = 60,
           IN_TERMINAL = 1u | 256u };
    use_layout("us");
    hear();
    // A shortcut names the key, not what Shift makes of it, and types nothing.
    assert(!strcmp(held(w, KEY_1, ALT), "{+4 1}") && !strcmp(held(w, KEY_1, SHIFT | ALT), "{+6 1}"));
    assert(!strcmp(held(w, KEY_F, SHIFT | CTRL), "{+3 f}") && !strcmp(held(w, KEY_1, SHIFT), "{+2 - types !}"));
    // French types the numbers with Shift, and ui.KeyLayout knows which number a key is.
    use_layout("fr");
    assert(!strcmp(held(w, KEY_1, SHIFT | ALT), "{+6 &}") && !strcmp(held(w, KEY_1, 0u), "{+0 - types &}"));

    // The program in a terminal hears what a key types with Alt.
    assert(blood_ui_set_ime_cursor(app, &(ImeCursor){ .active = IN_TERMINAL }, 1u));
    assert(!strcmp(held(w, KEY_1, SHIFT | ALT), "{+6 & types 1}"));
    use_layout("us");
    assert(!strcmp(held(w, KEY_F, ALT), "{+4 f types f}") && !strcmp(held(w, KEY_F, SHIFT | ALT), "{+6 f types F}"));
    assert(!strcmp(held(w, KEY_PERIOD, SHIFT | ALT), "{+6 . types >}"));
    assert(blood_ui_set_ime_cursor(app, &(ImeCursor){ 0 }, 1u));
    hear();
}

// Wayland doesn't say which key the input method gives back, so the times tell.
static void test_marks(void) {
    const uint64_t ms = 1000000uLL, at = (UINT32_MAX + 5000uLL) * ms;
    Marks m = { 0 };
    // Return in Korean: it was pressed, the syllable comes, and then the key. The next one is another.
    marks_change(&m, true, false, at);
    marks_change(&m, false, true, at + 400u * ms);
    assert(marks_confirmed(&m, (uint32_t)(at / ms) + 399u, at + 401u * ms) && !marks_confirmed(&m, (uint32_t)(at / ms) + 399u, at + 402u * ms));
    // First nothing is marked any more, and then the syllable comes.
    marks_change(&m, true, false, at);
    marks_change(&m, false, false, at + 400u * ms);
    marks_change(&m, false, true, at + 401u * ms);
    marks_change(&m, false, false, at + 401u * ms);
    assert(marks_confirmed(&m, (uint32_t)(at / ms) + 399u, at + 402u * ms));
    // The input method kept the key that chose a word, or a click did. The Return after it is one of its own.
    marks_change(&m, true, false, at);
    marks_change(&m, false, true, at + 400u * ms);
    assert(!marks_confirmed(&m, (uint32_t)(at / ms) + 430u, at + 430u * ms));
    // So is one on a system with another clock.
    marks_change(&m, true, false, at);
    marks_change(&m, false, true, at + 400u * ms);
    assert(!marks_confirmed(&m, (uint32_t)(at / ms) - 9000u, at + 1400u * ms));
    // Nothing was marked, as with an emoji from a panel.
    marks_change(&m, false, true, at);
    assert(!marks_confirmed(&m, (uint32_t)(at / ms) - 1u, at));
}

int main(void) {
    test_marks();
    pthread_t thread;
    (void)dbus_threads_init_default();
    assert(pthread_create(&thread, NULL, other_side, NULL) == 0);
    pthread_mutex_lock(&method.mu);
    while (!method.up) pthread_cond_wait(&method.ready, &method.mu);
    pthread_mutex_unlock(&method.mu);
    app = blood_ui_open(300u, 200u, (const uint8_t *)"Test", 4u, UI_WINDOW_HEADLESS_DAEMON);
    BORROW(w, app);
    assert(w);
    w->desktop = &screen;
    test_shortcuts(w);
    told[0] = 0;

    // Without a text nobody asks it.
    press(w, KEY_MARKS);
    expect(has_heard, "a");
    press(w, KEY_MENU);
    expect(has_heard, "{shift 63245}");
    put_caret(1u, 1u, 30.0f);
    expect(was_told, " CreateInputContext SetCapabilities Set=0 FocusIn SetCursorLocation=30,5,1,20");

    press(w, KEY_MARKS);
    expect(has_heard, "[\xE3\x81\x82\xE3\x81\x84|3|6]");
    press(w, KEY_TYPES);
    expect(has_heard, "<\xE4\xBD\xA0\xE5\xA5\xBD>");
    // The one that it answers late still comes first.
    press(w, KEY_LATE);
    press(w, KEY_REFUSED);
    expect(has_heard, "dx");
    put_caret(1u, 1u, 40.0f);
    expect(was_told, " ProcessKeyEvent=d ProcessKeyEvent=d-up ProcessKeyEvent=x ProcessKeyEvent=x-up SetCursorLocation=40,5,1,20");

    // Hangul finishes a syllable and returns false for the same Return. Only the next key submits.
    press(w, KEY_MARKS);
    expect(has_heard, "[\xE3\x81\x82\xE3\x81\x84|3|6]");
    press(w, KEY_RETURN);
    press(w, KEY_NEXT);
    press(w, KEY_REFUSED);
    expect(has_heard, "<ok>{confirmed 13}{13}x");

    // The app took the marked text, and what the person types next begins anew.
    press(w, KEY_MARKS);
    expect(has_heard, "[\xE3\x81\x82\xE3\x81\x84|3|6]");
    put_caret(1u, 2u, 40.0f);
    expect(was_told, " Reset");
    // This method wants marked text to stay when the text loses the keyboard.
    press(w, KEY_MARKS);
    expect(has_heard, "[\xE3\x81\x82\xE3\x81\x84|3|6]");
    put_caret(0u, 0u, 0.0f);
    expect(has_heard, "<\xE3\x81\x82\xE3\x81\x84>");
    expect(was_told, " FocusOut");
    put_caret(1u, UINT32_MAX, 40.0f);
    expect(was_told, " Set=8 FocusIn");

    // It hangs. The keys come after a moment, and all later ones at once.
    told[0] = 0;
    press(w, KEY_HANGS);
    press(w, KEY_REFUSED);
    assert(ibus_due() != UINT64_MAX);
    ibus_run(ibus_due() - 1u);
    hear();
    assert(!*told);
    ibus_run(ibus_due());
    expect(has_heard, "hx");
    press(w, KEY_MARKS);
    hear();
    assert(!strcmp(told, "a") && ibus_due() == UINT64_MAX);

    test_layouts(w);

    w->desktop = NULL;
    (void)blood_ui_close(app);
    (void)puts("input method: ok");
    return 0;
}
