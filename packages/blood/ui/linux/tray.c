// The app's item in the tray of the desktop, as a StatusNotifierItem: the tray finds it over the session bus, and asks for
// what it shows. KDE and most panels have a tray, and GNOME with an extension that Ubuntu brings along. Without one the
// app goes on all the same, and another start of it brings its window (copies.c).
#define _GNU_SOURCE
#include "bus.h"
#include "desktop.h"
#include "settings.h"
#include "text.h"
#include "tray.h"
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define ITEM "org.kde.StatusNotifierItem"
#define ITEM_PATH "/StatusNotifierItem"
#define WATCHER "org.kde.StatusNotifierWatcher"
#define WATCHER_PATH "/StatusNotifierWatcher"
#define THEME_ICON APP_ID "-symbolic"

static struct {
    enum { ITEM_AWAY, ITEM_SHOWN } state;
    char name[64]; // On the bus.
    char *icon, *label;
    char *token; // For the window that the next click opens, or NULL.
} item;

// ---- What it shows

// A tray gives an icon of the theme the color of its other ones. The package installs ours.
static bool theme_has_icon(void) {
    const char *home = getenv("HOME"), *own = getenv("XDG_DATA_HOME"), *shared = getenv("XDG_DATA_DIRS");
    char folders[4096], file[4200];
    const int n = own && *own ? snprintf(folders, sizeof folders, "%s:", own) : snprintf(folders, sizeof folders, "%s/.local/share:", home ? home : "");
    if (n < 0 || (size_t)n >= sizeof folders) return false;
    (void)snprintf(folders + n, sizeof folders - (size_t)n, "%s", shared && *shared ? shared : "/usr/local/share:/usr/share");
    char *rest = NULL;
    for (char *folder = strtok_r(folders, ":", &rest); folder; folder = strtok_r(NULL, ":", &rest)) {
        (void)snprintf(file, sizeof file, "%s/icons/hicolor/symbolic/apps/" THEME_ICON ".svg", folder);
        if (access(file, R_OK) == 0) return true;
    }
    return false;
}
static void put_picture(DBusMessageIter *all, uint32_t side) {
    DBusMessageIter one, bytes;
    uint8_t *covers = ui_outline_cover(item.icon, side), *pixels = covers ? malloc((size_t)side * side * 4u) : NULL;
    const uint8_t ink = settings()->scheme == SCHEME_LIGHT ? 0x23 : 0xff;
    if (pixels) {
        for (size_t i = 0; i < (size_t)side * side; i++) memcpy(pixels + i * 4u, (const uint8_t[4]){ covers[i], ink, ink, ink }, 4u);
        (void)dbus_message_iter_open_container(all, DBUS_TYPE_STRUCT, NULL, &one);
        bus_puti(&one, (int32_t)side);
        bus_puti(&one, (int32_t)side);
        (void)dbus_message_iter_open_container(&one, DBUS_TYPE_ARRAY, "y", &bytes);
        (void)dbus_message_iter_append_fixed_array(&bytes, DBUS_TYPE_BYTE, &pixels, (int)(side * side * 4u));
        (void)dbus_message_iter_close_container(&one, &bytes);
        (void)dbus_message_iter_close_container(all, &one);
    }
    free(pixels);
    free(covers);
}
static void put_pictures(DBusMessageIter *to) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "(iiay)", &all);
    // The size of a panel's icons on screens at 100, 200 and 300 %.
    for (uint32_t side = 22u; !theme_has_icon() && side <= 66u; side += 22u) put_picture(&all, side);
    (void)dbus_message_iter_close_container(to, &all);
}
static void put_no_picture(DBusMessageIter *to) {
    DBusMessageIter all;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_ARRAY, "(iiay)", &all);
    (void)dbus_message_iter_close_container(to, &all);
}
static void put_icon(DBusMessageIter *to) { bus_puts(to, theme_has_icon() ? THEME_ICON : ""); }
static void put_nothing(DBusMessageIter *to) { bus_puts(to, ""); }
static void put_category(DBusMessageIter *to) { bus_puts(to, "ApplicationStatus"); }
static void put_id(DBusMessageIter *to) { bus_puts(to, APP_ID); }
static void put_label(DBusMessageIter *to) { bus_puts(to, item.label); }
static void put_status(DBusMessageIter *to) { bus_puts(to, "Active"); }
static void put_window(DBusMessageIter *to) { bus_puti(to, 0); }
static void put_tip(DBusMessageIter *to) {
    DBusMessageIter tip;
    (void)dbus_message_iter_open_container(to, DBUS_TYPE_STRUCT, NULL, &tip);
    bus_puts(&tip, "");
    put_no_picture(&tip);
    bus_puts(&tip, item.label);
    bus_puts(&tip, "");
    (void)dbus_message_iter_close_container(to, &tip);
}
// A click opens the window, and the menu is for the other button.
static void put_is_menu(DBusMessageIter *to) { bus_putb(to, false); }
static void put_menu(DBusMessageIter *to) { (void)dbus_message_iter_append_basic(to, DBUS_TYPE_OBJECT_PATH, &(const char *){ TRAY_MENU_PATH }); }
static const BusProperty properties[] = {
    { "Category", "s", put_category }, { "Id", "s", put_id }, { "Title", "s", put_label }, { "Status", "s", put_status }, { "WindowId", "i", put_window },
    { "IconName", "s", put_icon }, { "IconPixmap", "a(iiay)", put_pictures }, { "IconThemePath", "s", put_nothing },
    { "OverlayIconName", "s", put_nothing }, { "OverlayIconPixmap", "a(iiay)", put_no_picture },
    { "AttentionIconName", "s", put_nothing }, { "AttentionIconPixmap", "a(iiay)", put_no_picture }, { "AttentionMovieName", "s", put_nothing },
    { "ToolTip", "(sa(iiay)ss)", put_tip }, { "ItemIsMenu", "b", put_is_menu }, { "Menu", "o", put_menu },
};

