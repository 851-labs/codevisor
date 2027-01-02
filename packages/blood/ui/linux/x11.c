// Windows on X11. The app has one connection for all of them, and the renderer another: a driver reads from its own in
// threads of its own, and would take events away from a thread that sleeps until one comes.
#define _GNU_SOURCE
#include "x11.h"
#include "ibus.h"
#define Window XWindow // Ours has the same name.
#include <X11/Xlib.h>
#undef Window
#include <xcb/shape.h>
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <xcb/xfixes.h>
#include <xcb/present.h>
#include <xcb/randr.h>
#define explicit explicit_ // The header has a field with the name of a keyword of C++.
#include <xcb/xkb.h>
#undef explicit
#include <xkbcommon/xkbcommon-x11.h>

#define NOTCH 24.0f // What one step of a wheel scrolls, in points.
// What one step is under fingers: a driver divides the way they went by this, and Wayland says it as it is.
#define FINGER_STEP 15.0f

struct X11 x11;
#define NAME(atom) #atom,
static const char *const atom_names[X_COUNT] = {
    ATOMS(NAME) "Rel Vert Scroll", "Rel Horiz Scroll", "libinput Tapping Enabled",
};
#undef NAME

static Native *native_of(const Window *w) { return w->native; }
typedef struct { xcb_window_t id; Window *found; } Wanted;
static bool has_id(void *window, void *wanted) {
    Window *w = window;
    Wanted *want = wanted;
    if (w->desktop != &x11_desktop || !w->native || native_of(w)->id != want->id) return false;
    want->found = w;
    return true;
}
Window *x11_window(xcb_window_t id) {
    Wanted want = { .id = id };
    (void)ui_host_table_for_each(&g_windows, has_id, &want);
    return want.found;
}

void x11_set(xcb_window_t on, xcb_atom_t name, xcb_atom_t type, uint8_t bits, const void *data, uint32_t count) {
    xcb_change_property(x11.c, XCB_PROP_MODE_REPLACE, on, name, type, bits, count, data);
}
// The caller frees it.
xcb_get_property_reply_t *x11_property(xcb_window_t of, xcb_atom_t name, xcb_atom_t type, uint32_t words) {
    return xcb_get_property_reply(x11.c, xcb_get_property(x11.c, 0, of, name, type, 0u, words), NULL);
}
static void tell_root(xcb_window_t window, xcb_atom_t type, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e) {
    const xcb_client_message_event_t m = { .response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = window, .type = type, .data.data32 = { a, b, c, d, e } };
    xcb_send_event(x11.c, 0, x11.screen->root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, (const char *)&m);
}

// What the desktop gave us for a start is used up, so it need not show any longer that the app starts.
static void start_is_over(const char *token) {
    char text[1024] = "remove: ID=\"";
    size_t n = strlen(text);
    for (; *token && n < sizeof text - 4u; token++) {
        if (*token == '"' || *token == '\\') text[n++] = '\\';
        text[n++] = *token;
    }
    text[n++] = '"';
    text[n++] = 0;
    for (size_t at = 0; at < n; at += sizeof(xcb_client_message_data_t)) {
        xcb_client_message_event_t m = { .response_type = XCB_CLIENT_MESSAGE, .format = 8, .window = x11.helper, .type = at ? ATOM(_NET_STARTUP_INFO) : ATOM(_NET_STARTUP_INFO_BEGIN) };
        memcpy(m.data.data8, text + at, n - at < sizeof m.data ? n - at : sizeof m.data);
        xcb_send_event(x11.c, 0, x11.screen->root, XCB_EVENT_MASK_PROPERTY_CHANGE, (const char *)&m);
    }
}

// The clock of the server as it is now, for what the person did in another window than ours.
static uint32_t server_time(void) {
    xcb_sync_list_system_counters_reply_t *all = xcb_sync_list_system_counters_reply(x11.c, xcb_sync_list_system_counters(x11.c), NULL);
    uint32_t time = x11.time;
    for (xcb_sync_systemcounter_iterator_t at = all ? xcb_sync_list_system_counters_counters_iterator(all) : (xcb_sync_systemcounter_iterator_t){ 0 }; at.rem; xcb_sync_systemcounter_next(&at)) {
        static const char name[] = "SERVERTIME";
        if (xcb_sync_systemcounter_name_length(at.data) != sizeof name - 1u || memcmp(xcb_sync_systemcounter_name(at.data), name, sizeof name - 1u)) continue;
        xcb_sync_query_counter_reply_t *now = xcb_sync_query_counter_reply(x11.c, xcb_sync_query_counter(x11.c, at.data->counter), NULL);
        if (now) time = now->counter_value.lo;
        free(now);
        break;
    }
    free(all);
    return time;
}

// ---- Windows

int32_t x11_margin(const Window *w) { return (int32_t)lroundf(frame_margin(w) * w->scale); }
static int32_t width_px(const Window *w) { return (int32_t)lroundf((float)w->w_16 * w->scale * window_zoom(w) / 16.0f) + 2 * x11_margin(w); }
static int32_t height_px(const Window *w) { return (int32_t)lroundf((float)w->h_16 * w->scale * window_zoom(w) / 16.0f) + 2 * x11_margin(w); }

static void set_extents(const Window *w) {
    const uint32_t m = (uint32_t)x11_margin(w), around[4] = { m, m, m, m };
    x11_set(native_of(w)->id, ATOM(_GTK_FRAME_EXTENTS), XCB_ATOM_CARDINAL, 32, around, 4u);
}
void x11_least(const Window *w, int32_t *width, int32_t *height) {
    const float scale = w->scale * window_zoom(w);
    *width = (int32_t)ceilf(w->min_w * scale) + 2 * x11_margin(w);
    *height = (int32_t)ceilf(w->min_h * scale) + 2 * x11_margin(w);
}
static void x11_limit(Window *w) {
    // WM_NORMAL_HINTS: flags, 4 that nobody reads any more, and the smallest size.
    int32_t width, height;
    x11_least(w, &width, &height);
    uint32_t hints[18] = { [0] = 1u << 4, [5] = (uint32_t)width, [6] = (uint32_t)height };
    if (w->role == WINDOW_PANEL) {
        hints[0] |= 1u | (1u << 5); // User position, fixed size.
        hints[7] = hints[5];
        hints[8] = hints[6];
    }
    x11_set(native_of(w)->id, XCB_ATOM_WM_NORMAL_HINTS, XCB_ATOM_WM_SIZE_HINTS, 32, hints, 18u);
}
static void x11_rename(Window *w) {
    const char *title = w->title ? w->title : "";
    const uint32_t len = (uint32_t)strlen(title);
    x11_set(native_of(w)->id, ATOM(_NET_WM_NAME), ATOM(UTF8_STRING), 8, title, len);
    x11_set(native_of(w)->id, ATOM(_NET_WM_ICON_NAME), ATOM(UTF8_STRING), 8, title, len);
    x11_set(native_of(w)->id, XCB_ATOM_WM_NAME, ATOM(UTF8_STRING), 8, title, len);
    xcb_flush(x11.c);
}

