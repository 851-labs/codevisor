// Windows on X11. The app has one connection for all of them, and the renderer another: a driver reads from its own in
// threads of its own, and would take events away from a thread that sleeps until one comes.
#define _GNU_SOURCE
#include "desktop.h"
#define Window XWindow // Ours has the same name.
#include <X11/Xlib.h>
#undef Window
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <xcb/present.h>
#include <xcb/randr.h>
#include <xcb/sync.h>
#include <xcb/xcb.h>
#include <xcb/xcb_cursor.h>
#include <xcb/xinput.h>
#define explicit explicit_ // The header has a field with the name of a keyword of C++.
#include <xcb/xkb.h>
#undef explicit
#include <xkbcommon/xkbcommon-x11.h>

#define NOTCH 24.0f // What one step of a wheel scrolls, in points.
#define PIECE (256u * 1024u) // Of a long text that goes from one app to another.
#define WAIT_MS 2000

#define ATOMS(each) \
    each(WM_PROTOCOLS) each(WM_DELETE_WINDOW) each(WM_CHANGE_STATE) each(WM_CLIENT_MACHINE) each(_NET_WM_PING) each(_NET_WM_SYNC_REQUEST) \
    each(_NET_WM_SYNC_REQUEST_COUNTER) each(_NET_WM_PID) each(_NET_WM_NAME) each(_NET_WM_ICON_NAME) each(_NET_WM_WINDOW_TYPE) \
    each(_NET_WM_WINDOW_TYPE_NORMAL) each(_NET_WM_STATE) each(_NET_WM_STATE_HIDDEN) each(_NET_WM_STATE_FULLSCREEN) \
    each(_NET_WM_STATE_MAXIMIZED_HORZ) each(_NET_WM_STATE_MAXIMIZED_VERT) each(_NET_WM_MOVERESIZE) each(_NET_WM_CM_S0) each(_NET_WORKAREA) \
    each(_NET_ACTIVE_WINDOW) each(_NET_STARTUP_ID) each(_NET_SUPPORTED) each(_GTK_FRAME_EXTENTS) each(_GTK_SHOW_WINDOW_MENU) each(_GTK_EDGE_CONSTRAINTS) \
    each(_MOTIF_WM_HINTS) each(UTF8_STRING) each(CLIPBOARD) each(TARGETS) each(TIMESTAMP) each(MULTIPLE) each(INCR) each(TEXT) \
    each(CODEVISOR_SELECTION) each(RESOURCE_MANAGER)
#define NAME(atom) X_##atom,
enum { ATOMS(NAME) X_TEXT_PLAIN, X_TEXT_PLAIN_UTF8, X_SCROLL_VERTICAL, X_SCROLL_HORIZONTAL, X_TAPPING, X_COUNT };
#undef NAME
#define NAME(atom) #atom,
static const char *const atom_names[X_COUNT] = {
    ATOMS(NAME) "text/plain", "text/plain;charset=utf-8", "Rel Vert Scroll", "Rel Horiz Scroll", "libinput Tapping Enabled",
};
#undef NAME

typedef struct {
    xcb_window_t id;
    xcb_sync_counter_t counter; // By which the window manager knows that we drew the size it gave.
    int64_t drew; // What the counter gets with the next frame, or 0.
    uint32_t present, frame_serial; // Who listens for the screen, and the frame that waits for it.
    enum { SEEN_BY_PERSON, SEEN_BY_NOBODY } seen;
    int32_t x, y, width_px, height_px; // With the shadow.
} Native;

// A wheel, or two fingers on a trackpad.
typedef struct { xcb_input_device_id_t device; ScrollSource source; } Pointer;
typedef struct { uint16_t number; enum { SCROLLS_DOWN, SCROLLS_RIGHT } way; double step, last; enum { LAST_UNKNOWN, LAST_KNOWN } is; } ScrollAxis;

// A long text that another app takes piece by piece.
typedef struct Sending {
    xcb_window_t to;
    xcb_atom_t property, type;
    uint8_t *text;
    size_t len, at;
    struct Sending *next;
} Sending;

static struct {
    xcb_connection_t *c;
    Display *drawing; // OpenGL only knows Xlib.
    xcb_screen_t *screen;
    xcb_atom_t atoms[X_COUNT];
    xcb_visualid_t visual;
    uint8_t depth, xinput, present, xkb_event, randr_event;
    enum { LOOKS_SOLID, LOOKS_THROUGH } blends; // Whether a compositor mixes windows with what is under them.
    enum { FRAMES_ALL_OURS, FRAMES_GTK } frames; // Whether the window manager knows that a shadow isn't a part of a window.
    float scale;
    xcb_cursor_context_t *cursors;
    xcb_cursor_t cursor[CURSOR_COUNT];
    xcb_input_device_id_t master;
    Pointer pointers[32];
    uint32_t pointer_count;
    ScrollAxis axes[4];
    uint32_t axis_count;
    int32_t keyboard;
    xcb_timestamp_t time, press_time; // Of the last thing the person did, and of a press.
    int16_t root_x, root_y; // Of that press.
    uint32_t press_button;
    Window *keyed;
    xcb_window_t helper; // Owns the clipboard and gets what others send.
    struct { uint8_t *text; size_t len; xcb_timestamp_t since; enum { OWN_NOTHING, OWN_TEXT } state; } own;
    Sending *sendings;
} x;
#define ATOM(name) x.atoms[X_##name]

static Native *native_of(const Window *w) { return w->native; }
typedef struct { xcb_window_t id; Window *found; } Wanted;
static bool has_id(void *window, void *wanted) {
    Window *w = window;
    Wanted *want = wanted;
    if (w->desktop != &x11_desktop || !w->native || native_of(w)->id != want->id) return false;
    want->found = w;
    return true;
}
static Window *window_of(xcb_window_t id) {
    Wanted want = { .id = id };
    (void)ui_host_table_for_each(&g_windows, has_id, &want);
    return want.found;
}

static void set_property(xcb_window_t on, xcb_atom_t name, xcb_atom_t type, uint8_t bits, const void *data, uint32_t count) {
    xcb_change_property(x.c, XCB_PROP_MODE_REPLACE, on, name, type, bits, count, data);
}
// The caller frees it.
static xcb_get_property_reply_t *property(xcb_window_t of, xcb_atom_t name, xcb_atom_t type, uint32_t words) {
    return xcb_get_property_reply(x.c, xcb_get_property(x.c, 0, of, name, type, 0u, words), NULL);
}
static void tell_root(xcb_window_t window, xcb_atom_t type, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e) {
    const xcb_client_message_event_t m = { .response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = window, .type = type, .data.data32 = { a, b, c, d, e } };
    xcb_send_event(x.c, 0, x.screen->root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, (const char *)&m);
}

// ---- Windows

static int32_t margin_px(const Window *w) { return (int32_t)lroundf(frame_margin(w) * w->scale); }
static int32_t width_px(const Window *w) { return (int32_t)lroundf((float)w->w_16 * w->scale * window_zoom(w) / 16.0f) + 2 * margin_px(w); }
static int32_t height_px(const Window *w) { return (int32_t)lroundf((float)w->h_16 * w->scale * window_zoom(w) / 16.0f) + 2 * margin_px(w); }

