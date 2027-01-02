// A window with a screen reader that this program plays itself, on a private bus. Run it with test.sh.
#define _GNU_SOURCE
#include "a11y_parts.h"
#include "bus.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#define WAIT_NS 5000000000uLL
#define A11Y "org.a11y.atspi."

// ---- The reader, with the bus of all readers and the list of apps

static struct {
    DBusConnection *bus;
    enum { NOBODY_READS, SOMEBODY_READS } uses;
    char app[64]; // The name of the app on the bus, once it is in the list.
    char heard[8192]; // Its news, such as " StateChanged:focused /2 1 0 0".
} reader;

// What a message has in it, one after the other. Of a path only the last part, and of an address not the name.
static void put_all(DBusMessageIter at, char *out, size_t room) {
    for (int type; (type = dbus_message_iter_get_arg_type(&at)) != DBUS_TYPE_INVALID; (void)dbus_message_iter_next(&at)) {
        const size_t n = strlen(out);
        const char *text;
        int64_t number;
        double fraction;
        DBusMessageIter in;
        if (type == DBUS_TYPE_STRUCT || type == DBUS_TYPE_ARRAY || type == DBUS_TYPE_DICT_ENTRY || type == DBUS_TYPE_VARIANT) {
            dbus_message_iter_recurse(&at, &in);
            put_all(in, out, room);
        } else if (type == DBUS_TYPE_STRING && (dbus_message_iter_get_basic(&at, &text), *text == ':')) continue;
        else if (type == DBUS_TYPE_OBJECT_PATH) { dbus_message_iter_get_basic(&at, &text); (void)snprintf(out + n, room - n, " %s", strrchr(text, '/')); }
        else if (bus_text(at, &text)) (void)snprintf(out + n, room - n, " %s", text);
        else if (bus_number(at, &number)) (void)snprintf(out + n, room - n, " %lld", (long long)number);
        else if (bus_fraction(at, &fraction)) (void)snprintf(out + n, room - n, " %g", fraction);
    }
}
static void answer(DBusMessage *reply) {
    (void)dbus_connection_send(reader.bus, reply, NULL);
    dbus_message_unref(reply);
}
static void put_use(DBusMessageIter *to) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "{sv}", &all);
    bus_option(&all, "IsEnabled", DBUS_TYPE_BOOLEAN, &(dbus_bool_t){ reader.uses == SOMEBODY_READS });
    (void)dbus_message_iter_close_container(to, &all);
}
static DBusHandlerResult serve(DBusConnection *bus, DBusMessage *m, void *context) {
    (void)bus;
    (void)context;
    DBusMessageIter at;
    const char *name = dbus_message_get_member(m);
    if (dbus_message_get_type(m) == DBUS_MESSAGE_TYPE_SIGNAL && dbus_message_has_interface(m, DBUS_INTERFACE_DBUS)) return DBUS_HANDLER_RESULT_HANDLED;
    if (dbus_message_get_type(m) == DBUS_MESSAGE_TYPE_SIGNAL) {
        const char *detail = "";
        const size_t n = strlen(reader.heard);
        assert(dbus_message_has_signature(m, "siiva{sv}") && dbus_message_iter_init(m, &at) && bus_takes(&at, DBUS_TYPE_STRING, &detail));
        (void)snprintf(reader.heard + n, sizeof reader.heard - n, " %s:%s %s", name, detail, strrchr(dbus_message_get_path(m), '/'));
        put_all(at, reader.heard, sizeof reader.heard);
        return DBUS_HANDLER_RESULT_HANDLED;
    }
    if (dbus_message_get_type(m) != DBUS_MESSAGE_TYPE_METHOD_CALL) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    DBusMessage *reply = dbus_message_new_method_return(m);
    dbus_message_iter_init_append(reply, &at);
    if (!strcmp(name, "GetAll")) put_use(&at);
    else if (!strcmp(name, "GetAddress")) bus_puts(&at, getenv("DBUS_SESSION_BUS_ADDRESS"));
    else if (!strcmp(name, "Embed")) {
        (void)snprintf(reader.app, sizeof reader.app, "%s", dbus_message_get_sender(m));
        DBusMessageIter pair;
        (void)dbus_message_iter_open_container(&at, DBUS_TYPE_STRUCT, NULL, &pair);
        bus_puts(&pair, dbus_bus_get_unique_name(reader.bus));
        (void)dbus_message_iter_append_basic(&pair, DBUS_TYPE_OBJECT_PATH, &(const char *){ "/org/a11y/atspi/accessible/root" });
        (void)dbus_message_iter_close_container(&at, &pair);
    } else assert(!"a call that nobody expected");
    answer(reply);
    return DBUS_HANDLER_RESULT_HANDLED;
}
// Both sides work until it is so.
static bool both_until(bool (*done)(void)) {
    const uint64_t end = blood_ui_probe_clock() + WAIT_NS;
    while (!done() && blood_ui_probe_clock() < end) {
        bus_read();
        a11y_settle();
        (void)dbus_connection_read_write_dispatch(reader.bus, 1);
    }
    return done();
}
static const char *awaited;
static bool has_heard(void) { return strstr(reader.heard, awaited) != NULL; }
static void expect(const char *news) {
    awaited = news;
    if (!both_until(has_heard)) (void)fprintf(stderr, "waited for %s\nand heard %s\n", news, reader.heard);
    assert(has_heard());
    reader.heard[0] = 0;
}
static bool is_listed(void) { return *reader.app; }