static bool x11_open(Window *w, UiSurface *surface) {
    Native *n = calloc(1, sizeof *n);
    if (!n) return false;
    w->native = n;
    w->scale = x11.scale;
    w->lacks = x11.blends == LOOKS_THROUGH && x11.frames == FRAMES_GTK ? 0u : LACKS_SHADOW;
    // With no alpha channel the shape mask clips the outside. Blend edge pixels over the content color.
    if (w->in_parts && x11.depth != 32) w->backdrop = BACKDROP_CONTENT;
    n->id = xcb_generate_id(x11.c);
    n->width_px = width_px(w);
    n->height_px = height_px(w);
    const xcb_colormap_t colors = xcb_generate_id(x11.c);
    xcb_create_colormap(x11.c, XCB_COLORMAP_ALLOC_NONE, colors, x11.screen->root, x11.visual);
    const uint32_t values[] = {
        0u, XCB_GRAVITY_NORTH_WEST,
        XCB_EVENT_MASK_STRUCTURE_NOTIFY | XCB_EVENT_MASK_PROPERTY_CHANGE | XCB_EVENT_MASK_FOCUS_CHANGE | XCB_EVENT_MASK_KEY_PRESS | XCB_EVENT_MASK_KEY_RELEASE | XCB_EVENT_MASK_EXPOSURE,
        colors,
    };
    xcb_create_window(x11.c, x11.depth, n->id, x11.screen->root, 0, 0, (uint16_t)n->width_px, (uint16_t)n->height_px, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, x11.visual,
        XCB_CW_BORDER_PIXEL | XCB_CW_BIT_GRAVITY | XCB_CW_EVENT_MASK | XCB_CW_COLORMAP, values);
    xcb_free_colormap(x11.c, colors);

    const struct { xcb_input_event_mask_t head; uint32_t mask; } input = {
        { XCB_INPUT_DEVICE_ALL_MASTER, 1u },
        XCB_INPUT_XI_EVENT_MASK_BUTTON_PRESS | XCB_INPUT_XI_EVENT_MASK_BUTTON_RELEASE | XCB_INPUT_XI_EVENT_MASK_MOTION | XCB_INPUT_XI_EVENT_MASK_ENTER
            | XCB_INPUT_XI_EVENT_MASK_LEAVE | XCB_INPUT_XI_EVENT_MASK_DEVICE_CHANGED | x11.finger_events,
    };
    xcb_input_xi_select_events(x11.c, n->id, 1u, &input.head);
    n->present = xcb_generate_id(x11.c);
    xcb_present_select_input(x11.c, n->present, n->id, XCB_PRESENT_EVENT_MASK_COMPLETE_NOTIFY);
    n->counter = xcb_generate_id(x11.c);
    xcb_sync_create_counter(x11.c, n->counter, (xcb_sync_int64_t){ 0 });

    const xcb_atom_t protocols[] = { ATOM(WM_DELETE_WINDOW), ATOM(_NET_WM_PING), ATOM(_NET_WM_SYNC_REQUEST) };
    x11_set(n->id, ATOM(WM_PROTOCOLS), XCB_ATOM_ATOM, 32, protocols, 3u);
    x11_set(n->id, ATOM(_NET_WM_SYNC_REQUEST_COUNTER), XCB_ATOM_CARDINAL, 32, &n->counter, 1u);
    const uint32_t pid = (uint32_t)getpid(), plain[5] = { 2u, 0u, 0u, 0u, 0u }; // No decorations.
    char machine[256] = { 0 };
    (void)gethostname(machine, sizeof machine - 1u);
    x11_set(n->id, ATOM(_NET_WM_PID), XCB_ATOM_CARDINAL, 32, &pid, 1u);
    x11_set(n->id, ATOM(WM_CLIENT_MACHINE), XCB_ATOM_STRING, 8, machine, (uint32_t)strlen(machine));
    x11_set(n->id, ATOM(_MOTIF_WM_HINTS), ATOM(_MOTIF_WM_HINTS), 32, plain, 5u);
    x11_set(n->id, ATOM(_NET_WM_WINDOW_TYPE), XCB_ATOM_ATOM, 32, &ATOM(_NET_WM_WINDOW_TYPE_NORMAL), 1u);
    x11_set(n->id, ATOM(XdndAware), XCB_ATOM_ATOM, 32, &(uint32_t){ 5u }, 1u); // The version of the protocol for drags.
    static const char class[] = APP_ID "\0" APP_ID;
    x11_set(n->id, XCB_ATOM_WM_CLASS, XCB_ATOM_STRING, 8, class, sizeof class);
    set_extents(w);
    x11_limit(w);
    // The renderer asks from another connection, and has to find it there.
    free(xcb_get_input_focus_reply(x11.c, xcb_get_input_focus(x11.c), NULL));
    *surface = (UiSurface){ .kind = UI_X11, .x11 = { x11.drawing, n->id } };
    return true;
}
static void x11_close(Window *w) {
    Native *n = native_of(w);
    if (x11.keyed == w) x11.keyed = NULL;
    x11_drags_forget(w);
    x11_fingers_forget(w);
    w->native = NULL;
    x11_leave_boards();
    xcb_sync_destroy_counter(x11.c, n->counter);
    xcb_destroy_window(x11.c, n->id);
    xcb_flush(x11.c);
    free(n);
}

// Keep the shadows out of the hit area. Without compositing, clip the window itself too.
static void x11_shape(Window *w) {
    Native *n = native_of(w);
    const float scale = w->scale * window_zoom(w);
    size_t count = 0;
    for (uint32_t i = 0; i < w->part_n; i++) count += (size_t)fmaxf(0.0f, ceilf(w->parts[i].h * scale));
    xcb_rectangle_t *rows = count > 0u && count <= INT16_MAX ? calloc(count, sizeof *rows) : NULL;
    if (!rows) return;
    uint32_t used = 0;
    for (uint32_t i = 0; i < w->part_n; i++) {
        const PanelPart *part = &w->parts[i];
        const int left = (int)lroundf(part->x * scale), top = (int)lroundf(part->y * scale);
        const int width = (int)lroundf(part->w * scale), height = (int)floorf(part->h * scale);
        const float r = fminf(part->radius * scale, (float)(width < height ? width : height) / 2.0f);
        for (int y = 0; y < height; y++) {
            const float middle = (float)y + 0.5f;
            const float dy = fmaxf(0.0f, fmaxf(r - middle, middle - ((float)height - r)));
            const int edge = (int)lroundf(r - sqrtf(fmaxf(0.0f, r * r - dy * dy)));
            if (width > 2 * edge) rows[used++] = (xcb_rectangle_t){ (int16_t)(left + edge), (int16_t)(top + y), (uint16_t)(width - 2 * edge), 1u };
        }
    }
    const uint8_t kind = x11.depth == 32 && x11.blends == LOOKS_THROUGH ? XCB_SHAPE_SK_INPUT : XCB_SHAPE_SK_BOUNDING;
    xcb_shape_rectangles(x11.c, XCB_SHAPE_SO_SET, kind, XCB_CLIP_ORDERING_UNSORTED, n->id, 0, 0, used, rows);
    xcb_flush(x11.c);
    free(rows);
}

static void fit_window(Window *w) {
    Native *n = native_of(w);
    if (w->fill != FILLS_NOTHING || (width_px(w) == n->width_px && height_px(w) == n->height_px)) return;
    n->width_px = width_px(w);
    n->height_px = height_px(w);
    const uint32_t size[] = { (uint32_t)n->width_px, (uint32_t)n->height_px };
    xcb_configure_window(x11.c, n->id, XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, size);
}

