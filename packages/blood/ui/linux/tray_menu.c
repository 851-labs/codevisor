// The menu of the app's item in the tray (tray.c), as com.canonical.dbusmenu has it. The tray draws it and says what the
// person chose.
#include "bus.h"
#include "host.h"
#include "tray.h"
#include <stdlib.h>
#include <string.h>

#define MENU "com.canonical.dbusmenu"
enum { ANSWER_ITEM = 5, WIRE_VERSION = 2, MENUS_DEEP = 8 };
enum { TAG_ITEM = 1, TAG_LINE, TAG_SUBMENU, TAG_END, TAG_HEADER, TAG_STANDARD, TAG_ROW, TAG_LATER };
enum { HAS_ENABLED = 1, HAS_CHECK = 2, HAS_KEY = 4, HAS_SYMBOL = 8, HAS_TINT = 64, HAS_UNDER = 128 };
#define OWN_NUMBERS 0x40000000 // Of rows that nobody can choose. The app counts its own from 1.

typedef struct {
    enum { ROW_CHOICE, ROW_LINE, ROW_TITLE, ROW_MENU } is;
    int32_t id;
    uint32_t around; // The row whose menu it is in.
    enum { ROW_OFF, ROW_ON } state;
    enum { CHECK_NONE, CHECK_SET } check;
    char *label; // With each _ twice, as one alone marks a letter. NULL for a line.
} Row;
// The first row is the menu itself.
static struct { Row *rows; uint32_t count, room; dbus_uint32_t revision; uint64_t app; uint32_t token; } menu;

// ---- From the app

static uint32_t small(Wire *w, size_t size) {
    uint8_t at[4] = { 0 };
    (void)wire_struct(w, at, size);
    return (uint32_t)at[0] | (uint32_t)at[1] << 8 | (uint32_t)at[2] << 16 | (uint32_t)at[3] << 24;
}
static char *read_label(Wire *w) {
    char *plain = words_copy(wire_words_of(w, small(w, 2u)));
    Bytes out = { 0 };
    for (const char *p = plain ? plain : ""; *p; p++) if (!bytes_add(&out, "__", *p == '_' ? 2u : 0u) || (*p != '_' && !bytes_add(&out, p, 1u))) break;
    free(plain);
    return (char *)out.at;
}
static uint32_t add_row(Row row) {
    if (menu.count == menu.room) {
        const uint32_t room = menu.room ? menu.room * 2u : 16u;
        Row *grown = realloc(menu.rows, room * sizeof *grown);
        if (!grown) { free(row.label); return 0u; }
        menu.rows = grown;
        menu.room = room;
    }
    if (!row.id && menu.count) row.id = OWN_NUMBERS + (int32_t)menu.count;
    menu.rows[menu.count] = row;
    return menu.count++;
}
static void skip_looks(Wire *w, uint32_t flags) {
    if (flags & HAS_TINT) (void)small(w, 3u);
    if (flags & HAS_UNDER) (void)small(w, 3u);
}
static void read_rows(Wire *w, uint32_t around, uint32_t depth) {
    if (depth == MENUS_DEEP) w->state = WIRE_DAMAGED;
    while (w->state == WIRE_GOOD && w->at < w->end) {
        const uint32_t tag = small(w, 1u);
        uint32_t flags = 0;
        Row row = { .around = around, .state = ROW_ON };
        switch (tag) {
            case TAG_END: return;
            case TAG_LINE: row.is = ROW_LINE; (void)add_row(row); break;
            case TAG_HEADER: row = (Row){ .is = ROW_TITLE, .around = around, .label = read_label(w) }; (void)add_row(row); break;
            case TAG_STANDARD: (void)small(w, 1u); break; // For the window in front, which the tray doesn't know.
            case TAG_ITEM:
                flags = small(w, 1u);
                row.id = (int32_t)small(w, 4u);
                row.state = flags & HAS_ENABLED ? ROW_ON : ROW_OFF;
                row.check = flags & HAS_CHECK ? CHECK_SET : CHECK_NONE;
                row.label = read_label(w);
                if (flags & HAS_KEY) { (void)small(w, 4u); (void)small(w, 2u); }
                if (flags & HAS_SYMBOL) (void)wire_words_of(w, small(w, 2u));
                skip_looks(w, flags);
                (void)add_row(row);
                break;
            case TAG_SUBMENU: case TAG_ROW: case TAG_LATER:
                if (tag == TAG_LATER) { flags = small(w, 1u); (void)small(w, 4u); }
                row.is = ROW_MENU;
                row.label = read_label(w);
                if (tag != TAG_ROW) (void)wire_words_of(w, small(w, 2u));
                skip_looks(w, flags);
                read_rows(w, add_row(row), depth + 1u);
                break;
            default: w->state = WIRE_DAMAGED;
        }
    }
}
static void say_changed(void) {
    DBusMessage *signal = dbus_message_new_signal(TRAY_MENU_PATH, MENU, "LayoutUpdated");
    if (signal) (void)dbus_message_append_args(signal, DBUS_TYPE_UINT32, &menu.revision, DBUS_TYPE_INT32, &(dbus_int32_t){ 0 }, DBUS_TYPE_INVALID);
    bus_say(bus_line(BUS_SESSION), signal);
}
bool tray_menu_put(uint64_t app, uint32_t token, Wire *w) {
    for (uint32_t i = 0; i < menu.count; i++) free(menu.rows[i].label);
    menu.count = 0;
    menu.app = app;
    menu.token = token;
    menu.revision++;
    (void)add_row((Row){ .is = ROW_MENU, .state = ROW_ON });
    if (small(w, 1u) == WIRE_VERSION) read_rows(w, 0u, 0u); else w->state = WIRE_DAMAGED;
    say_changed();
    return w->state == WIRE_GOOD;
}