static DBusPendingCall *pending;
static bool is_answered(void) { return dbus_pending_call_get_completed(pending); }
// What the app answers about `path`. The arguments come as for dbus_message_append_args(), and the texts as text.
static const char *ask_with(DBusMessage *call) {
    static char out[4096];
    out[0] = 0;
    assert(dbus_connection_send_with_reply(reader.bus, call, &pending, DBUS_TIMEOUT_INFINITE) && both_until(is_answered));
    dbus_message_unref(call);
    DBusMessage *reply = dbus_pending_call_steal_reply(pending);
    dbus_pending_call_unref(pending);
    DBusMessageIter at;
    if (dbus_message_get_type(reply) == DBUS_MESSAGE_TYPE_ERROR) (void)snprintf(out, sizeof out, "%s", strrchr(dbus_message_get_error_name(reply), '.'));
    else if (dbus_message_iter_init(reply, &at)) put_all(at, out, sizeof out);
    dbus_message_unref(reply);
    return out;
}
static uint64_t app;
static DBusMessage *call_of(uint64_t id, const char *interface, const char *name) {
    char path[96], full[64];
    if (id) (void)snprintf(path, sizeof path, "/org/a11y/atspi/accessible/%llx/%llx", (unsigned long long)app, (unsigned long long)id);
    else (void)snprintf(path, sizeof path, "/org/a11y/atspi/accessible/%llx", (unsigned long long)app);
    (void)snprintf(full, sizeof full, A11Y "%s", interface);
    return dbus_message_new_method_call(reader.app, path, full, name);
}
#define ASK(id, interface, name, ...) ({ \
    DBusMessage *call_ = call_of(id, interface, name); \
    (void)dbus_message_append_args(call_, __VA_ARGS__ __VA_OPT__(,) DBUS_TYPE_INVALID); \
    ask_with(call_); \
})
#define INT(n) DBUS_TYPE_INT32, &(int32_t){ n }
#define UINT(n) DBUS_TYPE_UINT32, &(uint32_t){ n }
#define TEXT(s) DBUS_TYPE_STRING, &(const char *){ s }
static const char *get(uint64_t id, const char *interface, const char *name) {
    DBusMessage *call = call_of(id, interface, "Get");
    char full[64];
    (void)snprintf(full, sizeof full, A11Y "%s", interface);
    (void)dbus_message_set_interface(call, DBUS_INTERFACE_PROPERTIES);
    (void)dbus_message_append_args(call, TEXT(full), TEXT(name), DBUS_TYPE_INVALID);
    return ask_with(call);
}
#define SAYS(answer, want) do { \
    const char *is_ = answer; \
    if (strcmp(is_, want)) (void)fprintf(stderr, "line %d: %s instead of %s\n", __LINE__, is_, want); \
    assert(!strcmp(is_, want)); \
} while (0)