static void set_extents(const Window *w) {
    const uint32_t m = (uint32_t)margin_px(w), around[4] = { m, m, m, m };
    set_property(native_of(w)->id, ATOM(_GTK_FRAME_EXTENTS), XCB_ATOM_CARDINAL, 32, around, 4u);
}
static void x11_limit(Window *w) {
    // WM_NORMAL_HINTS: flags, 4 that nobody reads any more, and the smallest size.
    const float scale = w->scale * window_zoom(w);
    uint32_t hints[18] = { [0] = 1u << 4, [5] = (uint32_t)ceilf(w->min_w * scale) + 2u * (uint32_t)margin_px(w), [6] = (uint32_t)ceilf(w->min_h * scale) + 2u * (uint32_t)margin_px(w) };
    set_property(native_of(w)->id, XCB_ATOM_WM_NORMAL_HINTS, XCB_ATOM_WM_SIZE_HINTS, 32, hints, 18u);
}
static void x11_rename(Window *w) {
    const char *title = w->title ? w->title : "";
    const uint32_t len = (uint32_t)strlen(title);
    set_property(native_of(w)->id, ATOM(_NET_WM_NAME), ATOM(UTF8_STRING), 8, title, len);
    set_property(native_of(w)->id, ATOM(_NET_WM_ICON_NAME), ATOM(UTF8_STRING), 8, title, len);
    set_property(native_of(w)->id, XCB_ATOM_WM_NAME, ATOM(UTF8_STRING), 8, title, len);
    xcb_flush(x.c);
}

static bool x11_open(Window *w, UiSurface *surface) {
    Native *n = calloc(1, sizeof *n);
    if (!n) return false;
    w->native = n;
    w->scale = x.scale;
    w->lacks = x.blends == LOOKS_THROUGH && x.frames == FRAMES_GTK ? 0u : LACKS_SHADOW;
    n->id = xcb_generate_id(x.c);
    n->width_px = width_px(w);
    n->height_px = height_px(w);
    const xcb_colormap_t colors = xcb_generate_id(x.c);
    xcb_create_colormap(x.c, XCB_COLORMAP_ALLOC_NONE, colors, x.screen->root, x.visual);
    const uint32_t values[] = {
        0u, XCB_GRAVITY_NORTH_WEST,
        XCB_EVENT_MASK_STRUCTURE_NOTIFY | XCB_EVENT_MASK_PROPERTY_CHANGE | XCB_EVENT_MASK_FOCUS_CHANGE | XCB_EVENT_MASK_KEY_PRESS | XCB_EVENT_MASK_KEY_RELEASE | XCB_EVENT_MASK_EXPOSURE,
        colors,
    };
    xcb_create_window(x.c, x.depth, n->id, x.screen->root, 0, 0, (uint16_t)n->width_px, (uint16_t)n->height_px, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, x.visual,
        XCB_CW_BORDER_PIXEL | XCB_CW_BIT_GRAVITY | XCB_CW_EVENT_MASK | XCB_CW_COLORMAP, values);
    xcb_free_colormap(x.c, colors);

    const struct { xcb_input_event_mask_t head; uint32_t mask; } input = {
        { XCB_INPUT_DEVICE_ALL_MASTER, 1u },
        XCB_INPUT_XI_EVENT_MASK_BUTTON_PRESS | XCB_INPUT_XI_EVENT_MASK_BUTTON_RELEASE | XCB_INPUT_XI_EVENT_MASK_MOTION | XCB_INPUT_XI_EVENT_MASK_ENTER
            | XCB_INPUT_XI_EVENT_MASK_LEAVE | XCB_INPUT_XI_EVENT_MASK_DEVICE_CHANGED,
    };
    xcb_input_xi_select_events(x.c, n->id, 1u, &input.head);
    n->present = xcb_generate_id(x.c);
    xcb_present_select_input(x.c, n->present, n->id, XCB_PRESENT_EVENT_MASK_COMPLETE_NOTIFY);
    n->counter = xcb_generate_id(x.c);
    xcb_sync_create_counter(x.c, n->counter, (xcb_sync_int64_t){ 0 });

    const xcb_atom_t protocols[] = { ATOM(WM_DELETE_WINDOW), ATOM(_NET_WM_PING), ATOM(_NET_WM_SYNC_REQUEST) };
    set_property(n->id, ATOM(WM_PROTOCOLS), XCB_ATOM_ATOM, 32, protocols, 3u);
    set_property(n->id, ATOM(_NET_WM_SYNC_REQUEST_COUNTER), XCB_ATOM_CARDINAL, 32, &n->counter, 1u);
    const uint32_t pid = (uint32_t)getpid(), plain[5] = { 2u, 0u, 0u, 0u, 0u }; // No decorations.
    char machine[256] = { 0 };
    (void)gethostname(machine, sizeof machine - 1u);
    set_property(n->id, ATOM(_NET_WM_PID), XCB_ATOM_CARDINAL, 32, &pid, 1u);
    set_property(n->id, ATOM(WM_CLIENT_MACHINE), XCB_ATOM_STRING, 8, machine, (uint32_t)strlen(machine));
    set_property(n->id, ATOM(_MOTIF_WM_HINTS), ATOM(_MOTIF_WM_HINTS), 32, plain, 5u);
    set_property(n->id, ATOM(_NET_WM_WINDOW_TYPE), XCB_ATOM_ATOM, 32, &ATOM(_NET_WM_WINDOW_TYPE_NORMAL), 1u);
    static const char class[] = APP_ID "\0" APP_ID;
    set_property(n->id, XCB_ATOM_WM_CLASS, XCB_ATOM_STRING, 8, class, sizeof class);
    set_extents(w);
    x11_limit(w);
    // The renderer asks from another connection, and has to find it there.
    free(xcb_get_input_focus_reply(x.c, xcb_get_input_focus(x.c), NULL));
    *surface = (UiSurface){ .kind = UI_X11, .x11 = { x.drawing, n->id } };
    return true;
}
static void x11_close(Window *w) {
    Native *n = native_of(w);
    if (x.keyed == w) x.keyed = NULL;
    xcb_sync_destroy_counter(x.c, n->counter);
    xcb_destroy_window(x.c, n->id);
    xcb_flush(x.c);
    free(n);
    w->native = NULL;
}

static void fit_window(Window *w) {
    Native *n = native_of(w);
    if (w->fill != FILLS_NOTHING || (width_px(w) == n->width_px && height_px(w) == n->height_px)) return;
    n->width_px = width_px(w);
    n->height_px = height_px(w);
    const uint32_t size[] = { (uint32_t)n->width_px, (uint32_t)n->height_px };
    xcb_configure_window(x.c, n->id, XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, size);
}