static void write_state(const Window *w) {
    xcb_atom_t state[3];
    uint32_t count = 0u;
    if (w->role == WINDOW_PANEL) state[count++] = ATOM(_NET_WM_STATE_ABOVE);
    if (w->fill == FILLS_SCREEN) state[count++] = ATOM(_NET_WM_STATE_FULLSCREEN);
    if (w->fill == FILLS_WORKSPACE) {
        state[count++] = ATOM(_NET_WM_STATE_MAXIMIZED_HORZ);
        state[count++] = ATOM(_NET_WM_STATE_MAXIMIZED_VERT);
    }
    x11_set(native_of(w)->id, ATOM(_NET_WM_STATE), XCB_ATOM_ATOM, 32, state, count);
}
static bool x11_display(Window *w, bool at_pointer, DisplayMetrics *out);
static void place_panel(Window *w) {
    Native *n = native_of(w);
    const int margin = x11_margin(w);
    const bool saved = w->panel_origin.saved;
    if (saved) {
        n->x = (int)lroundf(fminf(32767, fmaxf(-32768, w->panel_origin.x * w->scale))) - margin;
        n->y = (int)lroundf(fminf(32767, fmaxf(-32768, w->panel_origin.y * w->scale))) - margin;
    }
    // Fall back to an attached monitor when the old one is gone.
    DisplayMetrics display;
    if (!x11_display(w, !saved, &display)) return;
    const float left = display.visible[0] * w->scale - margin;
    const float top = display.visible[1] * w->scale - margin;
    const float right = left + display.visible[2] * w->scale - n->width_px + 2 * margin;
    const float bottom = top + display.visible[3] * w->scale - n->height_px + 2 * margin;
    n->x = (int)lroundf(fmaxf(left, fminf(right, saved ? n->x : (left + right) / 2)));
    n->y = (int)lroundf(fmaxf(top, fminf(bottom, saved ? n->y : bottom - 64 * w->scale)));
    const uint32_t pos[] = { (uint32_t)n->x, (uint32_t)n->y };
    xcb_configure_window(x11.c, n->id, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y, pos);
}
static void x11_show(Window *w) {
    Native *n = native_of(w);
    if (w->shown == WINDOW_HIDDEN) {
        xcb_unmap_window(x11.c, n->id);
        xcb_flush(x11.c);
        return;
    }
    fit_window(w);
    if (w->role == WINDOW_PANEL) place_panel(w);
    if (w->in_parts) x11_shape(w);
    write_state(w);
    // Whoever started the app passed on the right to come to the front.
    const char *token = getenv("DESKTOP_STARTUP_ID");
    if (token) {
        x11_set(n->id, ATOM(_NET_STARTUP_ID), ATOM(UTF8_STRING), 8, token, (uint32_t)strlen(token));
    }
    xcb_map_window(x11.c, n->id);
    if (token) start_is_over(token);
    unsetenv("DESKTOP_STARTUP_ID");
    xcb_flush(x11.c);
}

static void x11_frame(Window *w) {
    Native *n = native_of(w);
    fit_window(w);
    // The next refresh of the screen that shows the window.
    if (n->seen == SEEN_BY_PERSON) xcb_present_notify_msc(x11.c, n->id, ++n->frame_serial, 0u, 1u, 0u);
    xcb_flush(x11.c);
}
static void x11_no_frame(Window *w) { native_of(w)->frame_serial++; }

static void ask_state(const Window *w, uint32_t add, xcb_atom_t a, xcb_atom_t b) { tell_root(native_of(w)->id, ATOM(_NET_WM_STATE), add, a, b, 1u, 0u); }
static void x11_fill(Window *w, WindowFill fill) {
    const bool full = w->fill == FILLS_SCREEN;
    if (fill == FILLS_SCREEN || full) ask_state(w, fill == FILLS_SCREEN, ATOM(_NET_WM_STATE_FULLSCREEN), XCB_ATOM_NONE);
    else ask_state(w, fill == FILLS_WORKSPACE, ATOM(_NET_WM_STATE_MAXIMIZED_HORZ), ATOM(_NET_WM_STATE_MAXIMIZED_VERT));
    xcb_flush(x11.c);
}
static bool x11_beep(void) { xcb_bell(x11.c, 0); xcb_flush(x11.c); return true; }
static void x11_minimize(Window *w) {
    tell_root(native_of(w)->id, ATOM(WM_CHANGE_STATE), 3u, 0u, 0u, 0u, 0u); // IconicState
    xcb_flush(x11.c);
}

static void x11_raise(Window *w, const char *token) {
    Native *n = native_of(w);
    const char *when = strstr(token, "_TIME");
    if (*token) x11_set(n->id, ATOM(_NET_STARTUP_ID), ATOM(UTF8_STRING), 8, token, (uint32_t)strlen(token));
    tell_root(n->id, ATOM(_NET_ACTIVE_WINDOW), 1u, when ? (uint32_t)strtoul(when + strlen("_TIME"), NULL, 10) : server_time(), 0u, 0u, 0u);
    if (*token) start_is_over(token);
    xcb_flush(x11.c);
}
// Window managers only look at the time in it: that of the last thing the person did.
static void x11_lets_start(Window *w) {
    static uint32_t count;
    char token[96];
    (void)w;
    (void)snprintf(token, sizeof token, "codevisor-%d-%u_TIME%u", (int)getpid(), ++count, x11.time);
    outside_token(token);
}
static const char *x11_foreign(Window *w) {
    static char name[24];
    (void)snprintf(name, sizeof name, "x11:%x", native_of(w)->id);
    return name;
}

// The window manager can only take the pointer once we let go of it.
static void let_go(void) { xcb_input_xi_ungrab_device(x11.c, x11.press_time, x11.master); }
static void hand_over(const Window *w, uint32_t what) {
    let_go();
    tell_root(native_of(w)->id, ATOM(_NET_WM_MOVERESIZE), (uint32_t)x11.root_x, (uint32_t)x11.root_y, what, x11.press_button, 1u);
    xcb_flush(x11.c);
}
static void x11_move(Window *w) { if (!x11_finger_takes(w, EDGE_NONE)) hand_over(w, 8u); }
static void x11_pull(Window *w, WindowEdge edge) {
    // Clockwise from the top left.
    static const uint32_t ways[] = {
        [EDGE_TOP | EDGE_LEFT] = 0u, [EDGE_TOP] = 1u, [EDGE_TOP | EDGE_RIGHT] = 2u, [EDGE_RIGHT] = 3u,
        [EDGE_BOTTOM | EDGE_RIGHT] = 4u, [EDGE_BOTTOM] = 5u, [EDGE_BOTTOM | EDGE_LEFT] = 6u, [EDGE_LEFT] = 7u,
    };
    if (!x11_finger_takes(w, edge)) hand_over(w, ways[edge]);
}
static void x11_menu(Window *w, float left, float top) {
    (void)left; (void)top;
    let_go();
    tell_root(native_of(w)->id, ATOM(_GTK_SHOW_WINDOW_MENU), x11.master, (uint32_t)x11.root_x, (uint32_t)x11.root_y, 0u, 0u);
    xcb_flush(x11.c);
}