// ---- The app

static void nothing(Window *w) { (void)w; }
static void caret(Window *w, CaretNews news) { (void)w; (void)news; }
// A window at 100, 50 with two pixels to a point.
static void lies(const Window *w, float *x, float *y, float *point) { (void)w; *x = 100.0f; *y = 50.0f; *point = 2.0f; }
static const Desktop screen = { .close = nothing, .limit = nothing, .rename = nothing, .caret = caret, .lies = lies };

typedef struct { A11yNode is; const char *label, *value; } Node;
// Tells the host of nodes as the app does, with all their words in one text.
static void update(const Node *nodes, uint32_t count, const uint64_t *gone, uint32_t gone_count, uint64_t focus) {
    A11yNode all[16];
    char words[1024] = "";
    assert(count <= 16u);
    for (uint32_t i = 0; i < count; i++) {
        all[i] = nodes[i].is;
        all[i].label_at = (uint32_t)strlen(words);
        all[i].label_len = (uint32_t)strlen(nodes[i].label ? nodes[i].label : "");
        (void)strcat(words, nodes[i].label ? nodes[i].label : "");
        all[i].value_at = (uint32_t)strlen(words);
        all[i].value_len = (uint32_t)strlen(nodes[i].value ? nodes[i].value : "");
        (void)strcat(words, nodes[i].value ? nodes[i].value : "");
    }
    assert(blood_ui_a11y_update(app, all, count, gone, gone_count, (const uint8_t *)words, strlen(words), focus, 1u));
}
// The last event of a kind that the app got, as "mods a b".
static const char *got(uint32_t kind) {
    static char out[64];
    HostEvent all[64];
    out[0] = 0;
    const uint64_t n = blood_ui_drain(app, all, 64u);
    for (uint64_t i = 0; i < n; i++) if (all[i].kind == kind) (void)snprintf(out, sizeof out, "%u %d %d", all[i].mods, all[i].a, all[i].b);
    return out;
}

enum { LIST = 1, ROW, PIN, BOX, FIELD, AREA, SLIDE, DEEP, DIVIDER };
#define ROLE(name) .role = UI_A11Y_ROLE_##name
#define AT(px, py, pw, ph) .x = px, .y = py, .w = pw, .h = ph
static const Node page[] = {
    { { .id = LIST, ROLE(LIST), AT(10, 20, 100, 200) }, "Chats", NULL },
    { { .id = ROW, .parent = LIST, ROLE(LIST_ITEM), .flags = UI_A11Y_FLAG_SELECTED | UI_A11Y_FLAG_HAS_MENU, .acts = UI_A11Y_CAN_PRESS, .pos_in_set = 3u, .set_size = 9u, AT(0, 30, 100, 30) }, "Fix it\x1f" "Since noon", "2 files" },
    { { .id = PIN, .parent = ROW, ROLE(BUTTON), .acts = UI_A11Y_CAN_PRESS }, "Pin", NULL },
    { { .id = BOX, ROLE(GROUP) }, NULL, NULL },
    { { .id = FIELD, .parent = BOX, ROLE(TEXT_FIELD), AT(10, 240, 100, 20) }, "Name\nYour name", NULL },
    { { .id = AREA, .parent = BOX, ROLE(TEXT_AREA), AT(10, 270, 100, 60) }, "Message", "Gr\xC3\xBC\xC3\x9F" "e \xF0\x9F\x98\x80 an. Alle dort\nEnde" },
    { { .id = SLIDE, ROLE(SLIDER), .acts = UI_A11Y_CAN_PRESS, AT(10, 340, 100, 20) }, "Volume", "40" },
    { { .id = DIVIDER, ROLE(SPLITTER), .acts = UI_A11Y_CAN_PRESS, AT(200, 0, 8, 400) }, "Resize sidebar", "190" },
};
enum { PAGE = sizeof page / sizeof *page };