static void write_state(const Window *w) {
    xcb_atom_t state[2];
    uint32_t count = 0u;
    if (w->fill == FILLS_SCREEN) state[count++] = ATOM(_NET_WM_STATE_FULLSCREEN);
    if (w->fill == FILLS_WORKSPACE) {
        state[count++] = ATOM(_NET_WM_STATE_MAXIMIZED_HORZ);
        state[count++] = ATOM(_NET_WM_STATE_MAXIMIZED_VERT);
    }
    set_property(native_of(w)->id, ATOM(_NET_WM_STATE), XCB_ATOM_ATOM, 32, state, count);
}
static void x11_show(Window *w) {
    Native *n = native_of(w);
    if (w->shown == WINDOW_HIDDEN) {
        xcb_unmap_window(x.c, n->id);
        xcb_flush(x.c);
        return;
    }
    fit_window(w);
    write_state(w);
    // Whoever started the app passed on the right to come to the front.
    const char *token = getenv("DESKTOP_STARTUP_ID");
    if (token) {
        set_property(n->id, ATOM(_NET_STARTUP_ID), ATOM(UTF8_STRING), 8, token, (uint32_t)strlen(token));
        unsetenv("DESKTOP_STARTUP_ID");
    }
    xcb_map_window(x.c, n->id);
    xcb_flush(x.c);
}

static void x11_frame(Window *w) {
    Native *n = native_of(w);
    fit_window(w);
    // The next refresh of the screen that shows the window.
    if (n->seen == SEEN_BY_PERSON) xcb_present_notify_msc(x.c, n->id, ++n->frame_serial, 0u, 1u, 0u);
    xcb_flush(x.c);
}
static void x11_no_frame(Window *w) { native_of(w)->frame_serial++; }

static void ask_state(const Window *w, uint32_t add, xcb_atom_t a, xcb_atom_t b) { tell_root(native_of(w)->id, ATOM(_NET_WM_STATE), add, a, b, 1u, 0u); }
static void x11_fill(Window *w, WindowFill fill) {
    const bool full = w->fill == FILLS_SCREEN;
    if (fill == FILLS_SCREEN || full) ask_state(w, fill == FILLS_SCREEN, ATOM(_NET_WM_STATE_FULLSCREEN), XCB_ATOM_NONE);
    else ask_state(w, fill == FILLS_WORKSPACE, ATOM(_NET_WM_STATE_MAXIMIZED_HORZ), ATOM(_NET_WM_STATE_MAXIMIZED_VERT));
    xcb_flush(x.c);
}
static void x11_minimize(Window *w) {
    tell_root(native_of(w)->id, ATOM(WM_CHANGE_STATE), 3u, 0u, 0u, 0u, 0u); // IconicState
    xcb_flush(x.c);
}

static void x11_raise(Window *w, const char *token) {
    Native *n = native_of(w);
    const char *when = strstr(token, "_TIME");
    if (*token) set_property(n->id, ATOM(_NET_STARTUP_ID), ATOM(UTF8_STRING), 8, token, (uint32_t)strlen(token));
    tell_root(n->id, ATOM(_NET_ACTIVE_WINDOW), 1u, when ? (uint32_t)strtoul(when + strlen("_TIME"), NULL, 10) : x.time, 0u, 0u, 0u);
    xcb_flush(x.c);
}
static const char *x11_foreign(Window *w) {
    static char name[24];
    (void)snprintf(name, sizeof name, "x11:%x", native_of(w)->id);
    return name;
}

// The window manager can only take the pointer once we let go of it.
static void let_go(void) { xcb_input_xi_ungrab_device(x.c, x.press_time, x.master); }
static void hand_over(const Window *w, uint32_t what) {
    let_go();
    tell_root(native_of(w)->id, ATOM(_NET_WM_MOVERESIZE), (uint32_t)x.root_x, (uint32_t)x.root_y, what, x.press_button, 1u);
    xcb_flush(x.c);
}
static void x11_move(Window *w) { hand_over(w, 8u); }
static void x11_pull(Window *w, WindowEdge edge) {
    // Clockwise from the top left.
    static const uint32_t ways[] = {
        [EDGE_TOP | EDGE_LEFT] = 0u, [EDGE_TOP] = 1u, [EDGE_TOP | EDGE_RIGHT] = 2u, [EDGE_RIGHT] = 3u,
        [EDGE_BOTTOM | EDGE_RIGHT] = 4u, [EDGE_BOTTOM] = 5u, [EDGE_BOTTOM | EDGE_LEFT] = 6u, [EDGE_LEFT] = 7u,
    };
    hand_over(w, ways[edge]);
}
static void x11_menu(Window *w, float left, float top) {
    (void)left; (void)top;
    let_go();
    tell_root(native_of(w)->id, ATOM(_GTK_SHOW_WINDOW_MENU), x.master, (uint32_t)x.root_x, (uint32_t)x.root_y, 0u, 0u);
    xcb_flush(x.c);
}

static void x11_point(Window *w, uint32_t cursor) {
    static const char *const names[CURSOR_COUNT][3] = {
        [UI_CURSOR_DEFAULT] = { "default", "left_ptr" }, [UI_CURSOR_POINTER] = { "pointer", "hand2", "hand1" }, [UI_CURSOR_TEXT] = { "text", "xterm" },
        [UI_CURSOR_RESIZE_EW] = { "ew-resize", "sb_h_double_arrow" }, [UI_CURSOR_RESIZE_NS] = { "ns-resize", "sb_v_double_arrow" },
        [UI_CURSOR_RESIZE_LEFT] = { "w-resize", "left_side" }, [UI_CURSOR_RESIZE_RIGHT] = { "e-resize", "right_side" },
        [UI_CURSOR_RESIZE_UP] = { "n-resize", "top_side" }, [UI_CURSOR_RESIZE_DOWN] = { "s-resize", "bottom_side" },
        [CURSOR_NWSE] = { "nwse-resize", "bottom_right_corner" }, [CURSOR_NESW] = { "nesw-resize", "bottom_left_corner" },
    };
    if (cursor >= CURSOR_COUNT || !x.cursors) return;
    for (uint32_t i = 0; !x.cursor[cursor] && i < 3u && names[cursor][i]; i++) x.cursor[cursor] = xcb_cursor_load_cursor(x.cursors, names[cursor][i]);
    xcb_change_window_attributes(x.c, native_of(w)->id, XCB_CW_CURSOR, &x.cursor[cursor]);
    xcb_flush(x.c);
}

