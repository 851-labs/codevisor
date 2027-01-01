// See settings.h.
#include "settings.h"
#include "tray.h"
#include "bus.h"
#include "desktop.h"
#include <math.h>
#include <string.h>

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define PORTAL_SETTINGS "org.freedesktop.portal.Settings"
#define FIRST_WAIT_NS 150000000uLL // For a portal that has yet to start, the first frame doesn't wait longer.

static Settings now = {
    .look = LOOK_OVERLAY_SCROLLERS, .text_scale = 1.0f, .double_click_ms = 500u, .twice = TITLE_MAXIMIZE, .right = TITLE_MENU,
};
static struct {
    enum { ASK_NEVER, ASK_WAITS, ASK_DONE } state;
    uint64_t since; // ASK_WAITS
} asked;
// Two settings say it, and either is enough.
static struct { bool portal, gnome; } still;

const Settings *settings(void) { return &now; }

static float linear(double c) { return (float)(c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)); }
static void take_accent(DBusMessageIter at) {
    double rgb[3];
    DBusMessageIter in;
    memset(now.accent, 0, sizeof now.accent);
    if (!bus_enter(&at) || dbus_message_iter_get_arg_type(&at) != DBUS_TYPE_STRUCT) return;
    dbus_message_iter_recurse(&at, &in);
    for (uint32_t i = 0; i < 3u; i++) {
        // Outside of that it says that there is none.
        if (!bus_fraction(in, &rgb[i]) || !(rgb[i] >= 0.0 && rgb[i] <= 1.0)) return;
        dbus_message_iter_next(&in);
    }
    for (uint32_t i = 0; i < 3u; i++) now.accent[i] = linear(rgb[i]);
    now.accent[3] = 1.0f;
}
static TitleAction title_action(const char *name) {
    static const struct { const char *name; TitleAction action; } all[] = {
        { "toggle-maximize", TITLE_MAXIMIZE }, { "toggle-maximize-horizontally", TITLE_MAXIMIZE }, { "toggle-maximize-vertically", TITLE_MAXIMIZE },
        { "minimize", TITLE_MINIMIZE }, { "menu", TITLE_MENU },
    };
    for (size_t i = 0; i < sizeof all / sizeof *all; i++) if (!strcmp(name, all[i].name)) return all[i].action;
    return TITLE_NOTHING;
}
static void keep(char *out, size_t cap, const char *text) {
    const size_t len = strlen(text);
    memset(out, 0, cap);
    if (len < cap) memcpy(out, text, len);
}
static void put_look(uint32_t bit, bool on) { now.look = on ? now.look | bit : now.look & ~bit; }

static void take(const char *group, const char *key, DBusMessageIter value) {
    const char *text = "";
    int64_t n = 0;
    double part = 0.0;
    const bool has_text = bus_text(value, &text), has_number = bus_number(value, &n), has_part = bus_fraction(value, &part);
#define IS(in, name) (!strcmp(group, in) && !strcmp(key, name))
    if (IS("org.freedesktop.appearance", "color-scheme") && has_number) now.scheme = n == 1 ? SCHEME_DARK : n == 2 ? SCHEME_LIGHT : SCHEME_ANY;
    else if (IS("org.freedesktop.appearance", "contrast") && has_number) put_look(LOOK_CONTRAST, n == 1);
    else if (IS("org.freedesktop.appearance", "reduced-motion") && has_number) still.portal = n == 1;
    else if (IS("org.freedesktop.appearance", "accent-color")) take_accent(value);
    else if (IS("org.gnome.desktop.interface", "enable-animations") && has_number) still.gnome = !n;
    else if (IS("org.gnome.desktop.interface", "overlay-scrolling") && has_number) put_look(LOOK_OVERLAY_SCROLLERS, n);
    else if (IS("org.gnome.desktop.interface", "gtk-enable-primary-paste") && has_number) now.middle_in_text = n ? MIDDLE_PASTES : MIDDLE_DOES_NOTHING;
    else if (IS("org.gnome.desktop.interface", "text-scaling-factor") && has_part) now.text_scale = (float)fmin(fmax(part, 0.5), 3.0);
    else if (IS("org.gnome.desktop.interface", "cursor-theme") && has_text) keep(now.cursors, sizeof now.cursors, text);
    else if (IS("org.gnome.desktop.interface", "cursor-size") && has_number) now.cursor_size = n >= 8 && n <= 256 ? (uint32_t)n : 0u;
    else if (IS("org.gnome.desktop.a11y.interface", "show-status-shapes") && has_number) put_look(LOOK_DIFFERENTIATE, n);
    else if (IS("org.gnome.desktop.wm.preferences", "button-layout") && has_text) keep(now.buttons, sizeof now.buttons, text);
    else if (IS("org.gnome.desktop.wm.preferences", "action-double-click-titlebar") && has_text) now.twice = title_action(text);
    else if (IS("org.gnome.desktop.wm.preferences", "action-middle-click-titlebar") && has_text) now.middle = title_action(text);
    else if (IS("org.gnome.desktop.wm.preferences", "action-right-click-titlebar") && has_text) now.right = title_action(text);
    else if (IS("org.gnome.desktop.peripherals.mouse", "double-click") && has_number && n >= 100 && n <= 5000) now.double_click_ms = (uint32_t)n;
#undef IS
    put_look(LOOK_REDUCE_MOTION, still.portal || still.gnome);
}