static void hears_nothing_before_somebody_reads(void) {
    update(page, PAGE, NULL, 0u, 0u);
    for (int i = 0; i < 20; i++) {
        bus_read();
        (void)dbus_connection_read_write_dispatch(reader.bus, 1);
    }
    assert(!is_listed());
    reader.uses = SOMEBODY_READS;
    DBusMessage *signal = dbus_message_new_signal("/org/a11y/bus", DBUS_INTERFACE_PROPERTIES, "PropertiesChanged");
    DBusMessageIter at, none;
    dbus_message_iter_init_append(signal, &at);
    bus_puts(&at, "org.a11y.Status");
    put_use(&at);
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_ARRAY, "s", &none);
    (void)dbus_message_iter_close_container(&at, &none);
    answer(signal);
    assert(both_until(is_listed));
}
static bool is_in(uint64_t id, uint64_t state) {
    uint32_t low, high;
    assert(sscanf(ASK(id, "Accessible", "GetState"), " %u %u", &low, &high) == 2);
    return ((uint64_t)high << 32 | low) & state;
}
static void describes_what_is_there(void) {
    SAYS(get(0u, "Accessible", "Name"), " Test");
    SAYS(ASK(0u, "Accessible", "GetRoleName"), " frame");
    // The plain box isn't there, and what is in it is.
    SAYS(ASK(0u, "Accessible", "GetChildren"), " /1 /5 /6 /7 /9");
    char window[32];
    (void)snprintf(window, sizeof window, " /%llx", (unsigned long long)app);
    SAYS(get(FIELD, "Accessible", "Parent"), window);
    SAYS(ASK(AREA, "Accessible", "GetIndexInParent"), " 2");
    SAYS(ASK(ROW, "Accessible", "GetRoleName"), " list item");
    SAYS(get(ROW, "Accessible", "Name"), " Fix it");
    SAYS(get(ROW, "Accessible", "Description"), " 2 files, Since noon");
    SAYS(ASK(ROW, "Accessible", "GetAttributes"), " posinset 3 setsize 9");
    SAYS(ASK(FIELD, "Accessible", "GetAttributes"), " placeholder-text Your name");
    SAYS(get(FIELD, "Accessible", "Name"), " Name");
    SAYS(ASK(LIST, "Selection", "GetSelectedChild", INT(0)), " /2");
    SAYS(ASK(ROW, "Component", "GetExtents", UINT(0)), " 120 150 200 60");
    SAYS(ASK(ROW, "Component", "GetExtents", UINT(2)), " 0 60 200 60");
    SAYS(ASK(0u, "Component", "GetAccessibleAtPoint", INT(130), INT(160), UINT(0)), " /2");
    SAYS(get(SLIDE, "Value", "CurrentValue"), " 40");
    assert(is_in(SLIDE, STATE(HORIZONTAL)) && !is_in(SLIDE, STATE(VERTICAL)));
    // A reader says where a split pane is, and calls it after the direction of its panes.
    SAYS(ASK(DIVIDER, "Accessible", "GetRoleName"), " split pane");
    SAYS(get(DIVIDER, "Value", "CurrentValue"), " 190");
    assert(is_in(DIVIDER, STATE(HORIZONTAL)) && !is_in(DIVIDER, STATE(VERTICAL)));
    SAYS(ASK(99u, "Accessible", "GetRole"), ".UnknownObject");
    SAYS(ASK(ROW, "Text", "GetText", INT(0), INT(-1)), ".UnknownMethod");
}
static void does_what_a_reader_asks(void) {
    (void)got(0u);
    SAYS(ASK(ROW, "Action", "GetActions"), " click   menu   Pin  ");
    SAYS(ASK(ROW, "Action", "DoAction", INT(2)), " 1");
    SAYS(got(UI_EV_A11Y_ACTION), "1 3 0");
    SAYS(ASK(ROW, "Action", "DoAction", INT(1)), " 1");
    SAYS(got(UI_EV_A11Y_ACTION), "4 2 0");
    SAYS(ASK(ROW, "Action", "DoAction", INT(3)), " 0");
    SAYS(ASK(FIELD, "Component", "GrabFocus"), " 1");
    SAYS(got(UI_EV_A11Y_ACTION), "2 5 0");
    SAYS(ASK(ROW, "Component", "ScrollTo", UINT(0)), " 1");
    SAYS(got(UI_EV_A11Y_ACTION), "3 2 0");
    DBusMessage *set = call_of(SLIDE, "Value", "Set");
    DBusMessageIter at, box;
    (void)dbus_message_set_interface(set, DBUS_INTERFACE_PROPERTIES);
    dbus_message_iter_init_append(set, &at);
    bus_puts(&at, A11Y "Value");
    bus_puts(&at, "CurrentValue");
    (void)dbus_message_iter_open_container(&at, DBUS_TYPE_VARIANT, "d", &box);
    bus_putd(&box, 50.0);
    (void)dbus_message_iter_close_container(&at, &box);
    SAYS(ask_with(set), "");
    char up[32];
    (void)snprintf(up, sizeof up, "0 %d 0", UI_KEY_UP);
    SAYS(got(UI_INBOX_EV_KEY), up);
}
static void put_caret(uint32_t from, uint32_t to) { assert(blood_ui_set_ime_cursor(app, &(ImeCursor){ .x = 20.0f, .y = 275.0f, .w = 1.0f, .h = 10.0f, .sel_start = from, .sel_end = to, .active = 1u }, 1u)); }
static void reads_and_changes_a_text(void) {
    // Nobody types in it yet.
    SAYS(ASK(AREA, "Text", "SetCaretOffset", INT(1)), " 0");
    put_caret(0u, 0u);
    update(NULL, 0u, NULL, 0u, AREA);
    expect(" StateChanged:focused /6 1 0 0");
    SAYS(ASK(AREA, "Text", "GetStringAtOffset", INT(3), UINT(1)), " Gr\xC3\xBC\xC3\x9F" "e  0 6");
    SAYS(ASK(AREA, "Text", "GetStringAtOffset", INT(3), UINT(2)), " Gr\xC3\xBC\xC3\x9F" "e \xF0\x9F\x98\x80 an.  0 12");
    SAYS(ASK(AREA, "Text", "GetStringAtOffset", INT(14), UINT(3)), " Gr\xC3\xBC\xC3\x9F" "e \xF0\x9F\x98\x80 an. Alle dort\n 0 22");
    SAYS(ASK(AREA, "Text", "GetTextAfterOffset", INT(14), UINT(5)), " Ende 22 26");
    SAYS(ASK(AREA, "Text", "GetCharacterAtOffset", INT(6)), " 128512");
    // The line wraps before "Alle", where the same place is an end and a start.
    const TextSpot spots[] = { { 0u, 0.0f, 0.0f }, { 12u, 60.0f, 0.0f }, { 13u, 64.0f, 0.0f }, { 13u, 0.0f, 10.0f }, { 14u, 8.0f, 10.0f } };
    assert(blood_ui_set_text_spots(app, spots, sizeof spots / sizeof *spots));
    SAYS(ASK(AREA, "Text", "GetStringAtOffset", INT(14), UINT(3)), " Alle dort\n 12 22");
    SAYS(ASK(AREA, "Text", "GetCharacterExtents", INT(12), UINT(0)), " 140 620 16 20");
    SAYS(ASK(AREA, "Text", "GetOffsetAtPoint", INT(145), INT(625), UINT(0)), " 12");
    // The app counts in UTF-16, where the face is two.
    SAYS(ASK(AREA, "Text", "SetSelection", INT(0), INT(6), INT(9)), " 1");
    SAYS(got(UI_EV_SELECT), "0 6 10");
    put_caret(6u, 10u);
    expect(" TextCaretMoved: /6 9 0 0 TextSelectionChanged: /6 0 0 0");
    SAYS(ASK(AREA, "Text", "GetSelection", INT(0)), " 6 9");
    put_caret(2u, 10u);
    expect(" TextCaretMoved: /6 2 0 0 TextSelectionChanged: /6 0 0 0");
    SAYS(get(AREA, "Text", "CaretOffset"), " 2");
    SAYS(ASK(AREA, "EditableText", "InsertText", INT(7), TEXT("da"), INT(2)), " 1");
    SAYS(got(UI_EV_SELECT), "0 8 8");
    update(&(Node){ { .id = AREA, .parent = BOX, ROLE(TEXT_AREA), AT(10, 270, 100, 60) }, "Message", "Gr\xC3\xBC\xC3\x9F" "e da \xF0\x9F\x98\x82 an." }, 1u, NULL, 0u, AREA);
    // Only what is other than before.
    expect(" TextChanged:delete /6 6 20 \xF0\x9F\x98\x80 an. Alle dort\nEnde TextChanged:insert /6 6 8 da \xF0\x9F\x98\x82 an.");
}
static void tells_what_comes_and_goes(void) {
    const Node more[] = {
        { { .id = DEEP, .parent = ROW, ROLE(LABEL) }, "New", NULL },
        { { .id = SLIDE, ROLE(SLIDER), .acts = UI_A11Y_CAN_PRESS, AT(10, 340, 100, 20) }, "Volume", "55" },
    };
    update(more, 2u, (const uint64_t[]){ PIN }, 1u, AREA);
    expect(" ChildrenChanged:remove /2 0 0 /3 ChildrenChanged:add /2 0 0 /8 PropertyChange:accessible-value /7 0 0 55");
    update(NULL, 0u, (const uint64_t[]){ AREA }, 1u, 0u);
    expect(" ChildrenChanged:remove");
    SAYS(ASK(AREA, "Accessible", "GetRole"), ".UnknownObject");
    assert(blood_ui_a11y_announce(app, (const uint8_t *)"Done", 4u, 1u));
    expect(" 1 0 Done");
}