static float x11_refresh_hz(const Window *w) {
    const Native *n = native_of(w);
    const int32_t at_x = n->x + n->width_px / 2, at_y = n->y + n->height_px / 2;
    xcb_randr_get_screen_resources_current_reply_t *all = xcb_randr_get_screen_resources_current_reply(x.c, xcb_randr_get_screen_resources_current(x.c, x.screen->root), NULL);
    float hz = 0.0f;
    for (int i = 0; all && i < xcb_randr_get_screen_resources_current_crtcs_length(all); i++) {
        xcb_randr_get_crtc_info_reply_t *c = xcb_randr_get_crtc_info_reply(x.c, xcb_randr_get_crtc_info(x.c, xcb_randr_get_screen_resources_current_crtcs(all)[i], all->config_timestamp), NULL);
        if (c && c->mode && at_x >= c->x && at_y >= c->y && at_x < c->x + c->width && at_y < c->y + c->height) {
            for (int k = 0; k < xcb_randr_get_screen_resources_current_modes_length(all); k++) {
                const xcb_randr_mode_info_t *m = &xcb_randr_get_screen_resources_current_modes(all)[k];
                if (m->id == c->mode && m->htotal && m->vtotal) hz = (float)m->dot_clock / ((float)m->htotal * (float)m->vtotal);
            }
        }
        free(c);
    }
    free(all);
    return hz;
}
static bool x11_display(Window *w, bool at_pointer, DisplayMetrics *out) {
    const Native *n = native_of(w);
    int32_t at_x = n->x + n->width_px / 2, at_y = n->y + n->height_px / 2;
    if (at_pointer) {
        xcb_query_pointer_reply_t *p = xcb_query_pointer_reply(x.c, xcb_query_pointer(x.c, x.screen->root), NULL);
        if (p) { at_x = p->root_x; at_y = p->root_y; }
        free(p);
    }
    int32_t screen[4] = { 0, 0, x.screen->width_in_pixels, x.screen->height_in_pixels };
    xcb_randr_get_monitors_reply_t *all = xcb_randr_get_monitors_reply(x.c, xcb_randr_get_monitors(x.c, x.screen->root, 1), NULL);
    for (xcb_randr_monitor_info_iterator_t i = all ? xcb_randr_get_monitors_monitors_iterator(all) : (xcb_randr_monitor_info_iterator_t){ 0 }; i.rem; xcb_randr_monitor_info_next(&i)) {
        const xcb_randr_monitor_info_t *m = i.data;
        const bool has = at_x >= m->x && at_y >= m->y && at_x < m->x + m->width && at_y < m->y + m->height;
        if (has || i.rem == (int)all->nMonitors) memcpy(screen, (int32_t[]){ m->x, m->y, m->width, m->height }, sizeof screen);
        if (has) break;
    }
    free(all);
    // The part of it without panels.
    int32_t room[4];
    memcpy(room, screen, sizeof room);
    xcb_get_property_reply_t *work = property(x.screen->root, ATOM(_NET_WORKAREA), XCB_ATOM_CARDINAL, 4u);
    if (work && xcb_get_property_value_length(work) >= 16) {
        const int32_t *a = xcb_get_property_value(work);
        const int32_t left = room[0] > a[0] ? room[0] : a[0], top = room[1] > a[1] ? room[1] : a[1];
        const int32_t right = room[0] + room[2] < a[0] + a[2] ? room[0] + room[2] : a[0] + a[2], bottom = room[1] + room[3] < a[1] + a[3] ? room[1] + room[3] : a[1] + a[3];
        if (right > left && bottom > top) memcpy(room, (int32_t[]){ left, top, right - left, bottom - top }, sizeof room);
    }
    free(work);
    *out = (DisplayMetrics){ .scale = w->scale, .flags = UI_DISPLAY_TOP_LEFT_ORIGIN };
    for (int i = 0; i < 4; i++) {
        out->frame[i] = (float)screen[i] / x.scale;
        out->visible[i] = (float)room[i] / x.scale;
    }
    return true;
}
static void x11_caret(Window *w) { (void)w; }

static void state_changed(Window *w) {
    Native *n = native_of(w);
    xcb_get_property_reply_t *p = property(n->id, ATOM(_NET_WM_STATE), XCB_ATOM_ATOM, 64u);
    const xcb_atom_t *all = p ? xcb_get_property_value(p) : NULL;
    const int count = p ? xcb_get_property_value_length(p) / 4 : 0;
    uint32_t maximized = 0u;
    WindowFill fill = FILLS_NOTHING;
    bool hidden = false;
    for (int i = 0; i < count; i++) {
        if (all[i] == ATOM(_NET_WM_STATE_FULLSCREEN)) fill = FILLS_SCREEN;
        if (all[i] == ATOM(_NET_WM_STATE_HIDDEN)) hidden = true;
        maximized += all[i] == ATOM(_NET_WM_STATE_MAXIMIZED_HORZ) || all[i] == ATOM(_NET_WM_STATE_MAXIMIZED_VERT);
    }
    free(p);
    if (fill == FILLS_NOTHING && maximized) fill = maximized == 2u ? FILLS_WORKSPACE : FILLS_TILE;
    const bool comes_back = n->seen == SEEN_BY_NOBODY && !hidden;
    n->seen = hidden ? SEEN_BY_NOBODY : SEEN_BY_PERSON;
    if (fill != w->fill) {
        // The shadow goes or comes, so as many pixels hold another window.
        const Window as = { .desktop = w->desktop, .fill = fill, .scale = w->scale, .lacks = w->lacks };
        const int32_t m = 2 * margin_px(&as);
        window_lies(w, (float)(n->width_px - m) / w->scale, (float)(n->height_px - m) / w->scale, fill);
        set_extents(w);
        x11_limit(w);
    }
    if (comes_back) window_seen(w);
}
static void configured(Window *w, const xcb_configure_notify_event_t *e) {
    Native *n = native_of(w);
    if (e->response_type & 0x80) { n->x = e->x; n->y = e->y; }
    n->width_px = e->width;
    n->height_px = e->height;
    const int32_t m = 2 * margin_px(w);
    window_lies(w, (float)(e->width - m) / w->scale, (float)(e->height - m) / w->scale, w->fill);
}

// ---- The pointer

static void read_axes(const xcb_input_device_class_t *classes, int count) {
    x.axis_count = 0u;
    for (; count-- > 0; classes = (const xcb_input_device_class_t *)((const uint32_t *)classes + classes->len)) {
        if (classes->type != XCB_INPUT_DEVICE_CLASS_TYPE_SCROLL || x.axis_count == sizeof x.axes / sizeof *x.axes) continue;
        const xcb_input_scroll_class_t *s = (const xcb_input_scroll_class_t *)classes;
        const double step = s->increment.integral + s->increment.frac / 4294967296.0;
        x.axes[x.axis_count++] = (ScrollAxis){ .number = s->number, .way = s->scroll_type == XCB_INPUT_SCROLL_TYPE_VERTICAL ? SCROLLS_DOWN : SCROLLS_RIGHT, .step = step ? step : 1.0 };
    }
}
static void read_pointers(void) {
    x.pointer_count = 0u;
    xcb_input_xi_query_device_reply_t *all = xcb_input_xi_query_device_reply(x.c, xcb_input_xi_query_device(x.c, XCB_INPUT_DEVICE_ALL), NULL);
    for (xcb_input_xi_device_info_iterator_t i = all ? xcb_input_xi_query_device_infos_iterator(all) : (xcb_input_xi_device_info_iterator_t){ 0 }; i.rem; xcb_input_xi_device_info_next(&i)) {
        const xcb_input_xi_device_info_t *d = i.data;
        if (d->type == XCB_INPUT_DEVICE_TYPE_MASTER_POINTER && !x.master) x.master = d->deviceid;
        if (d->type == XCB_INPUT_DEVICE_TYPE_MASTER_POINTER && d->deviceid == x.master)
            read_axes(xcb_input_xi_device_info_classes_iterator(d).data, d->num_classes);
        if (d->type != XCB_INPUT_DEVICE_TYPE_SLAVE_POINTER || x.pointer_count == sizeof x.pointers / sizeof *x.pointers) continue;
        // Only a trackpad can be tapped.
        xcb_input_xi_get_property_reply_t *tap = xcb_input_xi_get_property_reply(x.c,
            xcb_input_xi_get_property(x.c, d->deviceid, 0u, x.atoms[X_TAPPING], XCB_ATOM_ANY, 0u, 1u), NULL);
        x.pointers[x.pointer_count++] = (Pointer){ d->deviceid, tap && tap->type != XCB_ATOM_NONE ? SCROLL_FINGERS : SCROLL_WHEEL };
        free(tap);
    }
    free(all);
}
static ScrollSource source_of(xcb_input_device_id_t device) {
    for (uint32_t i = 0; i < x.pointer_count; i++) if (x.pointers[i].device == device) return x.pointers[i].source;
    return SCROLL_WHEEL;
}