static bool tell_window(void *window, void *before) {
    Window *w = window;
    if (w->desktop) window_restyle(w, before);
    return false;
}
static void tell(const Settings *before) {
    if (!memcmp(before, &now, sizeof now)) return;
    if (now.buttons[0]) (void)frame_set_buttons(now.buttons);
    (void)ui_host_table_for_each(&g_windows, tell_window, (void *)before);
    if (before->scheme != now.scheme) tray_restyle();
}

static void changed(DBusMessage *signal) {
    DBusMessageIter at;
    const char *group, *key;
    if (!dbus_message_is_signal(signal, PORTAL_SETTINGS, "SettingChanged") || !dbus_message_has_signature(signal, "ssv")) return;
    dbus_message_iter_init(signal, &at);
    dbus_message_iter_get_basic(&at, &group);
    dbus_message_iter_next(&at);
    dbus_message_iter_get_basic(&at, &key);
    dbus_message_iter_next(&at);
    Settings before;
    memcpy(&before, &now, sizeof now);
    take(group, key, at);
    tell(&before);
}
static void answered(void *context, DBusMessage *answer) {
    (void)context;
    DBusMessageIter at, groups;
    Settings before;
    memcpy(&before, &now, sizeof now);
    asked.state = ASK_DONE;
    if (!answer || !dbus_message_has_signature(answer, "a{sa{sv}}")) return;
    dbus_message_iter_init(answer, &at);
    for (dbus_message_iter_recurse(&at, &groups); dbus_message_iter_get_arg_type(&groups) == DBUS_TYPE_DICT_ENTRY; dbus_message_iter_next(&groups)) {
        DBusMessageIter group, pairs;
        const char *name;
        dbus_message_iter_recurse(&groups, &group);
        dbus_message_iter_get_basic(&group, &name);
        dbus_message_iter_next(&group);
        for (dbus_message_iter_recurse(&group, &pairs); dbus_message_iter_get_arg_type(&pairs) == DBUS_TYPE_DICT_ENTRY; dbus_message_iter_next(&pairs)) {
            DBusMessageIter pair;
            const char *key;
            dbus_message_iter_recurse(&pairs, &pair);
            dbus_message_iter_get_basic(&pair, &key);
            dbus_message_iter_next(&pair);
            take(name, key, pair);
        }
    }
    tell(&before);
}

void settings_ask(void) {
    if (asked.state != ASK_NEVER) return;
    DBusConnection *bus = bus_session();
    asked.state = bus ? ASK_WAITS : ASK_DONE;
    asked.since = blood_ui_probe_clock();
    if (!bus) return;
    static const char *const groups[] = {
        "org.freedesktop.appearance", "org.gnome.desktop.interface", "org.gnome.desktop.a11y.interface", "org.gnome.desktop.wm.preferences",
        "org.gnome.desktop.peripherals.mouse",
    };
    bus_hear(bus, PORTAL_SETTINGS, "type='signal',interface='" PORTAL_SETTINGS "',member='SettingChanged',path='" PORTAL_PATH "'", changed);
    DBusMessage *call = dbus_message_new_method_call(PORTAL, PORTAL_PATH, PORTAL_SETTINGS, "ReadAll");
    const char *const *all = groups;
    if (call) (void)dbus_message_append_args(call, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &all, (int)(sizeof groups / sizeof *groups), DBUS_TYPE_INVALID);
    bus_ask(bus, call, answered, NULL);
    dbus_connection_flush(bus);
}
static bool is_done(void) { return asked.state == ASK_DONE; }
void settings_meet(void) {
    settings_ask();
    if (!is_done() && bus_session()) bus_wait(bus_session(), is_done, asked.since + FIRST_WAIT_NS);
}