static void x11_point(Window *w, uint32_t cursor) {
    static const char *const names[CURSOR_COUNT][3] = {
        [UI_CURSOR_DEFAULT] = { "default", "left_ptr" }, [UI_CURSOR_POINTER] = { "pointer", "hand2", "hand1" }, [UI_CURSOR_TEXT] = { "text", "xterm" },
        [UI_CURSOR_RESIZE_EW] = { "ew-resize", "sb_h_double_arrow" }, [UI_CURSOR_RESIZE_NS] = { "ns-resize", "sb_v_double_arrow" },
        [UI_CURSOR_RESIZE_LEFT] = { "w-resize", "left_side" }, [UI_CURSOR_RESIZE_RIGHT] = { "e-resize", "right_side" },
        [UI_CURSOR_RESIZE_UP] = { "n-resize", "top_side" }, [UI_CURSOR_RESIZE_DOWN] = { "s-resize", "bottom_side" },
        [CURSOR_NWSE] = { "nwse-resize", "bottom_right_corner" }, [CURSOR_NESW] = { "nesw-resize", "bottom_left_corner" },
        [CURSOR_DROPS_NOT] = { "no-drop", "dnd-none", "crossed_circle" }, [CURSOR_DROPS_COPY] = { "copy", "dnd-copy", "fleur" },
        [CURSOR_DROPS_MOVE] = { "dnd-move", "move", "fleur" }, [CURSOR_DROPS_LINK] = { "alias", "dnd-link", "fleur" },
    };
    if (cursor >= CURSOR_COUNT || !x11.cursors) return;
    for (uint32_t i = 0; !x11.cursor[cursor] && i < 3u && names[cursor][i]; i++) x11.cursor[cursor] = xcb_cursor_load_cursor(x11.cursors, names[cursor][i]);
    xcb_change_window_attributes(x11.c, native_of(w)->id, XCB_CW_CURSOR, &x11.cursor[cursor]);
    xcb_flush(x11.c);
}