// ---- To the tray

static void put_looks(DBusMessageIter *to, const Row *row) {
    DBusMessageIter all;
    const dbus_bool_t on = row->state == ROW_ON;
    const char *line = "separator", *check = "checkmark", *inside = "submenu";
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "{sv}", &all);
    if (row->is == ROW_LINE) bus_option(&all, "type", DBUS_TYPE_STRING, &line);
    if (row->label) bus_option(&all, "label", DBUS_TYPE_STRING, &row->label);
    bus_option(&all, "enabled", DBUS_TYPE_BOOLEAN, &on);
    bus_option(&all, "visible", DBUS_TYPE_BOOLEAN, &(dbus_bool_t){ TRUE });
    if (row->check == CHECK_SET) {
        bus_option(&all, "toggle-type", DBUS_TYPE_STRING, &check);
        bus_option(&all, "toggle-state", DBUS_TYPE_INT32, &(dbus_int32_t){ 1 });
    }
    if (row->is == ROW_MENU) bus_option(&all, "children-display", DBUS_TYPE_STRING, &inside);
    (void)dbus_message_iter_close_container(to, &all);
}
// `levels` of the menus inside, or all with -1.
static void put_layout(DBusMessageIter *to, uint32_t number, int32_t levels) {
    DBusMessageIter one, inside, box;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_STRUCT, NULL, &one);
    bus_puti(&one, menu.rows[number].id);
    put_looks(&one, &menu.rows[number]);
    (void)dbus_message_iter_open_container(&one, DBUS_TYPE_ARRAY, "v", &inside);
    for (uint32_t i = number + 1u; levels != 0 && i < menu.count; i++) {
        if (menu.rows[i].around != number) continue;
        (void)dbus_message_iter_open_container(&inside, DBUS_TYPE_VARIANT, "(ia{sv}av)", &box);
        put_layout(&box, i, levels - (levels > 0));
        (void)dbus_message_iter_close_container(&inside, &box);
    }
    (void)dbus_message_iter_close_container(&one, &inside);
    (void)dbus_message_iter_close_container(to, &one);
}
static const Row *row_of(int32_t id) {
    for (uint32_t i = 0; i < menu.count; i++) if (menu.rows[i].id == id) return &menu.rows[i];
    return NULL;
}
static bool choose(DBusMessageIter *in) {
    dbus_int32_t id;
    const char *what;
    if (!bus_takes(in, DBUS_TYPE_INT32, &id) || !bus_takes(in, DBUS_TYPE_STRING, &what)) return false;
    const Row *row = row_of(id);
    if (row && row->is == ROW_CHOICE && row->state == ROW_ON && !strcmp(what, "clicked")) (void)blood_ui_post_event(menu.app, UI_INBOX_EV_MENU, ANSWER_ITEM, id, menu.token);
    return row;
}