static float app_points(const Window *w, xcb_input_fp1616_t at) { return ((float)at / 65536.0f / w->scale - frame_margin(w)) / window_zoom(w); }
static void scrolled(Window *w, const xcb_input_motion_event_t *e) {
    const uint32_t *mask = xcb_input_button_press_valuator_mask(e);
    const xcb_input_fp3232_t *value = xcb_input_button_press_axisvalues(e);
    float dx = 0.0f, dy = 0.0f;
    bool any = false;
    for (uint32_t bit = 0, at = 0; bit < e->valuators_len * 32u; bit++) {
        if (!(mask[bit / 32u] >> bit % 32u & 1u)) continue;
        const double now = value[at].integral + value[at].frac / 4294967296.0;
        at++;
        for (uint32_t i = 0; i < x.axis_count; i++) {
            ScrollAxis *a = &x.axes[i];
            if (a->number != bit) continue;
            any = true;
            const float by = a->is == LAST_KNOWN ? (float)((now - a->last) / a->step) * NOTCH : 0.0f;
            a->last = now;
            a->is = LAST_KNOWN;
            if (a->way == SCROLLS_DOWN) dy -= by; else dx -= by;
        }
    }
    if (!any) return;
    const ScrollSource source = source_of(e->sourceid);
    if (dx != 0.0f || dy != 0.0f) input_scroll(w, source, dx / window_zoom(w), dy / window_zoom(w));
    else if (source == SCROLL_FINGERS) input_lift(w);
}
static void pressed(Window *w, const xcb_input_button_press_event_t *e, bool down) {
    const uint32_t buttons[] = { [1] = UI_BUTTON_LEFT, [2] = UI_BUTTON_MIDDLE, [3] = UI_BUTTON_RIGHT };
    input_move(w, app_points(w, e->event_x), app_points(w, e->event_y));
    if (down) {
        x.press_time = e->time;
        x.press_button = e->detail;
        x.root_x = (int16_t)(e->root_x >> 16);
        x.root_y = (int16_t)(e->root_y >> 16);
    }
    if (e->detail >= 1u && e->detail <= 3u) { input_button(w, buttons[e->detail], down); return; }
    // A wheel without an axis, as in a virtual machine or over the network, is a button. One with an axis says both.
    if (!down || e->flags & XCB_INPUT_POINTER_EVENT_FLAGS_POINTER_EMULATED || e->detail < 4u || e->detail > 7u) return;
    const float by = (e->detail % 2u ? -NOTCH : NOTCH) / window_zoom(w);
    input_scroll(w, SCROLL_WHEEL, e->detail > 5u ? by : 0.0f, e->detail > 5u ? 0.0f : by);
}
static void forget_axes(void) { for (uint32_t i = 0; i < x.axis_count; i++) x.axes[i].is = LAST_UNKNOWN; }

static void pointer_event(const xcb_ge_generic_event_t *g) {
    const xcb_input_button_press_event_t *e = (const void *)g;
    switch (g->event_type) {
        case XCB_INPUT_DEVICE_CHANGED: {
            const xcb_input_device_changed_event_t *d = (const void *)g;
            if (d->deviceid == x.master) read_axes(xcb_input_device_changed_classes_iterator(d).data, d->num_classes);
            return;
        }
        case XCB_INPUT_HIERARCHY: read_pointers(); return;
        default: break;
    }
    Window *w = window_of(e->event);
    if (!w) return;
    x.time = e->time;
    switch (g->event_type) {
        case XCB_INPUT_MOTION:
            input_move(w, app_points(w, e->event_x), app_points(w, e->event_y));
            scrolled(w, (const void *)g);
            return;
        case XCB_INPUT_BUTTON_PRESS: pressed(w, e, true); return;
        case XCB_INPUT_BUTTON_RELEASE: pressed(w, e, false); return;
        case XCB_INPUT_ENTER: case XCB_INPUT_LEAVE: {
            const xcb_input_enter_event_t *at = (const void *)g;
            // Another window may have scrolled on since.
            forget_axes();
            if (at->mode == XCB_INPUT_NOTIFY_MODE_GRAB || at->mode == XCB_INPUT_NOTIFY_MODE_PASSIVE_GRAB) return;
            if (g->event_type == XCB_INPUT_LEAVE) input_leave(w);
            else input_move(w, app_points(w, at->event_x), app_points(w, at->event_y));
            return;
        }
        default: return;
    }
}

// ---- The keyboard

static void read_keymap(void) {
    x.keyboard = xkb_x11_get_core_keyboard_device_id(x.c);
    struct xkb_keymap *map = x.keyboard < 0 ? NULL : xkb_x11_keymap_new_from_device(keys_context(), x.c, x.keyboard, XKB_KEYMAP_COMPILE_NO_FLAGS);
    if (!map) return;
    keys_take_map(map);
    xcb_xkb_get_state_reply_t *s = xcb_xkb_get_state_reply(x.c, xcb_xkb_get_state(x.c, XCB_XKB_ID_USE_CORE_KBD), NULL);
    if (s) keys_set_mods(NULL, s->baseMods, s->latchedMods, s->lockedMods, s->group);
    free(s);
}
static void open_keyboard(void) {
    if (!xkb_x11_setup_xkb_extension(x.c, XKB_X11_MIN_MAJOR_XKB_VERSION, XKB_X11_MIN_MINOR_XKB_VERSION, XKB_X11_SETUP_XKB_EXTENSION_NO_FLAGS, NULL, NULL, &x.xkb_event, NULL)) return;
    const uint16_t events = XCB_XKB_EVENT_TYPE_NEW_KEYBOARD_NOTIFY | XCB_XKB_EVENT_TYPE_MAP_NOTIFY | XCB_XKB_EVENT_TYPE_STATE_NOTIFY;
    const uint16_t parts = XCB_XKB_MAP_PART_KEY_TYPES | XCB_XKB_MAP_PART_KEY_SYMS | XCB_XKB_MAP_PART_MODIFIER_MAP | XCB_XKB_MAP_PART_VIRTUAL_MODS | XCB_XKB_MAP_PART_VIRTUAL_MOD_MAP;
    const uint16_t state = XCB_XKB_STATE_PART_MODIFIER_BASE | XCB_XKB_STATE_PART_MODIFIER_LATCH | XCB_XKB_STATE_PART_MODIFIER_LOCK | XCB_XKB_STATE_PART_GROUP_STATE;
    const uint16_t other = XCB_XKB_NKN_DETAIL_KEYCODES | XCB_XKB_NKN_DETAIL_DEVICE_ID; // Another keyboard, or another layout.
    const xcb_xkb_select_events_details_t details = { .affectState = state, .stateDetails = state, .affectNewKeyboard = other, .newKeyboardDetails = other };
    xcb_xkb_select_events_aux(x.c, XCB_XKB_ID_USE_CORE_KBD, events, 0u, 0u, parts, parts, &details);
    // A key that is held says so again and again, and here only its last release.
    const uint32_t held = XCB_XKB_PER_CLIENT_FLAG_DETECTABLE_AUTO_REPEAT;
    free(xcb_xkb_per_client_flags_reply(x.c, xcb_xkb_per_client_flags(x.c, XCB_XKB_ID_USE_CORE_KBD, held, held, 0u, 0u, 0u), NULL));
    xcb_xkb_get_controls_reply_t *pace = xcb_xkb_get_controls_reply(x.c, xcb_xkb_get_controls(x.c, XCB_XKB_ID_USE_CORE_KBD), NULL);
    if (pace) keys_set_repeat(pace->enabledControls & XCB_XKB_BOOL_CTRL_REPEAT_KEYS && pace->repeatInterval ? 1000 / pace->repeatInterval : 0, pace->repeatDelay);
    free(pace);
    read_keymap();
}
static void keyboard_event(const xcb_generic_event_t *g) {
    const xcb_xkb_state_notify_event_t *e = (const void *)g;
    switch (e->xkbType) {
        case XCB_XKB_STATE_NOTIFY: keys_set_mods(x.keyed, e->baseMods, e->latchedMods, e->lockedMods, (uint32_t)e->group); return;
        case XCB_XKB_NEW_KEYBOARD_NOTIFY: case XCB_XKB_MAP_NOTIFY: read_keymap(); return;
        default: return;
    }
}