// ---- What people do with it

static DBusMessage *answer(DBusMessage *call) {
    if (item.state == ITEM_AWAY) return NULL;
    if (dbus_message_has_path(call, TRAY_MENU_PATH)) return tray_menu_answer(call);
    if (!dbus_message_has_path(call, ITEM_PATH)) return NULL;
    DBusMessage *const is = bus_properties(call, ITEM, properties, sizeof properties / sizeof *properties);
    if (is) return is;
    const char *const member = dbus_message_get_member(call), *token;
    DBusMessageIter at;
    if (!dbus_message_has_interface(call, ITEM)) return NULL;
    if (!strcmp(member, "ProvideXdgActivationToken") && dbus_message_iter_init(call, &at) && bus_takes(&at, DBUS_TYPE_STRING, &token)) {
        free(item.token);
        item.token = strdup(token);
    } else if (!strcmp(member, "Activate") || !strcmp(member, "SecondaryActivate")) {
        app_reopens(item.token ? item.token : "");
        free(item.token);
        item.token = NULL;
    } else if (strcmp(member, "ContextMenu") && strcmp(member, "Scroll")) return NULL;
    return dbus_message_new_method_return(call);
}

// ---- The tray

static void meet_tray(void) {
    DBusConnection *bus = bus_line(BUS_SESSION);
    DBusMessage *call = bus ? dbus_message_new_method_call(WATCHER, WATCHER_PATH, WATCHER, "RegisterStatusNotifierItem") : NULL;
    if (!call) return;
    const char *name = item.name;
    (void)dbus_message_append_args(call, DBUS_TYPE_STRING, &name, DBUS_TYPE_INVALID);
    dbus_message_set_auto_start(call, FALSE);
    bus_say(bus, call);
}
// A panel that starts after the app, or again, doesn't know the item yet.
static void hear_owner(DBusMessage *signal) {
    const char *name, *before, *now;
    if (!dbus_message_is_signal(signal, DBUS_INTERFACE_DBUS, "NameOwnerChanged")) return;
    if (!dbus_message_get_args(signal, NULL, DBUS_TYPE_STRING, &name, DBUS_TYPE_STRING, &before, DBUS_TYPE_STRING, &now, DBUS_TYPE_INVALID)) return;
    if (item.state == ITEM_SHOWN && *now && !strcmp(name, WATCHER)) meet_tray();
}
static void say_changed(const char *signal) { bus_say(bus_line(BUS_SESSION), dbus_message_new_signal(ITEM_PATH, ITEM, signal)); }
void tray_restyle(void) { if (item.state == ITEM_SHOWN) say_changed("NewIcon"); }

static void take_away(void) {
    if (item.state == ITEM_AWAY) return;
    bus_forget_name(item.name);
    free(item.icon);
    free(item.label);
    free(item.token);
    item = (typeof(item)){ .state = ITEM_AWAY };
}
bool tray_put(uint64_t app, uint32_t token, const uint8_t *bytes, size_t len) {
    if (!len) { take_away(); return true; }
    DBusConnection *bus = bus_session();
    Wire wire = wire_of(bytes, len);
    char *icon = words_copy(wire_words(&wire)), *label = words_copy(wire_words(&wire));
    if (!bus || !icon || !label || !tray_menu_put(app, token, &wire)) { free(icon); free(label); return false; }
    const bool is_new = item.state == ITEM_AWAY;
    free(item.icon);
    free(item.label);
    item.icon = icon;
    item.label = label;
    item.state = ITEM_SHOWN;
    if (!is_new) { say_changed("NewIcon"); say_changed("NewTitle"); return true; }
    static enum { TRAYS_UNHEARD, TRAYS_HEARD } trays;
    if (trays == TRAYS_UNHEARD) bus_hear(bus, DBUS_INTERFACE_DBUS, "type='signal',sender='" DBUS_SERVICE_DBUS "',member='NameOwnerChanged',arg0='" WATCHER "'", hear_owner);
    trays = TRAYS_HEARD;
    settings_ask();
    (void)snprintf(item.name, sizeof item.name, ITEM "-%d-1", (int)getpid());
    bus_answer_as(item.name, answer);
    meet_tray();
    return true;
}