int main(void) {
    reader.bus = dbus_bus_get_private(DBUS_BUS_SESSION, NULL);
    assert(reader.bus);
    dbus_connection_set_exit_on_disconnect(reader.bus, FALSE);
    (void)dbus_connection_add_filter(reader.bus, serve, NULL, NULL);
    dbus_bus_add_match(reader.bus, "type='signal',interface='" A11Y "Event.Object'", NULL);
    for (size_t i = 0; i < 2u; i++) assert(dbus_bus_request_name(reader.bus, (const char *[]){ "org.a11y.Bus", A11Y "Registry" }[i], 0u, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    app = blood_ui_open(300u, 400u, (const uint8_t *)"", 0u, UI_WINDOW_HEADLESS_DAEMON);
    BORROW(w, app);
    assert(w);
    w->desktop = &screen;
    w->focus = WINDOW_FOCUSED;
    assert(blood_ui_set_title(app, (const uint8_t *)"Test", 4u));
    a11y_opens(w);

    hears_nothing_before_somebody_reads();
    describes_what_is_there();
    does_what_a_reader_asks();
    reads_and_changes_a_text();
    tells_what_comes_and_goes();

    a11y_closes(w);
    free(w->title);
    w->title = NULL;
    w->desktop = NULL;
    (void)blood_ui_close(app);
    (void)puts("screen reader: ok");
    return 0;
}