// ---- The clipboard

static bool x11_write(const uint8_t *text, size_t len) {
    uint8_t *copy = malloc(len + 1u);
    if (!copy) return false;
    memcpy(copy, text, len);
    free(x.own.text);
    x.own = (typeof(x.own)){ .text = copy, .len = len, .since = x.time, .state = OWN_TEXT };
    xcb_set_selection_owner(x.c, x.helper, ATOM(CLIPBOARD), x.time);
    xcb_flush(x.c);
    return true;
}
static bool is_text_type(xcb_atom_t type) {
    return type == ATOM(UTF8_STRING) || type == x.atoms[X_TEXT_PLAIN_UTF8] || type == x.atoms[X_TEXT_PLAIN] || type == XCB_ATOM_STRING || type == ATOM(TEXT);
}
static void send_piece(Sending *s) {
    const size_t left = s->len - s->at, n = left < PIECE ? left : PIECE;
    set_property(s->to, s->property, s->type, 8, s->text + s->at, (uint32_t)n);
    s->at += n;
}
// The other app took the last piece when it removes the property. An empty one is the end.
static void sent_piece(xcb_window_t to, xcb_atom_t name) {
    for (Sending **at = &x.sendings; *at; at = &(*at)->next) {
        Sending *s = *at;
        if (s->to != to || s->property != name) continue;
        const bool ends = s->at == s->len;
        send_piece(s);
        if (!ends) return;
        *at = s->next;
        xcb_change_window_attributes(x.c, s->to, XCB_CW_EVENT_MASK, &(uint32_t){ 0u });
        free(s->text);
        free(s);
        return;
    }
}
static bool give(const xcb_selection_request_event_t *e, xcb_atom_t type, xcb_atom_t into) {
    if (x.own.state != OWN_TEXT || e->selection != ATOM(CLIPBOARD)) return false;
    if (type == ATOM(TARGETS)) {
        const xcb_atom_t all[] = { ATOM(TARGETS), ATOM(TIMESTAMP), ATOM(UTF8_STRING), x.atoms[X_TEXT_PLAIN_UTF8], x.atoms[X_TEXT_PLAIN], XCB_ATOM_STRING, ATOM(TEXT) };
        set_property(e->requestor, into, XCB_ATOM_ATOM, 32, all, sizeof all / sizeof *all);
        return true;
    }
    if (type == ATOM(TIMESTAMP)) { set_property(e->requestor, into, XCB_ATOM_INTEGER, 32, &x.own.since, 1u); return true; }
    if (!is_text_type(type)) return false;
    const xcb_atom_t as = type == ATOM(TEXT) ? ATOM(UTF8_STRING) : type;
    if (x.own.len <= PIECE) { set_property(e->requestor, into, as, 8, x.own.text, (uint32_t)x.own.len); return true; }
    Sending *s = calloc(1, sizeof *s);
    uint8_t *copy = malloc(x.own.len);
    if (!s || !copy) { free(s); free(copy); return false; }
    memcpy(copy, x.own.text, x.own.len);
    *s = (Sending){ .to = e->requestor, .property = into, .type = as, .text = copy, .len = x.own.len, .next = x.sendings };
    x.sendings = s;
    xcb_change_window_attributes(x.c, e->requestor, XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_PROPERTY_CHANGE });
    set_property(e->requestor, into, ATOM(INCR), 32, &(uint32_t){ (uint32_t)x.own.len }, 1u);
    return true;
}
static void asked(const xcb_selection_request_event_t *e) {
    const xcb_atom_t into = e->property != XCB_ATOM_NONE ? e->property : e->target;
    const xcb_selection_notify_event_t answer = {
        .response_type = XCB_SELECTION_NOTIFY, .time = e->time, .requestor = e->requestor, .selection = e->selection, .target = e->target,
        .property = give(e, e->target, into) ? into : (xcb_atom_t)XCB_ATOM_NONE,
    };
    xcb_send_event(x.c, 0, e->requestor, 0u, (const char *)&answer);
    xcb_flush(x.c);
}