static void x11_lies(const Window *w, float *x, float *y, float *point) {
    const float margin = frame_margin(w) * w->scale;
    *x = (float)native_of(w)->x + margin;
    *y = (float)native_of(w)->y + margin;
    *point = w->scale;
}
static float x11_refresh_hz(const Window *w) {
    const Native *n = native_of(w);
    const int32_t at_x = n->x + n->width_px / 2, at_y = n->y + n->height_px / 2;
    xcb_randr_get_screen_resources_current_reply_t *all = xcb_randr_get_screen_resources_current_reply(x11.c, xcb_randr_get_screen_resources_current(x11.c, x11.screen->root), NULL);
    float hz = 0.0f;
    for (int i = 0; all && i < xcb_randr_get_screen_resources_current_crtcs_length(all); i++) {
        xcb_randr_get_crtc_info_reply_t *c = xcb_randr_get_crtc_info_reply(x11.c, xcb_randr_get_crtc_info(x11.c, xcb_randr_get_screen_resources_current_crtcs(all)[i], all->config_timestamp), NULL);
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
// Leaves the part of a screen without panels.
static void leave_panels_out(int32_t room[static 4]) {
    xcb_get_property_reply_t *work = x11_property(x11.screen->root, ATOM(_NET_WORKAREA), XCB_ATOM_CARDINAL, 4u);
    if (work && xcb_get_property_value_length(work) >= 16) {
        const int32_t *a = xcb_get_property_value(work);
        const int32_t left = room[0] > a[0] ? room[0] : a[0], top = room[1] > a[1] ? room[1] : a[1];
        const int32_t right = room[0] + room[2] < a[0] + a[2] ? room[0] + room[2] : a[0] + a[2], bottom = room[1] + room[3] < a[1] + a[3] ? room[1] + room[3] : a[1] + a[3];
        if (right > left && bottom > top) memcpy(room, (int32_t[]){ left, top, right - left, bottom - top }, 4u * sizeof *room);
    }
    free(work);
}
bool x11_fits_a_display(const double frame[static 4]) {
    int32_t room[4] = { 0, 0, x11.screen->width_in_pixels, x11.screen->height_in_pixels };
    xcb_randr_get_monitors_reply_t *all = xcb_randr_get_monitors_reply(x11.c, xcb_randr_get_monitors(x11.c, x11.screen->root, 1), NULL);
    xcb_randr_monitor_info_iterator_t i = all ? xcb_randr_get_monitors_monitors_iterator(all) : (xcb_randr_monitor_info_iterator_t){ 0 };
    bool fits = false;
    // Without a list of them, the whole screen is one.
    do {
        if (i.rem) memcpy(room, (int32_t[]){ i.data->x, i.data->y, i.data->width, i.data->height }, sizeof room);
        leave_panels_out(room);
        fits = true;
        for (int side = 0; side < 2; side++) {
            const double from = (double)room[side] / x11.scale, to = from + (double)room[side + 2] / x11.scale;
            if (frame[side] < from || frame[side] + frame[side + 2] > to) fits = false;
        }
        if (i.rem) xcb_randr_monitor_info_next(&i);
    } while (!fits && i.rem);
    free(all);
    return fits;
}
static bool x11_display(Window *w, bool at_pointer, DisplayMetrics *out) {
    const Native *n = native_of(w);
    int32_t at_x = n->x + n->width_px / 2, at_y = n->y + n->height_px / 2;
    if (at_pointer) {
        xcb_query_pointer_reply_t *p = xcb_query_pointer_reply(x11.c, xcb_query_pointer(x11.c, x11.screen->root), NULL);
        if (p) { at_x = p->root_x; at_y = p->root_y; }
        free(p);
    }
    int32_t screen[4] = { 0, 0, x11.screen->width_in_pixels, x11.screen->height_in_pixels };
    xcb_randr_get_monitors_reply_t *all = xcb_randr_get_monitors_reply(x11.c, xcb_randr_get_monitors(x11.c, x11.screen->root, 1), NULL);
    for (xcb_randr_monitor_info_iterator_t i = all ? xcb_randr_get_monitors_monitors_iterator(all) : (xcb_randr_monitor_info_iterator_t){ 0 }; i.rem; xcb_randr_monitor_info_next(&i)) {
        const xcb_randr_monitor_info_t *m = i.data;
        const bool has = at_x >= m->x && at_y >= m->y && at_x < m->x + m->width && at_y < m->y + m->height;
        if (has || i.rem == (int)all->nMonitors) memcpy(screen, (int32_t[]){ m->x, m->y, m->width, m->height }, sizeof screen);
        if (has) break;
    }
    free(all);
    int32_t room[4];
    memcpy(room, screen, sizeof room);
    leave_panels_out(room);
    *out = (DisplayMetrics){ .scale = w->scale, .flags = UI_DISPLAY_TOP_LEFT_ORIGIN };
    for (int i = 0; i < 4; i++) {
        out->frame[i] = (float)screen[i] / x11.scale;
        out->visible[i] = (float)room[i] / x11.scale;
    }
    return true;
}
static void x11_caret(Window *w, CaretNews news) {
    if (x11.keyed != w) return;
    const Native *n = native_of(w);
    const UiImeCursor at = window_caret(w);
    const float px = window_zoom(w) * w->scale, margin = frame_margin(w) * w->scale;
    ibus_follows(w, news, (const int32_t[]){
        n->x + (int32_t)lroundf(at.x * px + margin), n->y + (int32_t)lroundf(at.y * px + margin),
        (int32_t)fmaxf(1.0f, at.w * px), (int32_t)fmaxf(1.0f, at.h * px),
    });
}

static void state_changed(Window *w) {
    Native *n = native_of(w);
    xcb_get_property_reply_t *p = x11_property(n->id, ATOM(_NET_WM_STATE), XCB_ATOM_ATOM, 64u);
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
        const int32_t m = 2 * x11_margin(&as);
        window_lies(w, (float)(n->width_px - m) / w->scale, (float)(n->height_px - m) / w->scale, fill);
        set_extents(w);
        x11_limit(w);
    }
    if (comes_back) window_seen(w);
}
static void configured(Window *w, const xcb_configure_notify_event_t *e) {
    Native *n = native_of(w);
    if (e->response_type & 0x80) {
        n->x = e->x;
        n->y = e->y;
        if (w->role == WINDOW_PANEL) {
            w->panel_origin.saved = true;
            w->panel_origin.x = (int)lroundf((float)(n->x + x11_margin(w)) / w->scale);
            w->panel_origin.y = (int)lroundf((float)(n->y + x11_margin(w)) / w->scale);
        }
    } else {
        // This one only says where it is in the frame that the window manager may have put around it.
        xcb_translate_coordinates_reply_t *at = xcb_translate_coordinates_reply(x11.c, xcb_translate_coordinates(x11.c, n->id, x11.screen->root, 0, 0), NULL);
        if (at) {
            n->x = at->dst_x;
            n->y = at->dst_y;
        }
        free(at);
    }
    n->width_px = e->width;
    n->height_px = e->height;
    const int32_t m = 2 * x11_margin(w);
    window_lies(w, (float)(e->width - m) / w->scale, (float)(e->height - m) / w->scale, w->fill);
}

// ---- The pointer

static void read_axes(const xcb_input_device_class_t *classes, int count) {
    x11.axis_count = 0u;
    for (; count-- > 0; classes = (const xcb_input_device_class_t *)((const uint32_t *)classes + classes->len)) {
        if (classes->type != XCB_INPUT_DEVICE_CLASS_TYPE_SCROLL || x11.axis_count == sizeof x11.axes / sizeof *x11.axes) continue;
        const xcb_input_scroll_class_t *s = (const xcb_input_scroll_class_t *)classes;
        const double step = s->increment.integral + s->increment.frac / 4294967296.0;
        x11.axes[x11.axis_count++] = (ScrollAxis){ .number = s->number, .way = s->scroll_type == XCB_INPUT_SCROLL_TYPE_VERTICAL ? SCROLLS_DOWN : SCROLLS_RIGHT, .step = step ? step : 1.0 };
    }
}
static bool is_touchscreen(const xcb_input_xi_device_info_t *d) {
    for (xcb_input_device_class_iterator_t i = xcb_input_xi_device_info_classes_iterator(d); i.rem; xcb_input_device_class_next(&i))
        if (i.data->type == XCB_INPUT_DEVICE_CLASS_TYPE_TOUCH && ((const xcb_input_touch_class_t *)i.data)->mode == XCB_INPUT_TOUCH_MODE_DIRECT) return true;
    return false;
}
static void read_pointers(void) {
    x11.pointer_count = 0u;
    bool any_screen = false;
    xcb_input_xi_query_device_reply_t *all = xcb_input_xi_query_device_reply(x11.c, xcb_input_xi_query_device(x11.c, XCB_INPUT_DEVICE_ALL), NULL);
    for (xcb_input_xi_device_info_iterator_t i = all ? xcb_input_xi_query_device_infos_iterator(all) : (xcb_input_xi_device_info_iterator_t){ 0 }; i.rem; xcb_input_xi_device_info_next(&i)) {
        const xcb_input_xi_device_info_t *d = i.data;
        if (d->type == XCB_INPUT_DEVICE_TYPE_MASTER_POINTER && !x11.master) x11.master = d->deviceid;
        if (d->type == XCB_INPUT_DEVICE_TYPE_MASTER_POINTER && d->deviceid == x11.master)
            read_axes(xcb_input_xi_device_info_classes_iterator(d).data, d->num_classes);
        if (d->type != XCB_INPUT_DEVICE_TYPE_SLAVE_POINTER || x11.pointer_count == sizeof x11.pointers / sizeof *x11.pointers) continue;
        // Only a trackpad can be tapped.
        xcb_input_xi_get_property_reply_t *tap = xcb_input_xi_get_property_reply(x11.c,
            xcb_input_xi_get_property(x11.c, d->deviceid, 0u, x11.atoms[X_TAPPING], XCB_ATOM_ANY, 0u, 1u), NULL);
        const bool is_screen = is_touchscreen(d);
        any_screen |= is_screen;
        x11.pointers[x11.pointer_count++] = (Pointer){ d->deviceid, is_screen ? DEVICE_TOUCHSCREEN : tap && tap->type != XCB_ATOM_NONE ? DEVICE_TRACKPAD : DEVICE_MOUSE };
        free(tap);
    }
    free(all);
    touch_is_there(any_screen && x11.finger_events);
}
static typeof(x11.pointers->is) kind_of(xcb_input_device_id_t device) {
    for (uint32_t i = 0; i < x11.pointer_count; i++) if (x11.pointers[i].device == device) return x11.pointers[i].is;
    return DEVICE_MOUSE;
}

float x11_points(const Window *w, float pixel) { return (pixel / w->scale - frame_margin(w)) / window_zoom(w); }
static float app_points(const Window *w, xcb_input_fp1616_t at) { return x11_points(w, (float)at / 65536.0f); }
static void scrolled(Window *w, const xcb_input_motion_event_t *e) {
    const uint32_t *mask = xcb_input_button_press_valuator_mask(e);
    const xcb_input_fp3232_t *value = xcb_input_button_press_axisvalues(e);
    const ScrollSource source = kind_of(e->sourceid) == DEVICE_TRACKPAD ? SCROLL_FINGERS : SCROLL_WHEEL;
    const float step = source == SCROLL_FINGERS ? FINGER_STEP : NOTCH;
    float dx = 0.0f, dy = 0.0f;
    bool any = false;
    for (uint32_t bit = 0, at = 0; bit < e->valuators_len * 32u; bit++) {
        if (!(mask[bit / 32u] >> bit % 32u & 1u)) continue;
        const double now = value[at].integral + value[at].frac / 4294967296.0;
        at++;
        for (uint32_t i = 0; i < x11.axis_count; i++) {
            ScrollAxis *a = &x11.axes[i];
            if (a->number != bit) continue;
            any = true;
            const float by = a->is == LAST_KNOWN ? (float)((now - a->last) / a->step) * step : 0.0f;
            a->last = now;
            a->is = LAST_KNOWN;
            if (a->way == SCROLLS_DOWN) dy -= by; else dx -= by;
        }
    }
    if (!any) return;
    if (dx != 0.0f || dy != 0.0f) input_scroll(w, source, dx / window_zoom(w), dy / window_zoom(w));
    else if (source == SCROLL_FINGERS) input_lift(w);
}
void x11_pressed(xcb_timestamp_t time, uint32_t button, int16_t x, int16_t y) {
    x11.press_time = time;
    x11.press_button = button;
    x11.root_x = x;
    x11.root_y = y;
}
static void pressed(Window *w, const xcb_input_button_press_event_t *e, bool down) {
    const uint32_t buttons[] = { [1] = UI_BUTTON_LEFT, [2] = UI_BUTTON_MIDDLE, [3] = UI_BUTTON_RIGHT };
    input_move(w, app_points(w, e->event_x), app_points(w, e->event_y));
    if (down) x11_pressed(e->time, e->detail, (int16_t)(e->root_x >> 16), (int16_t)(e->root_y >> 16));
    if (e->detail >= 1u && e->detail <= 3u) { input_button(w, buttons[e->detail], down); return; }
    if (down && (e->detail == 8u || e->detail == 9u)) guests_turn(w, e->detail == 9u);
    // A wheel without an axis, as in a virtual machine or over the network, is a button. One with an axis says both.
    if (!down || e->flags & XCB_INPUT_POINTER_EVENT_FLAGS_POINTER_EMULATED || e->detail < 4u || e->detail > 7u) return;
    const float by = (e->detail % 2u ? -NOTCH : NOTCH) / window_zoom(w);
    input_scroll(w, SCROLL_WHEEL, e->detail > 5u ? by : 0.0f, e->detail > 5u ? 0.0f : by);
}
// The pointer jumps to a finger before the window hears of that, but it isn't what the person moves.
static bool is_finger(uint16_t source) { return x11.finger_events && kind_of(source) == DEVICE_TOUCHSCREEN; }
static void forget_axes(void) { for (uint32_t i = 0; i < x11.axis_count; i++) x11.axes[i].is = LAST_UNKNOWN; }

static void pointer_event(const xcb_ge_generic_event_t *g) {
    const xcb_input_button_press_event_t *e = (const void *)g;
    switch (g->event_type) {
        case XCB_INPUT_DEVICE_CHANGED: {
            const xcb_input_device_changed_event_t *d = (const void *)g;
            if (d->deviceid == x11.master) read_axes(xcb_input_device_changed_classes_iterator(d).data, d->num_classes);
            return;
        }
        case XCB_INPUT_HIERARCHY: read_pointers(); return;
        default: break;
    }
    if (x11_fingers_hear(g) || x11_drags_pointer(g)) return;
    Window *w = x11_window(e->event);
    if (!w) return;
    x11.time = e->time;
    switch (g->event_type) {
        case XCB_INPUT_MOTION:
            if (is_finger(e->sourceid)) return;
            input_move(w, app_points(w, e->event_x), app_points(w, e->event_y));
            scrolled(w, (const void *)g);
            return;
        case XCB_INPUT_BUTTON_PRESS: case XCB_INPUT_BUTTON_RELEASE:
            if (!is_finger(e->sourceid)) pressed(w, e, g->event_type == XCB_INPUT_BUTTON_PRESS);
            return;
        case XCB_INPUT_ENTER: case XCB_INPUT_LEAVE: {
            const xcb_input_enter_event_t *at = (const void *)g;
            // Another window may have scrolled on since.
            forget_axes();
            if (is_finger(at->sourceid) || at->mode == XCB_INPUT_NOTIFY_MODE_GRAB || at->mode == XCB_INPUT_NOTIFY_MODE_PASSIVE_GRAB) return;
            if (g->event_type == XCB_INPUT_LEAVE) input_leave(w);
            else input_move(w, app_points(w, at->event_x), app_points(w, at->event_y));
            return;
        }
        default: return;
    }
}

// ---- The keyboard

static void read_keymap(void) {
    x11.keyboard = xkb_x11_get_core_keyboard_device_id(x11.c);
    struct xkb_keymap *map = x11.keyboard < 0 ? NULL : xkb_x11_keymap_new_from_device(keys_context(), x11.c, x11.keyboard, XKB_KEYMAP_COMPILE_NO_FLAGS);
    if (!map) return;
    keys_take_map(map);
    xcb_xkb_get_state_reply_t *s = xcb_xkb_get_state_reply(x11.c, xcb_xkb_get_state(x11.c, XCB_XKB_ID_USE_CORE_KBD), NULL);
    if (s) keys_set_mods(NULL, s->baseMods, s->latchedMods, s->lockedMods, s->group);
    free(s);
    if (x11.keyed) window_push(x11.keyed, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
}
static void open_keyboard(void) {
    if (!xkb_x11_setup_xkb_extension(x11.c, XKB_X11_MIN_MAJOR_XKB_VERSION, XKB_X11_MIN_MINOR_XKB_VERSION, XKB_X11_SETUP_XKB_EXTENSION_NO_FLAGS, NULL, NULL, &x11.xkb_event, NULL)) return;
    const uint16_t events = XCB_XKB_EVENT_TYPE_NEW_KEYBOARD_NOTIFY | XCB_XKB_EVENT_TYPE_MAP_NOTIFY | XCB_XKB_EVENT_TYPE_STATE_NOTIFY;
    const uint16_t parts = XCB_XKB_MAP_PART_KEY_TYPES | XCB_XKB_MAP_PART_KEY_SYMS | XCB_XKB_MAP_PART_MODIFIER_MAP | XCB_XKB_MAP_PART_VIRTUAL_MODS | XCB_XKB_MAP_PART_VIRTUAL_MOD_MAP;
    const uint16_t state = XCB_XKB_STATE_PART_MODIFIER_BASE | XCB_XKB_STATE_PART_MODIFIER_LATCH | XCB_XKB_STATE_PART_MODIFIER_LOCK | XCB_XKB_STATE_PART_GROUP_STATE;
    const uint16_t other = XCB_XKB_NKN_DETAIL_KEYCODES | XCB_XKB_NKN_DETAIL_DEVICE_ID; // Another keyboard, or another layout.
    const xcb_xkb_select_events_details_t details = { .affectState = state, .stateDetails = state, .affectNewKeyboard = other, .newKeyboardDetails = other };
    xcb_xkb_select_events_aux(x11.c, XCB_XKB_ID_USE_CORE_KBD, events, 0u, 0u, parts, parts, &details);
    // A key that is held says so again and again, and here only its last release.
    const uint32_t held = XCB_XKB_PER_CLIENT_FLAG_DETECTABLE_AUTO_REPEAT;
    free(xcb_xkb_per_client_flags_reply(x11.c, xcb_xkb_per_client_flags(x11.c, XCB_XKB_ID_USE_CORE_KBD, held, held, 0u, 0u, 0u), NULL));
    xcb_xkb_get_controls_reply_t *pace = xcb_xkb_get_controls_reply(x11.c, xcb_xkb_get_controls(x11.c, XCB_XKB_ID_USE_CORE_KBD), NULL);
    if (pace) keys_set_repeat(pace->enabledControls & XCB_XKB_BOOL_CTRL_REPEAT_KEYS && pace->repeatInterval ? 1000 / pace->repeatInterval : 0, pace->repeatDelay);
    free(pace);
    read_keymap();
}
static void keyboard_event(const xcb_generic_event_t *g) {
    const xcb_xkb_state_notify_event_t *e = (const void *)g;
    switch (e->xkbType) {
        case XCB_XKB_STATE_NOTIFY:
            keys_set_mods(x11.keyed, e->baseMods, e->latchedMods, e->lockedMods, (uint32_t)e->group);
            x11_drags_keys_changed();
            return;
        case XCB_XKB_NEW_KEYBOARD_NOTIFY: case XCB_XKB_MAP_NOTIFY: read_keymap(); return;
        default: return;
    }
}

// ---- Events

static void message(Window *w, const xcb_client_message_event_t *e) {
    if (e->type != ATOM(WM_PROTOCOLS)) {
        (void)x11_drag_message(w, e);
        return;
    }
    const xcb_atom_t what = e->data.data32[0];
    if (what == ATOM(WM_DELETE_WINDOW)) {
        window_push(w, (HostEvent){ .kind = UI_INBOX_EV_QUIT, .t_ns = host_now() });
    } else if (what == ATOM(_NET_WM_PING)) {
        xcb_client_message_event_t back = *e;
        back.window = x11.screen->root;
        xcb_send_event(x11.c, 0, x11.screen->root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, (const char *)&back);
    } else if (what == ATOM(_NET_WM_SYNC_REQUEST)) {
        native_of(w)->drew = (int64_t)((uint64_t)e->data.data32[3] << 32 | e->data.data32[2]);
    }
}
static void shown(const xcb_present_complete_notify_event_t *e) {
    Window *w = x11_window(e->window);
    if (!w || e->kind != XCB_PRESENT_COMPLETE_KIND_NOTIFY_MSC || e->serial != native_of(w)->frame_serial) return;
    Native *n = native_of(w);
    if (n->drew) xcb_sync_set_counter(x11.c, n->counter, (xcb_sync_int64_t){ .hi = (int32_t)(n->drew >> 32), .lo = (uint32_t)n->drew });
    n->drew = 0;
    window_seen(w);
}
static float read_scale(void);
static bool scale_each(void *window, void *context) {
    (void)context;
    Window *w = window;
    if (w->desktop != &x11_desktop || !w->native || w->scale == x11.scale) return false;
    window_scales(w, x11.scale);
    set_extents(w);
    x11_limit(w);
    fit_window(w);
    return false;
}

void x11_handle(const xcb_generic_event_t *e) {
    const uint8_t type = e->response_type & 0x7Fu;
    if (type == XCB_GE_GENERIC) {
        const xcb_ge_generic_event_t *g = (const void *)e;
        if (g->extension == x11.xinput) pointer_event(g);
        else if (g->extension == x11.present && g->event_type == XCB_PRESENT_COMPLETE_NOTIFY) shown((const void *)g);
        return;
    }
    if (x11.fixes_event && type == x11.fixes_event) {
        const xcb_xfixes_selection_notify_event_t *change = (const void *)e;
        if (change->selection == ATOM(CLIPBOARD) && change->owner != x11.helper) clipboard_changed();
        return;
    }
    if (x11.xkb_event && type == x11.xkb_event) { keyboard_event(e); return; }
    switch (type) {
        case XCB_KEY_PRESS: {
            const xcb_key_press_event_t *k = (const void *)e;
            Window *w = x11_window(k->event);
            x11.time = k->time;
            if (w && !x11_drags_key(k)) keys_press(w, k->detail, false);
            return;
        }
        case XCB_KEY_RELEASE: {
            const xcb_key_release_event_t *k = (const void *)e;
            Window *w = x11_window(k->event);
            x11.time = k->time;
            if (w) keys_release(w, k->detail);
            return;
        }
        case XCB_FOCUS_IN: case XCB_FOCUS_OUT: {
            const xcb_focus_in_event_t *f = (const void *)e;
            Window *w = x11_window(f->event);
            // A grab, as for a shortcut of the desktop, takes the keyboard for a moment only.
            if (!w || f->mode == XCB_NOTIFY_MODE_GRAB || f->mode == XCB_NOTIFY_MODE_UNGRAB || f->detail == XCB_NOTIFY_DETAIL_POINTER) return;
            if (type == XCB_FOCUS_OUT) { keys_drop(); ibus_leaves(w); }
            x11.keyed = type == XCB_FOCUS_IN ? w : NULL;
            if (type == XCB_FOCUS_IN) x11_caret(w, CARET_ANEW);
            window_focus(w, type == XCB_FOCUS_IN ? WINDOW_FOCUSED : WINDOW_BLURRED);
            return;
        }
        case XCB_CONFIGURE_NOTIFY: {
            const xcb_configure_notify_event_t *c = (const void *)e;
            Window *w = x11_window(c->window);
            if (w) configured(w, c);
            return;
        }
        case XCB_EXPOSE: {
            Window *w = x11_window(((const xcb_expose_event_t *)e)->window);
            if (w && !((const xcb_expose_event_t *)e)->count) window_repaint(w);
            return;
        }
        case XCB_PROPERTY_NOTIFY: {
            const xcb_property_notify_event_t *p = (const void *)e;
            Window *w = x11_window(p->window);
            x11.time = p->time;
            if (w && p->atom == ATOM(_NET_WM_STATE)) state_changed(w);
            else if (p->window == x11.screen->root && p->atom == ATOM(RESOURCE_MANAGER)) {
                x11.scale = read_scale();
                (void)ui_host_table_for_each(&g_windows, scale_each, NULL);
            } else if (p->state == XCB_PROPERTY_DELETE) x11_sent(p->window, p->atom);
            return;
        }
        case XCB_CLIENT_MESSAGE: {
            const xcb_client_message_event_t *m = (const void *)e;
            Window *w = x11_window(m->window);
            // Answers about a drag go to the window that owns it.
            if (w) message(w, m);
            else if (m->window == x11.helper) x11_drag_message(NULL, m);
            return;
        }
        case XCB_SELECTION_REQUEST: x11_asked((const void *)e); return;
        case XCB_SELECTION_CLEAR: x11_lost((const void *)e); return;
        case XCB_DESTROY_NOTIFY: x11_drags_gone(((const xcb_destroy_notify_event_t *)e)->window); return;
        default: return;
    }
}

// ---- The connection

// As large as every other app of the desktop: it says how many dots an inch has, and 96 stand for 1.
static float read_scale(void) {
    float dpi = 96.0f;
    xcb_get_property_reply_t *p = x11_property(x11.screen->root, ATOM(RESOURCE_MANAGER), XCB_ATOM_STRING, 16384u);
    const size_t len = p ? (size_t)xcb_get_property_value_length(p) : 0u;
    char *all = len ? strndup(xcb_get_property_value(p), len) : NULL;
    const char *at = all ? strstr(all, "Xft.dpi:") : NULL;
    if (at) dpi = strtof(at + 8, NULL);
    free(all);
    free(p);
    return dpi >= 72.0f && dpi <= 768.0f ? dpi / 96.0f : 1.0f;
}
static void find_visual(void) {
    x11.visual = x11.screen->root_visual;
    x11.depth = x11.screen->root_depth;
    if (x11.blends == LOOKS_SOLID) return;
    for (xcb_depth_iterator_t d = xcb_screen_allowed_depths_iterator(x11.screen); d.rem; xcb_depth_next(&d)) {
        if (d.data->depth != 32u) continue;
        for (xcb_visualtype_iterator_t v = xcb_depth_visuals_iterator(d.data); v.rem; xcb_visualtype_next(&v)) {
            if (v.data->_class != XCB_VISUAL_CLASS_TRUE_COLOR || v.data->red_mask != 0xFF0000u) continue;
            x11.visual = v.data->visual_id;
            x11.depth = 32u;
            return;
        }
    }
    x11.blends = LOOKS_SOLID;
}
static uint8_t opcode(xcb_extension_t *of) {
    const xcb_query_extension_reply_t *r = xcb_get_extension_data(x11.c, of);
    return r && r->present ? r->major_opcode : 0u;
}
static bool supports(xcb_atom_t what) {
    xcb_get_property_reply_t *p = x11_property(x11.screen->root, ATOM(_NET_SUPPORTED), XCB_ATOM_ATOM, 1024u);
    const xcb_atom_t *all = p ? xcb_get_property_value(p) : NULL;
    bool has = false;
    for (int i = 0, n = p ? xcb_get_property_value_length(p) / 4 : 0; i < n; i++) has |= all[i] == what;
    free(p);
    return has;
}
static bool open_extensions(void) {
    x11.xinput = opcode(&xcb_input_id);
    x11.present = opcode(&xcb_present_id);
    if (!x11.xinput || !x11.present || !opcode(&xcb_sync_id) || !opcode(&xcb_randr_id)) return false;
    xcb_input_xi_query_version_reply_t *i = xcb_input_xi_query_version_reply(x11.c, xcb_input_xi_query_version(x11.c, 2u, 3u), NULL);
    xcb_present_query_version_reply_t *p = xcb_present_query_version_reply(x11.c, xcb_present_query_version(x11.c, 1u, 2u), NULL);
    xcb_sync_initialize_reply_t *s = xcb_sync_initialize_reply(x11.c, xcb_sync_initialize(x11.c, 3u, 1u), NULL);
    xcb_randr_query_version_reply_t *r = xcb_randr_query_version_reply(x11.c, xcb_randr_query_version(x11.c, 1u, 5u), NULL);
    const bool good = i && p && s && r && i->major_version >= 2u;
    if (good && (i->major_version > 2u || i->minor_version >= 2u))
        x11.finger_events = XCB_INPUT_XI_EVENT_MASK_TOUCH_BEGIN | XCB_INPUT_XI_EVENT_MASK_TOUCH_UPDATE | XCB_INPUT_XI_EVENT_MASK_TOUCH_END;
    free(i);
    free(p);
    free(s);
    free(r);
    return good;
}

// Xlib would end the app, as when a driver asks for a window that just closed.
static int goes_on(Display *display, XErrorEvent *error) { (void)display; (void)error; return 0; }

const Desktop *x11_connect(void) {
    if (x11.c) return &x11_desktop;
    int number = 0;
    if (!getenv("DISPLAY")) return NULL;
    x11.c = xcb_connect(NULL, &number);
    (void)XInitThreads();
    x11.drawing = XOpenDisplay(NULL);
    if (xcb_connection_has_error(x11.c) || !x11.drawing || !open_extensions()) {
        xcb_disconnect(x11.c);
        if (x11.drawing) (void)XCloseDisplay(x11.drawing);
        memset(&x11, 0, sizeof x11);
        return NULL;
    }
    (void)XSetErrorHandler(goes_on);
    xcb_screen_iterator_t screens = xcb_setup_roots_iterator(xcb_get_setup(x11.c));
    while (number-- > 0 && screens.rem > 1) xcb_screen_next(&screens);
    x11.screen = screens.data;
    xcb_intern_atom_cookie_t asks[X_COUNT];
    for (uint32_t i = 0; i < X_COUNT; i++) asks[i] = xcb_intern_atom(x11.c, 0, (uint16_t)strlen(atom_names[i]), atom_names[i]);
    for (uint32_t i = 0; i < X_COUNT; i++) {
        xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(x11.c, asks[i], NULL);
        if (r) x11.atoms[i] = r->atom;
        free(r);
    }
    xcb_get_selection_owner_reply_t *mixes = xcb_get_selection_owner_reply(x11.c, xcb_get_selection_owner(x11.c, ATOM(_NET_WM_CM_S0)), NULL);
    x11.blends = mixes && mixes->owner != XCB_WINDOW_NONE ? LOOKS_THROUGH : LOOKS_SOLID;
    free(mixes);
    x11.frames = supports(ATOM(_GTK_FRAME_EXTENTS)) ? FRAMES_GTK : FRAMES_ALL_OURS;
    find_visual();
    x11.scale = read_scale();
    xcb_change_window_attributes(x11.c, x11.screen->root, XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_PROPERTY_CHANGE });
    x11.helper = xcb_generate_id(x11.c);
    xcb_create_window(x11.c, XCB_COPY_FROM_PARENT, x11.helper, x11.screen->root, -1, -1, 1, 1, 0, XCB_WINDOW_CLASS_INPUT_ONLY, XCB_COPY_FROM_PARENT,
        XCB_CW_EVENT_MASK, &(uint32_t){ XCB_EVENT_MASK_PROPERTY_CHANGE });
    // A copy can replace the previous one without changing the owner window.
    const xcb_query_extension_reply_t *fixes = xcb_get_extension_data(x11.c, &xcb_xfixes_id);
    if (fixes && fixes->present) {
        xcb_xfixes_query_version_reply_t *version = xcb_xfixes_query_version_reply(x11.c, xcb_xfixes_query_version(x11.c, 1, 0), NULL);
        if (version && version->major_version >= 1u) {
            x11.fixes_event = fixes->first_event + XCB_XFIXES_SELECTION_NOTIFY;
            xcb_xfixes_select_selection_input(x11.c, x11.helper, ATOM(CLIPBOARD), XCB_XFIXES_SELECTION_EVENT_MASK_SET_SELECTION_OWNER);
        }
        free(version);
    }
    const struct { xcb_input_event_mask_t head; uint32_t mask; } devices = { { XCB_INPUT_DEVICE_ALL, 1u }, XCB_INPUT_XI_EVENT_MASK_HIERARCHY };
    xcb_input_xi_select_events(x11.c, x11.screen->root, 1u, &devices.head);
    read_pointers();
    open_keyboard();
    if (xcb_cursor_context_new(x11.c, x11.screen, &x11.cursors) < 0) x11.cursors = NULL;
    xcb_flush(x11.c);
    return &x11_desktop;
}

static struct pollfd x11_sleeps(void) {
    xcb_generic_event_t *e;
    while ((e = x11_next())) {
        x11_handle(e);
        free(e);
    }
    xcb_flush(x11.c);
    if (xcb_connection_has_error(x11.c)) desktop_lost();
    return (struct pollfd){ .fd = xcb_get_file_descriptor(x11.c), .events = POLLIN };
}
static void x11_slept(short happened) { if (happened) (void)x11_sleeps(); }

static bool clipboard_changes(void) { return x11.fixes_event != 0; }
const Desktop x11_desktop = {
    .clipboard_changes = clipboard_changes,
    .open = x11_open, .close = x11_close, .show = x11_show, .rename = x11_rename, .limit = x11_limit, .shape = x11_shape, .point = x11_point, .move = x11_move, .pull = x11_pull,
    .menu = x11_menu, .fill = x11_fill, .minimize = x11_minimize, .beep = x11_beep, .raise = x11_raise, .lets_start = x11_lets_start, .foreign = x11_foreign, .frame = x11_frame, .no_frame = x11_no_frame, .caret = x11_caret, .display = x11_display, .refresh_hz = x11_refresh_hz, .lies = x11_lies,
    .types = x11_types, .read = x11_read, .write = x11_write, .drag = x11_drag, .answer = x11_answer, .sleeps = x11_sleeps, .slept = x11_slept,
};