static bool give_layout(DBusMessageIter *in, DBusMessageIter *out) {
    dbus_int32_t id, levels;
    if (!bus_takes(in, DBUS_TYPE_INT32, &id) || !bus_takes(in, DBUS_TYPE_INT32, &levels) || !row_of(id)) return false;
    (void)dbus_message_iter_append_basic(out, DBUS_TYPE_UINT32, &menu.revision);
    put_layout(out, (uint32_t)(row_of(id) - menu.rows), levels);
    return true;
}
static bool give_looks(DBusMessageIter *in, DBusMessageIter *out) {
    DBusMessageIter ids, all, one;
    dbus_int32_t id;
    if (dbus_message_iter_get_arg_type(in) != DBUS_TYPE_ARRAY) return false;
    dbus_message_iter_recurse(in, &ids);
    const bool every = dbus_message_iter_get_arg_type(&ids) == DBUS_TYPE_INVALID;
    (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "(ia{sv})", &all);
    for (uint32_t i = 0; every ? i < menu.count : bus_takes(&ids, DBUS_TYPE_INT32, &id); i++) {
        const Row *row = every ? &menu.rows[i] : row_of(id);
        if (!row) continue;
        (void)dbus_message_iter_open_container(&all, DBUS_TYPE_STRUCT, NULL, &one);
        bus_puti(&one, row->id);
        put_looks(&one, row);
        (void)dbus_message_iter_close_container(&all, &one);
    }
    return dbus_message_iter_close_container(out, &all);
}
static bool take_event(DBusMessageIter *in, DBusMessageIter *out) { (void)out; return choose(in); }
static void put_numbers(DBusMessageIter *out, const dbus_int32_t *all, int count) {
    DBusMessageIter in;
    (void)dbus_message_iter_open_container(out, DBUS_TYPE_ARRAY, "i", &in);
    (void)dbus_message_iter_append_fixed_array(&in, DBUS_TYPE_INT32, &all, count);
    (void)dbus_message_iter_close_container(out, &in);
}
static bool take_events(DBusMessageIter *in, DBusMessageIter *out) {
    DBusMessageIter all, one;
    if (dbus_message_iter_get_arg_type(in) != DBUS_TYPE_ARRAY) return false;
    dbus_message_iter_recurse(in, &all);
    for (; dbus_message_iter_get_arg_type(&all) == DBUS_TYPE_STRUCT; (void)dbus_message_iter_next(&all)) {
        dbus_message_iter_recurse(&all, &one);
        (void)choose(&one);
    }
    put_numbers(out, NULL, 0);
    return true;
}
// What is in it is always the newest already.
static bool before_it_shows(DBusMessageIter *in, DBusMessageIter *out) { (void)in; bus_putb(out, false); return true; }
static bool before_they_show(DBusMessageIter *in, DBusMessageIter *out) {
    (void)in;
    put_numbers(out, NULL, 0);
    put_numbers(out, NULL, 0);
    return true;
}
static const struct { const char *name; bool (*give)(DBusMessageIter *in, DBusMessageIter *out); } calls[] = {
    { "GetLayout", give_layout }, { "GetGroupProperties", give_looks }, { "Event", take_event }, { "EventGroup", take_events },
    { "AboutToShow", before_it_shows }, { "AboutToShowGroup", before_they_show },
};

static void put_version(DBusMessageIter *to) { (void)dbus_message_iter_append_basic(to, DBUS_TYPE_UINT32, &(dbus_uint32_t){ 3u }); }
static void put_direction(DBusMessageIter *to) { bus_puts(to, "ltr"); }
static void put_status(DBusMessageIter *to) { bus_puts(to, "normal"); }
static void put_folders(DBusMessageIter *to) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "s", &all);
    (void)dbus_message_iter_close_container(to, &all);
}
static const BusProperty properties[] = { { "Version", "u", put_version }, { "TextDirection", "s", put_direction }, { "Status", "s", put_status }, { "IconThemePath", "as", put_folders } };

DBusMessage *tray_menu_answer(DBusMessage *call) {
    DBusMessage *is = bus_properties(call, MENU, properties, sizeof properties / sizeof *properties);
    for (size_t i = 0; !is && i < sizeof calls / sizeof *calls; i++) {
        if (!dbus_message_is_method_call(call, MENU, calls[i].name)) continue;
        DBusMessageIter in, out;
        (void)dbus_message_iter_init(call, &in);
        is = dbus_message_new_method_return(call);
        dbus_message_iter_init_append(is, &out);
        if (calls[i].give(&in, &out)) return is;
        dbus_message_unref(is);
        return dbus_message_new_error(call, DBUS_ERROR_INVALID_ARGS, "There is no such row.");
    }
    return is;
}