static void handle(const xcb_generic_event_t *e);
// The next event of the helper that fits. Everything else is handled meanwhile.
static xcb_generic_event_t *await(uint8_t type, xcb_atom_t name, uint64_t until) {
    for (;;) {
        xcb_generic_event_t *e;
        while ((e = xcb_poll_for_event(x.c))) {
            const uint8_t is = e->response_type & 0x7Fu;
            const xcb_selection_notify_event_t *s = (const void *)e;
            const xcb_property_notify_event_t *p = (const void *)e;
            if (is == type && is == XCB_SELECTION_NOTIFY && s->requestor == x.helper) return e;
            if (is == type && is == XCB_PROPERTY_NOTIFY && p->window == x.helper && p->atom == name && p->state == XCB_PROPERTY_NEW_VALUE) return e;
            handle(e);
            free(e);
        }
        const uint64_t now = blood_ui_probe_clock();
        struct pollfd on = { .fd = xcb_get_file_descriptor(x.c), .events = POLLIN };
        if (now >= until || xcb_connection_has_error(x.c)) return NULL;
        (void)poll(&on, 1u, (int)((until - now) / 1000000uLL) + 1);
    }
}
static bool take_piece(uint8_t **all, size_t *len, xcb_atom_t *type, uint32_t *bytes) {
    xcb_get_property_reply_t *p = xcb_get_property_reply(x.c, xcb_get_property(x.c, 1, x.helper, ATOM(CODEVISOR_SELECTION), XCB_ATOM_ANY, 0u, UINT32_MAX / 4u), NULL);
    if (!p) return false;
    *type = p->type;
    *bytes = (uint32_t)xcb_get_property_value_length(p);
    uint8_t *grown = *type == ATOM(INCR) ? *all : realloc(*all, *len + *bytes + 1u);
    if (grown && *type != ATOM(INCR)) {
        memcpy(grown + *len, xcb_get_property_value(p), *bytes);
        *len += *bytes;
    }
    if (grown) *all = grown;
    free(p);
    return grown || *type == ATOM(INCR);
}
static uint8_t *ask(xcb_atom_t selection, xcb_atom_t type, size_t *len) {
    const uint64_t until = blood_ui_probe_clock() + WAIT_MS * 1000000uLL;
    xcb_delete_property(x.c, x.helper, ATOM(CODEVISOR_SELECTION));
    xcb_convert_selection(x.c, x.helper, selection, type, ATOM(CODEVISOR_SELECTION), x.time);
    xcb_flush(x.c);
    xcb_selection_notify_event_t *e = (void *)await(XCB_SELECTION_NOTIFY, XCB_ATOM_NONE, until);
    const bool good = e && e->property != XCB_ATOM_NONE;
    free(e);
    uint8_t *all = NULL;
    xcb_atom_t is;
    uint32_t bytes;
    *len = 0u;
    if (!good || !take_piece(&all, len, &is, &bytes)) return NULL;
    if (is != ATOM(INCR)) return all;
    do {
        xcb_flush(x.c);
        xcb_generic_event_t *next = await(XCB_PROPERTY_NOTIFY, ATOM(CODEVISOR_SELECTION), blood_ui_probe_clock() + WAIT_MS * 1000000uLL);
        free(next);
        if (!next || !take_piece(&all, len, &is, &bytes)) { free(all); return NULL; }
    } while (bytes);
    return all;
}
static uint8_t *x11_read(const char *type, size_t *len) {
    if (x.own.state == OWN_TEXT) {
        uint8_t *copy = malloc(x.own.len + 1u);
        if (copy) memcpy(copy, x.own.text, *len = x.own.len);
        return copy;
    }
    (void)type;
    uint8_t *text = ask(ATOM(CLIPBOARD), ATOM(UTF8_STRING), len);
    return text ? text : ask(ATOM(CLIPBOARD), x.atoms[X_TEXT_PLAIN_UTF8], len);
}

// ---- Events

static void message(Window *w, const xcb_client_message_event_t *e) {
    if (e->type != ATOM(WM_PROTOCOLS)) return;
    const xcb_atom_t what = e->data.data32[0];
    if (what == ATOM(WM_DELETE_WINDOW)) {
        window_push(w, (HostEvent){ .kind = UI_INBOX_EV_QUIT, .t_ns = host_now() });
    } else if (what == ATOM(_NET_WM_PING)) {
        xcb_client_message_event_t back = *e;
        back.window = x.screen->root;
        xcb_send_event(x.c, 0, x.screen->root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, (const char *)&back);
    } else if (what == ATOM(_NET_WM_SYNC_REQUEST)) {
        native_of(w)->drew = (int64_t)((uint64_t)e->data.data32[3] << 32 | e->data.data32[2]);
    }
}
static void shown(const xcb_present_complete_notify_event_t *e) {
    Window *w = window_of(e->window);
    if (!w || e->kind != XCB_PRESENT_COMPLETE_KIND_NOTIFY_MSC || e->serial != native_of(w)->frame_serial) return;
    Native *n = native_of(w);
    if (n->drew) xcb_sync_set_counter(x.c, n->counter, (xcb_sync_int64_t){ .hi = (int32_t)(n->drew >> 32), .lo = (uint32_t)n->drew });
    n->drew = 0;
    window_seen(w);
}
static float read_scale(void);
static bool scale_each(void *window, void *context) {
    (void)context;
    Window *w = window;
    if (w->desktop != &x11_desktop || !w->native || w->scale == x.scale) return false;
    window_scales(w, x.scale);
    set_extents(w);
    x11_limit(w);
    fit_window(w);
    return false;
}

static void handle(const xcb_generic_event_t *e) {
    const uint8_t type = e->response_type & 0x7Fu;
    if (type == XCB_GE_GENERIC) {
        const xcb_ge_generic_event_t *g = (const void *)e;
        if (g->extension == x.xinput) pointer_event(g);
        else if (g->extension == x.present && g->event_type == XCB_PRESENT_COMPLETE_NOTIFY) shown((const void *)g);
        return;
    }
    if (x.xkb_event && type == x.xkb_event) { keyboard_event(e); return; }
    switch (type) {
        case XCB_KEY_PRESS: {
            const xcb_key_press_event_t *k = (const void *)e;
            Window *w = window_of(k->event);
            x.time = k->time;
            if (w) keys_press(w, k->detail);
            return;
        }
        case XCB_KEY_RELEASE: {
            const xcb_key_release_event_t *k = (const void *)e;
            Window *w = window_of(k->event);
            x.time = k->time;
            if (w) keys_release(w, k->detail);
            return;
        }
        case XCB_FOCUS_IN: case XCB_FOCUS_OUT: {
            const xcb_focus_in_event_t *f = (const void *)e;
            Window *w = window_of(f->event);
            // A grab, as for a shortcut of the desktop, takes the keyboard for a moment only.
            if (!w || f->mode == XCB_NOTIFY_MODE_GRAB || f->mode == XCB_NOTIFY_MODE_UNGRAB || f->detail == XCB_NOTIFY_DETAIL_POINTER) return;
            if (type == XCB_FOCUS_OUT) keys_drop();
            x.keyed = type == XCB_FOCUS_IN ? w : NULL;
            window_focus(w, type == XCB_FOCUS_IN ? WINDOW_FOCUSED : WINDOW_BLURRED);
            return;
        }
        case XCB_CONFIGURE_NOTIFY: {
            const xcb_configure_notify_event_t *c = (const void *)e;
            Window *w = window_of(c->window);
            if (w) configured(w, c);
            return;
        }
        case XCB_EXPOSE: {
            Window *w = window_of(((const xcb_expose_event_t *)e)->window);
            if (w && !((const xcb_expose_event_t *)e)->count) window_repaint(w);
            return;
        }
        case XCB_PROPERTY_NOTIFY: {
            const xcb_property_notify_event_t *p = (const void *)e;
            Window *w = window_of(p->window);
            x.time = p->time;
            if (w && p->atom == ATOM(_NET_WM_STATE)) state_changed(w);
            else if (p->window == x.screen->root && p->atom == ATOM(RESOURCE_MANAGER)) {
                x.scale = read_scale();
                (void)ui_host_table_for_each(&g_windows, scale_each, NULL);
            } else if (p->state == XCB_PROPERTY_DELETE) sent_piece(p->window, p->atom);
            return;
        }
        case XCB_CLIENT_MESSAGE: {
            Window *w = window_of(((const xcb_client_message_event_t *)e)->window);
            if (w) message(w, (const void *)e);
            return;
        }
        case XCB_SELECTION_REQUEST: asked((const void *)e); return;
        case XCB_SELECTION_CLEAR:
            if (((const xcb_selection_clear_event_t *)e)->selection == ATOM(CLIPBOARD)) {
                free(x.own.text);
                x.own = (typeof(x.own)){ 0 };
            }
            return;
        default: return;
    }
}

// ---- The connection

// As large as every other app of the desktop: it says how many dots an inch has, and 96 stand for 1.
static float read_scale(void) {
    float dpi = 96.0f;
    xcb_get_property_reply_t *p = property(x.screen->root, ATOM(RESOURCE_MANAGER), XCB_ATOM_STRING, 16384u);
    const size_t len = p ? (size_t)xcb_get_property_value_length(p) : 0u;
    char *all = len ? strndup(xcb_get_property_value(p), len) : NULL;
    const char *at = all ? strstr(all, "Xft.dpi:") : NULL;
    if (at) dpi = strtof(at + 8, NULL);
    free(all);
    free(p);
    return dpi >= 72.0f && dpi <= 768.0f ? dpi / 96.0f : 1.0f;
}
static void find_visual(void) {
    x.visual = x.screen->root_visual;
    x.depth = x.screen->root_depth;
    if (x.blends == LOOKS_SOLID) return;
    for (xcb_depth_iterator_t d = xcb_screen_allowed_depths_iterator(x.screen); d.rem; xcb_depth_next(&d)) {
        if (d.data->depth != 32u) continue;
        for (xcb_visualtype_iterator_t v = xcb_depth_visuals_iterator(d.data); v.rem; xcb_visualtype_next(&v)) {
            if (v.data->_class != XCB_VISUAL_CLASS_TRUE_COLOR || v.data->red_mask != 0xFF0000u) continue;
            x.visual = v.data->visual_id;
            x.depth = 32u;
            return;
        }
    }
    x.blends = LOOKS_SOLID;
}
static uint8_t opcode(xcb_extension_t *of) {
    const xcb_query_extension_reply_t *r = xcb_get_extension_data(x.c, of);
    return r && r->present ? r->major_opcode : 0u;
}
static bool supports(xcb_atom_t what) {
    xcb_get_property_reply_t *p = property(x.screen->root, ATOM(_NET_SUPPORTED), XCB_ATOM_ATOM, 1024u);
    const xcb_atom_t *all = p ? xcb_get_property_value(p) : NULL;
    bool has = false;
    for (int i = 0, n = p ? xcb_get_property_value_length(p) / 4 : 0; i < n; i++) has |= all[i] == what;
    free(p);
    return has;
}
static bool open_extensions(void) {
    x.xinput = opcode(&xcb_input_id);
    x.present = opcode(&xcb_present_id);
    if (!x.xinput || !x.present || !opcode(&xcb_sync_id) || !opcode(&xcb_randr_id)) return false;
    xcb_input_xi_query_version_reply_t *i = xcb_input_xi_query_version_reply(x.c, xcb_input_xi_query_version(x.c, 2u, 3u), NULL);
    xcb_present_query_version_reply_t *p = xcb_present_query_version_reply(x.c, xcb_present_query_version(x.c, 1u, 2u), NULL);
    xcb_sync_initialize_reply_t *s = xcb_sync_initialize_reply(x.c, xcb_sync_initialize(x.c, 3u, 1u), NULL);
    xcb_randr_query_version_reply_t *r = xcb_randr_query_version_reply(x.c, xcb_randr_query_version(x.c, 1u, 5u), NULL);
    const bool good = i && p && s && r && i->major_version >= 2u;
    free(i);
    free(p);
    free(s);
    free(r);
    return good;
}

// Xlib would end the app, as when a driver asks for a window that just closed.
static int goes_on(Display *display, XErrorEvent *error) { (void)display; (void)error; return 0; }

const Desktop *x11_connect(void) {
    if (x.c) return &x11_desktop;
    int number = 0;
    if (!getenv("DISPLAY")) return NULL;
    x.c = xcb_connect(NULL, &number);
    (void)XInitThreads();
    x.drawing = XOpenDisplay(NULL);
    if (xcb_connection_has_error(x.c) || !x.drawing || !open_extensions()) {
        xcb_disconnect(x.c);
        if (x.drawing) (void)XCloseDisplay(x.drawing);
        memset(&x, 0, sizeof x);
        return NULL;
    }
    (void)XSetErrorHandler(goes_on);
    xcb_screen_iterator_t screens = xcb_setup_roots_iterator(xcb_get_setup(x.c));
    while (number-- > 0 && screens.rem > 1) xcb_screen_next(&screens);
    x.screen = screens.data;
    xcb_intern_atom_cookie_t asks[X_COUNT];
    for (uint32_t i = 0; i < X_COUNT; i++) asks[i] = xcb_intern_atom(x.c, 0, (uint16_t)strlen(atom_names[i]), atom_names[i]);
    for (uint32_t i = 0; i < X_COUNT; i++) {
        xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(x.c, asks[i], NULL);
        if (r) x.atoms[i] = r->atom;
        free(r);
    }
    xcb_get_selection_owner_reply_t *mixes = xcb_get_selection_owner_reply(x.c, xcb_get_selection_owner(x.c, ATOM(_NET_WM_CM_S0)), NULL);
    x.blends = mixes && mixes->owner != XCB_WINDOW_NONE ? LOOKS_THROUGH : LOOKS_SOLID;
    free(mixes);
    x.frames = supports(ATOM(_GTK_FRAME_EXTENTS)) ? FRAMES_GTK : FRAMES_ALL_OURS;
    find_visual();
    x.scale = read_scale();
    xcb_change_window_attributes(x.c, x.screen->root, XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_PROPERTY_CHANGE });
    x.helper = xcb_generate_id(x.c);
    xcb_create_window(x.c, XCB_COPY_FROM_PARENT, x.helper, x.screen->root, -1, -1, 1, 1, 0, XCB_WINDOW_CLASS_INPUT_ONLY, XCB_COPY_FROM_PARENT,
        XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_PROPERTY_CHANGE });
    const struct { xcb_input_event_mask_t head; uint32_t mask; } devices = { { XCB_INPUT_DEVICE_ALL, 1u }, XCB_INPUT_XI_EVENT_MASK_HIERARCHY };
    xcb_input_xi_select_events(x.c, x.screen->root, 1u, &devices.head);
    read_pointers();
    open_keyboard();
    if (xcb_cursor_context_new(x.c, x.screen, &x.cursors) < 0) x.cursors = NULL;
    xcb_flush(x.c);
    return &x11_desktop;
}

static struct pollfd x11_sleeps(void) {
    xcb_generic_event_t *e;
    while ((e = xcb_poll_for_event(x.c))) {
        handle(e);
        free(e);
    }
    xcb_flush(x.c);
    if (xcb_connection_has_error(x.c)) desktop_lost(&x11_desktop);
    return (struct pollfd){ .fd = xcb_get_file_descriptor(x.c), .events = POLLIN };
}
static void x11_slept(short happened) { if (happened) (void)x11_sleeps(); }

const Desktop x11_desktop = {
    .open = x11_open, .close = x11_close, .show = x11_show, .rename = x11_rename, .limit = x11_limit, .point = x11_point, .move = x11_move, .pull = x11_pull,
    .menu = x11_menu, .fill = x11_fill, .minimize = x11_minimize, .raise = x11_raise, .foreign = x11_foreign, .frame = x11_frame, .no_frame = x11_no_frame, .caret = x11_caret, .display = x11_display, .refresh_hz = x11_refresh_hz,
    .read = x11_read, .write = x11_write, .sleeps = x11_sleeps, .slept = x11_slept,
};
