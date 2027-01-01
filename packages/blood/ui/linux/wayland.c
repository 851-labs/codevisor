// Windows on Wayland. All of them share one connection, one keyboard and one pointer.
#define _GNU_SOURCE
#include "desktop.h"
#include "protocols/cursor-shape-v1.h"
#include "protocols/fractional-scale-v1.h"
#include "protocols/pointer-gestures-unstable-v1.h"
#include "protocols/text-input-unstable-v3.h"
#include "protocols/viewporter.h"
#include "protocols/xdg-activation-v1.h"
#include "protocols/xdg-decoration-unstable-v1.h"
#include "protocols/xdg-foreign-unstable-v2.h"
#include "protocols/xdg-shell.h"
#include <errno.h>
#include <fcntl.h>
#include <linux/input-event-codes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include <wayland-client.h>
#include <wayland-cursor.h>
#include <xkbcommon/xkbcommon.h>

#define NOTCH 24.0f // What one step of a wheel scrolls, in points.
#define READ_MS 2000

typedef struct Output {
    struct wl_output *output;
    uint32_t name;
    int32_t x, y, width_px, height_px, scale, transform, mhz;
    struct Output *next;
} Output;

typedef struct {
    struct wl_surface *surface;
    struct wp_viewport *viewport;
    struct wp_fractional_scale_v1 *fraction;
    struct wl_callback *seen; // The answer to the last frame, still on its way.
    // While it is shown.
    struct xdg_surface *shell;
    struct xdg_toplevel *top;
    struct zxdg_toplevel_decoration_v1 *decoration;
    struct zxdg_exported_v2 *exported;
    char foreign[160]; // By what name others know the window, once `exported` is there.
    enum { CONFIGURE_NONE, CONFIGURE_ONCE, CONFIGURE_ACKED } configure;
    struct { int32_t width, height; WindowFill fill; } next; // What the next configure brings.
    const Output *output; // Where it was last.
} Native;

// A piece of data that somebody offers, and as what it can be had.
typedef struct Offer {
    struct wl_data_offer *offer;
    char **types;
    uint32_t count;
} Offer;

static struct {
    struct wl_display *display;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct wl_shm *shm;
    struct wl_seat *seat;
    struct wl_keyboard *keyboard;
    struct wl_pointer *pointer;
    struct wl_data_device_manager *data_manager;
    struct wl_data_device *data;
    struct xdg_wm_base *shell;
    struct wp_viewporter *viewporter;
    struct wp_fractional_scale_manager_v1 *fractions;
    struct wp_cursor_shape_manager_v1 *shapes;
    struct wp_cursor_shape_device_v1 *shape;
    struct zxdg_decoration_manager_v1 *decorations;
    struct zwp_text_input_manager_v3 *texts;
    struct zwp_text_input_v3 *text;
    struct zwp_pointer_gestures_v1 *gestures;
    struct zwp_pointer_gesture_pinch_v1 *pinch;
    struct xdg_activation_v1 *activation;
    struct zxdg_exporter_v2 *exporter;
    Output *outputs;
    Window *keyed, *pointed; // The windows with the keyboard and the pointer.
    uint32_t serial, pointer_serial, press_serial; // Of the last thing the person did, of the pointer's arrival, and of a press.
    struct wl_cursor_theme *theme;
    char theme_name[64];
    int theme_size; // In pixels.
    struct wl_surface *cursor;
    struct { float dx, dy; bool moved, stopped, stepped; ScrollSource source; } axis; // What one frame of the pointer brings.
    double pinched; // How far the pinch is, as a factor.
    Offer *offer, *selection; // The one that is being described, and the clipboard.
    struct { struct wl_data_source *source; uint8_t *text; size_t len; } own; // The clipboard while it is ours.
    struct {
        UiImeBuf preedit, commit;
        int32_t begin, end;
        enum { MARKED_NONE, MARKED_NEW } marked;
    } typing; // What one `done` of the input method brings.
    bool texts_open; // It was told that there is a text.
} wl;

static Native *native_of(const Window *w) { return w->native; }
static Window *window_of(struct wl_surface *surface) { return surface ? wl_surface_get_user_data(surface) : NULL; }
static uint32_t older(uint32_t a, uint32_t b) { return a < b ? a : b; }

// ---- Windows

static float scale_without_fractions(const Window *w) {
    const Output *on = native_of(w)->output;
    return on ? (float)on->scale : wl.outputs ? (float)wl.outputs->scale : 1.0f;
}
static void surface_enter(void *window, struct wl_surface *surface, struct wl_output *output) {
    (void)surface;
    Window *w = window;
    for (const Output *o = wl.outputs; o; o = o->next) if (o->output == output) native_of(w)->output = o;
    if (!native_of(w)->fraction) window_scales(w, scale_without_fractions(w));
}
static void surface_leave(void *window, struct wl_surface *surface, struct wl_output *output) { (void)window; (void)surface; (void)output; }
static const struct wl_surface_listener surface_listener = { .enter = surface_enter, .leave = surface_leave };

static void fraction_scale(void *window, struct wp_fractional_scale_v1 *fraction, uint32_t of_120) { (void)fraction; window_scales(window, (float)of_120 / 120.0f); }
static const struct wp_fractional_scale_v1_listener fraction_listener = { .preferred_scale = fraction_scale };

static void shell_ping(void *data, struct xdg_wm_base *shell, uint32_t serial) { (void)data; xdg_wm_base_pong(shell, serial); }
static const struct xdg_wm_base_listener shell_listener = { .ping = shell_ping };

static void top_configure(void *window, struct xdg_toplevel *top, int32_t width, int32_t height, struct wl_array *states) {
    (void)top;
    Native *n = native_of(window);
    WindowFill fill = FILLS_NOTHING;
    const uint32_t *state;
    wl_array_for_each(state, states) {
        WindowFill of = FILLS_NOTHING;
        if (*state == XDG_TOPLEVEL_STATE_FULLSCREEN) of = FILLS_SCREEN;
        else if (*state == XDG_TOPLEVEL_STATE_MAXIMIZED) of = FILLS_WORKSPACE;
        else if (*state >= XDG_TOPLEVEL_STATE_TILED_LEFT && *state <= XDG_TOPLEVEL_STATE_TILED_BOTTOM) of = FILLS_TILE;
        if (of > fill) fill = of;
    }
    n->next = (typeof(n->next)){ width, height, fill };
}
static void top_close(void *window, struct xdg_toplevel *top) { (void)top; window_push(window, (HostEvent){ .kind = UI_INBOX_EV_QUIT, .t_ns = host_now() }); }
static void top_bounds(void *window, struct xdg_toplevel *top, int32_t width, int32_t height) { (void)window; (void)top; (void)width; (void)height; }
static void top_capabilities(void *window, struct xdg_toplevel *top, struct wl_array *all) {
    (void)top;
    Window *w = window;
    w->lacks |= LACKS_MINIMIZE | LACKS_MAXIMIZE;
    const uint32_t *can;
    wl_array_for_each(can, all) {
        if (*can == XDG_TOPLEVEL_WM_CAPABILITIES_MINIMIZE) w->lacks &= ~LACKS_MINIMIZE;
        if (*can == XDG_TOPLEVEL_WM_CAPABILITIES_MAXIMIZE) w->lacks &= ~LACKS_MAXIMIZE;
    }
    window_push(w, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
}
static const struct xdg_toplevel_listener top_listener = {
    .configure = top_configure, .close = top_close, .configure_bounds = top_bounds, .wm_capabilities = top_capabilities,
};

static void shell_configure(void *window, struct xdg_surface *shell, uint32_t serial) {
    Window *w = window;
    Native *n = native_of(w);
    xdg_surface_ack_configure(shell, serial);
    n->configure = CONFIGURE_ACKED;
    const float zoom = window_zoom(w);
    // Without a size it is for us to say.
    window_lies(w, n->next.width > 0 ? (float)n->next.width : (float)w->free_w_16 * zoom / 16.0f, n->next.height > 0 ? (float)n->next.height : (float)w->free_h_16 * zoom / 16.0f, n->next.fill);
}
static const struct xdg_surface_listener xdg_surface_listener_ = { .configure = shell_configure };

static bool wayland_open(Window *w, UiSurface *surface) {
    Native *n = calloc(1, sizeof *n);
    if (!n) return false;
    n->surface = wl_compositor_create_surface(wl.compositor);
    w->native = n;
    w->scale = wl.outputs ? (float)wl.outputs->scale : 1.0f;
    wl_surface_add_listener(n->surface, &surface_listener, w);
    if (wl.viewporter) n->viewport = wp_viewporter_get_viewport(wl.viewporter, n->surface);
    if (wl.viewporter && wl.fractions) {
        n->fraction = wp_fractional_scale_manager_v1_get_fractional_scale(wl.fractions, n->surface);
        wp_fractional_scale_v1_add_listener(n->fraction, &fraction_listener, w);
    }
    *surface = (UiSurface){ .kind = UI_WAYLAND, .wayland = { wl.display, n->surface } };
    return true;
}

static void wayland_rename(Window *w) { if (native_of(w)->top && w->title) xdg_toplevel_set_title(native_of(w)->top, w->title); }
static void wayland_limit(Window *w) {
    if (!native_of(w)->top) return;
    xdg_toplevel_set_min_size(native_of(w)->top, (int32_t)ceilf(w->min_w * window_zoom(w)), (int32_t)ceilf(w->min_h * window_zoom(w)));
}
static void ask_fill(Window *w, WindowFill fill) {
    struct xdg_toplevel *top = native_of(w)->top;
    if (!top) return;
    if (w->fill == FILLS_SCREEN && fill != FILLS_SCREEN) { xdg_toplevel_unset_fullscreen(top); return; }
    switch (fill) {
        case FILLS_SCREEN: xdg_toplevel_set_fullscreen(top, NULL); break;
        case FILLS_WORKSPACE: xdg_toplevel_set_maximized(top); break;
        case FILLS_NOTHING: case FILLS_TILE: xdg_toplevel_unset_maximized(top); break;
    }
}

static void hide(Window *w) {
    Native *n = native_of(w);
    if (!n->shell) return;
    if (n->seen) wl_callback_destroy(n->seen);
    n->seen = NULL;
    if (n->decoration) zxdg_toplevel_decoration_v1_destroy(n->decoration);
    n->decoration = NULL;
    if (n->exported) zxdg_exported_v2_destroy(n->exported);
    n->exported = NULL;
    n->foreign[0] = 0;
    if (n->top) xdg_toplevel_destroy(n->top);
    xdg_surface_destroy(n->shell);
    n->top = NULL;
    n->shell = NULL;
    n->configure = CONFIGURE_NONE;
    wl_surface_attach(n->surface, NULL, 0, 0);
    wl_surface_commit(n->surface);
}
static void wayland_raise(Window *w, const char *token) {
    if (wl.activation && *token) xdg_activation_v1_activate(wl.activation, token, native_of(w)->surface);
}

// The name by which a dialog of another app lies over the window.
static void exported_handle(void *window, struct zxdg_exported_v2 *exported, const char *handle) {
    (void)exported;
    Native *n = native_of(window);
    (void)snprintf(n->foreign, sizeof n->foreign, "wayland:%s", handle);
}
static const struct zxdg_exported_v2_listener exported_listener = { .handle = exported_handle };
static const char *wayland_foreign(Window *w) {
    Native *n = native_of(w);
    if (n->exported || !wl.exporter || !n->top) return n->foreign;
    // The answer comes on a queue of its own, so that nothing else happens meanwhile.
    struct wl_event_queue *queue = wl_display_create_queue(wl.display);
    struct zxdg_exporter_v2 *from = queue ? wl_proxy_create_wrapper(wl.exporter) : NULL;
    if (from) {
        wl_proxy_set_queue((struct wl_proxy *)from, queue);
        n->exported = zxdg_exporter_v2_export_toplevel(from, n->surface);
        zxdg_exported_v2_add_listener(n->exported, &exported_listener, w);
        wl_proxy_wrapper_destroy(from);
        (void)wl_display_roundtrip_queue(wl.display, queue);
        wl_proxy_set_queue((struct wl_proxy *)n->exported, NULL);
    }
    if (queue) wl_event_queue_destroy(queue);
    return n->foreign;
}

static void wayland_show(Window *w) {
    Native *n = native_of(w);
    if (w->shown == WINDOW_HIDDEN) { hide(w); return; }
    if (n->shell) return;
    n->shell = xdg_wm_base_get_xdg_surface(wl.shell, n->surface);
    xdg_surface_add_listener(n->shell, &xdg_surface_listener_, w);
    n->top = xdg_surface_get_toplevel(n->shell);
    xdg_toplevel_add_listener(n->top, &top_listener, w);
    xdg_toplevel_set_app_id(n->top, APP_ID);
    wayland_rename(w);
    wayland_limit(w);
    if (wl.decorations) {
        n->decoration = zxdg_decoration_manager_v1_get_toplevel_decoration(wl.decorations, n->top);
        zxdg_toplevel_decoration_v1_set_mode(n->decoration, ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE);
    }
    if (w->fill != FILLS_NOTHING) ask_fill(w, w->fill);
    wl_surface_commit(n->surface);
    // No frame may come before the system said how large it should be.
    while (n->configure == CONFIGURE_NONE) if (wl_display_roundtrip(wl.display) < 0) { desktop_lost(&wayland_desktop); return; }
    // Whoever started the app passed on the right to come to the front.
    const char *token = getenv("XDG_ACTIVATION_TOKEN");
    if (token) wayland_raise(w, token);
    unsetenv("XDG_ACTIVATION_TOKEN");
}
static void wayland_close(Window *w) {
    Native *n = native_of(w);
    if (wl.keyed == w) wl.keyed = NULL;
    if (wl.pointed == w) wl.pointed = NULL;
    hide(w);
    if (n->fraction) wp_fractional_scale_v1_destroy(n->fraction);
    if (n->viewport) wp_viewport_destroy(n->viewport);
    wl_surface_destroy(n->surface);
    free(n);
    w->native = NULL;
    wl_display_flush(wl.display);
}

static void frame_seen(void *window, struct wl_callback *callback, uint32_t ms) {
    (void)ms;
    wl_callback_destroy(callback);
    native_of(window)->seen = NULL;
    window_seen(window);
}
static const struct wl_callback_listener seen_listener = { .done = frame_seen };

// All of this counts from the commit that comes with the picture of the frame.
static void wayland_frame(Window *w) {
    Native *n = native_of(w);
    const float zoom = window_zoom(w);
    const int32_t width = (int32_t)lroundf((float)w->w_16 * zoom / 16.0f), height = (int32_t)lroundf((float)w->h_16 * zoom / 16.0f), margin = (int32_t)frame_margin(w);
    const int32_t reach = margin ? (int32_t)FRAME_REACH : 0;
    if (!n->seen) {
        n->seen = wl_surface_frame(n->surface);
        wl_callback_add_listener(n->seen, &seen_listener, w);
    }
    xdg_surface_set_window_geometry(n->shell, margin, margin, width, height);
    if (n->viewport) wp_viewport_set_destination(n->viewport, width + 2 * margin, height + 2 * margin);
    else wl_surface_set_buffer_scale(n->surface, (int32_t)w->scale);
    struct wl_region *takes = wl_compositor_create_region(wl.compositor), *solid = wl_compositor_create_region(wl.compositor);
    wl_region_add(takes, margin - reach, margin - reach, width + 2 * reach, height + 2 * reach);
    wl_surface_set_input_region(n->surface, takes);
    const int32_t corner = margin ? (int32_t)FRAME_RADIUS : 0;
    if (w->backdrop == BACKDROP_CONTENT) {
        wl_region_add(solid, margin + corner, margin, width - 2 * corner, height);
        wl_region_add(solid, margin, margin + corner, width, height - 2 * corner);
    }
    wl_surface_set_opaque_region(n->surface, solid);
    wl_region_destroy(takes);
    wl_region_destroy(solid);
}
static void wayland_no_frame(Window *w) {
    Native *n = native_of(w);
    if (n->seen) wl_callback_destroy(n->seen);
    n->seen = NULL;
}

static void wayland_move(Window *w) { if (native_of(w)->top) xdg_toplevel_move(native_of(w)->top, wl.seat, wl.press_serial); }
static void wayland_pull(Window *w, WindowEdge edge) { if (native_of(w)->top) xdg_toplevel_resize(native_of(w)->top, wl.seat, wl.press_serial, (uint32_t)edge); }
static void wayland_menu(Window *w, float x, float y) {
    const float zoom = window_zoom(w);
    if (native_of(w)->top) xdg_toplevel_show_window_menu(native_of(w)->top, wl.seat, wl.press_serial, (int32_t)(x * zoom), (int32_t)(y * zoom));
}
static void wayland_minimize(Window *w) { if (native_of(w)->top) xdg_toplevel_set_minimized(native_of(w)->top); }

static bool wayland_display(Window *w, bool at_pointer, DisplayMetrics *out) {
    const Window *from = at_pointer && wl.pointed ? wl.pointed : w;
    const Output *o = native_of(from)->output ? native_of(from)->output : wl.outputs;
    if (!o || !o->scale) return false;
    const bool turned = o->transform & 1;
    const float width = (float)(turned ? o->height_px : o->width_px) / (float)o->scale, height = (float)(turned ? o->width_px : o->height_px) / (float)o->scale;
    *out = (DisplayMetrics){ 0 };
    out->frame = out->visible = (blood_f32x4){ (float)o->x, (float)o->y, width, height };
    out->scale = w->scale;
    out->flags = UI_DISPLAY_TOP_LEFT_ORIGIN;
    return true;
}
static float wayland_refresh_hz(const Window *w) {
    const Output *o = native_of(w)->output ? native_of(w)->output : wl.outputs;
    return o ? (float)o->mhz / 1000.0f : 0.0f;
}

// ---- Cursors

static bool theme_cursor(const Window *w, uint32_t cursor) {
    static const char *const names[CURSOR_COUNT][3] = {
        [UI_CURSOR_DEFAULT] = { "default", "left_ptr" }, [UI_CURSOR_POINTER] = { "pointer", "hand2", "hand1" }, [UI_CURSOR_TEXT] = { "text", "xterm" },
        [UI_CURSOR_RESIZE_EW] = { "ew-resize", "sb_h_double_arrow", "col-resize" }, [UI_CURSOR_RESIZE_NS] = { "ns-resize", "sb_v_double_arrow", "row-resize" },
        [UI_CURSOR_RESIZE_LEFT] = { "w-resize", "left_side" }, [UI_CURSOR_RESIZE_RIGHT] = { "e-resize", "right_side" },
        [UI_CURSOR_RESIZE_UP] = { "n-resize", "top_side" }, [UI_CURSOR_RESIZE_DOWN] = { "s-resize", "bottom_side" },
        [CURSOR_NWSE] = { "nwse-resize", "size_fdiag", "top_left_corner" }, [CURSOR_NESW] = { "nesw-resize", "size_bdiag", "top_right_corner" },
    };
    if (!wl.shm) return false;
    const int32_t scale = (int32_t)ceilf(w->scale);
    // What the desktop passed on counts, and then what it says now.
    const char *wanted = getenv("XCURSOR_SIZE"), *given = getenv("XCURSOR_THEME");
    const int asked = wanted ? atoi(wanted) : (int)settings()->cursor_size, size = (asked < 8 || asked > 256 ? 24 : asked) * scale;
    const char *name = given ? given : settings()->cursors;
    if (!wl.theme || wl.theme_size != size || strcmp(wl.theme_name, name) != 0) {
        if (wl.theme) wl_cursor_theme_destroy(wl.theme);
        wl.theme = wl_cursor_theme_load(*name ? name : NULL, size, wl.shm);
        wl.theme_size = size;
        (void)snprintf(wl.theme_name, sizeof wl.theme_name, "%s", name);
        if (!wl.theme) return false;
    }
    struct wl_cursor *found = NULL;
    for (uint32_t i = 0; !found && i < 3u && names[cursor][i]; i++) found = wl_cursor_theme_get_cursor(wl.theme, names[cursor][i]);
    if (!found) found = wl_cursor_theme_get_cursor(wl.theme, "left_ptr");
    struct wl_cursor_image *image = found && found->image_count ? found->images[0] : NULL;
    struct wl_buffer *buffer = image ? wl_cursor_image_get_buffer(image) : NULL;
    if (!buffer) return false;
    if (!wl.cursor) wl.cursor = wl_compositor_create_surface(wl.compositor);
    wl_surface_set_buffer_scale(wl.cursor, scale);
    wl_surface_attach(wl.cursor, buffer, 0, 0);
    wl_surface_damage(wl.cursor, 0, 0, INT32_MAX, INT32_MAX);
    wl_surface_commit(wl.cursor);
    wl_pointer_set_cursor(wl.pointer, wl.pointer_serial, wl.cursor, (int32_t)image->hotspot_x / scale, (int32_t)image->hotspot_y / scale);
    return true;
}
static void wayland_point(Window *w, uint32_t cursor) {
    static const uint32_t shapes[CURSOR_COUNT] = {
        [UI_CURSOR_DEFAULT] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_DEFAULT, [UI_CURSOR_POINTER] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_POINTER,
        [UI_CURSOR_TEXT] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_TEXT, [UI_CURSOR_RESIZE_EW] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_EW_RESIZE,
        [UI_CURSOR_RESIZE_NS] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_NS_RESIZE, [UI_CURSOR_RESIZE_LEFT] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_W_RESIZE,
        [UI_CURSOR_RESIZE_RIGHT] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_E_RESIZE, [UI_CURSOR_RESIZE_UP] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_N_RESIZE,
        [UI_CURSOR_RESIZE_DOWN] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_S_RESIZE, [CURSOR_NWSE] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_NWSE_RESIZE,
        [CURSOR_NESW] = WP_CURSOR_SHAPE_DEVICE_V1_SHAPE_NESW_RESIZE,
    };
    if (!wl.pointer || wl.pointed != w || cursor >= CURSOR_COUNT) return;
    if (wl.shape) wp_cursor_shape_device_v1_set_shape(wl.shape, wl.pointer_serial, shapes[cursor]);
    else (void)theme_cursor(w, cursor);
}

// ---- The pointer

static void point_at(Window *w, wl_fixed_t x, wl_fixed_t y) {
    const float margin = frame_margin(w), zoom = window_zoom(w);
    input_move(w, ((float)wl_fixed_to_double(x) - margin) / zoom, ((float)wl_fixed_to_double(y) - margin) / zoom);
}
static void pointer_enter(void *data, struct wl_pointer *pointer, uint32_t serial, struct wl_surface *surface, wl_fixed_t x, wl_fixed_t y) {
    (void)data; (void)pointer;
    wl.pointed = window_of(surface);
    wl.pointer_serial = serial;
    if (!wl.pointed) return;
    wl.pointed->shape = UINT32_MAX;
    point_at(wl.pointed, x, y);
}
static void pointer_leave(void *data, struct wl_pointer *pointer, uint32_t serial, struct wl_surface *surface) {
    (void)data; (void)pointer; (void)serial;
    Window *w = window_of(surface);
    if (!w) return;
    w->held = 0u; // The system took the pointer away, and with it the release.
    input_leave(w);
    if (wl.pointed == w) wl.pointed = NULL;
}
static void pointer_motion(void *data, struct wl_pointer *pointer, uint32_t ms, wl_fixed_t x, wl_fixed_t y) {
    (void)data; (void)pointer; (void)ms;
    if (wl.pointed) point_at(wl.pointed, x, y);
}
static void pointer_button(void *data, struct wl_pointer *pointer, uint32_t serial, uint32_t ms, uint32_t button, uint32_t state) {
    (void)data; (void)pointer; (void)ms;
    const bool down = state == WL_POINTER_BUTTON_STATE_PRESSED;
    if (down) wl.serial = wl.press_serial = serial;
    if (!wl.pointed) return;
    if (button == BTN_LEFT) input_button(wl.pointed, UI_BUTTON_LEFT, down);
    else if (button == BTN_RIGHT) input_button(wl.pointed, UI_BUTTON_RIGHT, down);
    else if (button == BTN_MIDDLE) input_button(wl.pointed, UI_BUTTON_MIDDLE, down);
}
// The Mac counts the way of the content, which goes up when the page goes down.
static void add_axis(uint32_t axis, float by) {
    if (axis == WL_POINTER_AXIS_HORIZONTAL_SCROLL) wl.axis.dx -= by; else wl.axis.dy -= by;
    wl.axis.moved = true;
}
static void pointer_axis(void *data, struct wl_pointer *pointer, uint32_t ms, uint32_t axis, wl_fixed_t by) {
    (void)data; (void)pointer; (void)ms;
    if (!wl.axis.stepped) add_axis(axis, (float)wl_fixed_to_double(by));
}
// Steps say how far a wheel went, and then the distance beside them is only a guess of the system.
static void pointer_axis_value120(void *data, struct wl_pointer *pointer, uint32_t axis, int32_t of_120) {
    (void)data; (void)pointer;
    if (!wl.axis.stepped) wl.axis.dx = wl.axis.dy = 0.0f;
    wl.axis.stepped = true;
    add_axis(axis, (float)of_120 * NOTCH / 120.0f);
}
static void pointer_axis_discrete(void *data, struct wl_pointer *pointer, uint32_t axis, int32_t steps) { pointer_axis_value120(data, pointer, axis, steps * 120); }
static void pointer_axis_source(void *data, struct wl_pointer *pointer, uint32_t source) {
    (void)data; (void)pointer;
    wl.axis.source = source == WL_POINTER_AXIS_SOURCE_FINGER || source == WL_POINTER_AXIS_SOURCE_CONTINUOUS ? SCROLL_FINGERS : SCROLL_WHEEL;
}
static void pointer_axis_stop(void *data, struct wl_pointer *pointer, uint32_t ms, uint32_t axis) { (void)data; (void)pointer; (void)ms; (void)axis; wl.axis.stopped = true; }
static void pointer_axis_direction(void *data, struct wl_pointer *pointer, uint32_t axis, uint32_t direction) { (void)data; (void)pointer; (void)axis; (void)direction; }
static void pointer_frame(void *data, struct wl_pointer *pointer) {
    (void)data; (void)pointer;
    const float zoom = wl.pointed ? window_zoom(wl.pointed) : 1.0f;
    if (wl.pointed && wl.axis.moved) input_scroll(wl.pointed, wl.axis.source, wl.axis.dx / zoom, wl.axis.dy / zoom);
    if (wl.pointed && wl.axis.stopped && !wl.axis.moved) input_lift(wl.pointed);
    wl.axis = (typeof(wl.axis)){ 0 };
}
static const struct wl_pointer_listener pointer_listener = {
    .enter = pointer_enter, .leave = pointer_leave, .motion = pointer_motion, .button = pointer_button, .axis = pointer_axis, .frame = pointer_frame,
    .axis_source = pointer_axis_source, .axis_stop = pointer_axis_stop, .axis_discrete = pointer_axis_discrete, .axis_value120 = pointer_axis_value120,
    .axis_relative_direction = pointer_axis_direction,
};

static void pinch_begin(void *data, struct zwp_pointer_gesture_pinch_v1 *pinch, uint32_t serial, uint32_t ms, struct wl_surface *surface, uint32_t fingers) {
    (void)data; (void)pinch; (void)serial; (void)ms; (void)surface; (void)fingers;
    wl.pinched = 1.0;
}
static void pinch_update(void *data, struct zwp_pointer_gesture_pinch_v1 *pinch, uint32_t ms, wl_fixed_t dx, wl_fixed_t dy, wl_fixed_t scale, wl_fixed_t turned) {
    (void)data; (void)pinch; (void)ms; (void)dx; (void)dy; (void)turned;
    const double now = wl_fixed_to_double(scale);
    if (wl.pointed && wl.pinched > 0.0) window_push(wl.pointed, (HostEvent){ .kind = UI_EV_PINCH, .mods = keys_mods(), .a = (int32_t)lround((now / wl.pinched - 1.0) * 65536.0), .t_ns = host_now() });
    wl.pinched = now;
}
static void pinch_end(void *data, struct zwp_pointer_gesture_pinch_v1 *pinch, uint32_t serial, uint32_t ms, int32_t cancelled) { (void)data; (void)pinch; (void)serial; (void)ms; (void)cancelled; }
static const struct zwp_pointer_gesture_pinch_v1_listener pinch_listener = { .begin = pinch_begin, .update = pinch_update, .end = pinch_end };

// ---- The keyboard

static void keyboard_keymap(void *data, struct wl_keyboard *keyboard, uint32_t format, int32_t fd, uint32_t size) {
    (void)data; (void)keyboard;
    char *text = format == WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1 && size ? mmap(NULL, size, PROT_READ, MAP_PRIVATE, fd, 0) : MAP_FAILED;
    if (text != MAP_FAILED) {
        keys_take_map(xkb_keymap_new_from_buffer(keys_context(), text, strnlen(text, size), XKB_KEYMAP_FORMAT_TEXT_V1, XKB_KEYMAP_COMPILE_NO_FLAGS));
        (void)munmap(text, size);
    }
    close(fd);
}
static void keyboard_enter(void *data, struct wl_keyboard *keyboard, uint32_t serial, struct wl_surface *surface, struct wl_array *down) {
    (void)data; (void)keyboard; (void)down;
    wl.serial = serial;
    wl.keyed = window_of(surface);
    if (wl.keyed) window_focus(wl.keyed, WINDOW_FOCUSED);
}
static void keyboard_leave(void *data, struct wl_keyboard *keyboard, uint32_t serial, struct wl_surface *surface) {
    (void)data; (void)keyboard; (void)serial;
    Window *w = window_of(surface);
    keys_drop();
    wl.keyed = NULL;
    if (w) window_focus(w, WINDOW_BLURRED);
}
static void keyboard_key(void *data, struct wl_keyboard *keyboard, uint32_t serial, uint32_t ms, uint32_t key, uint32_t state) {
    (void)data; (void)keyboard; (void)ms;
    if (!wl.keyed) return;
    if (state == WL_KEYBOARD_KEY_STATE_RELEASED) { keys_release(wl.keyed, key + 8u); return; }
    wl.serial = serial;
    keys_press(wl.keyed, key + 8u);
}
static void keyboard_mods(void *data, struct wl_keyboard *keyboard, uint32_t serial, uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group) {
    (void)data; (void)keyboard; (void)serial;
    keys_set_mods(wl.keyed, depressed, latched, locked, group);
}
static void keyboard_repeat(void *data, struct wl_keyboard *keyboard, int32_t each_second, int32_t delay) { (void)data; (void)keyboard; keys_set_repeat(each_second, delay); }
static const struct wl_keyboard_listener keyboard_listener = {
    .keymap = keyboard_keymap, .enter = keyboard_enter, .leave = keyboard_leave, .key = keyboard_key, .modifiers = keyboard_mods, .repeat_info = keyboard_repeat,
};

static void seat_capabilities(void *data, struct wl_seat *seat, uint32_t has) {
    (void)data;
    if (has & WL_SEAT_CAPABILITY_KEYBOARD && !wl.keyboard) {
        wl.keyboard = wl_seat_get_keyboard(seat);
        wl_keyboard_add_listener(wl.keyboard, &keyboard_listener, NULL);
    } else if (!(has & WL_SEAT_CAPABILITY_KEYBOARD) && wl.keyboard) {
        wl_keyboard_release(wl.keyboard);
        wl.keyboard = NULL;
        keys_drop();
    }
    if (has & WL_SEAT_CAPABILITY_POINTER && !wl.pointer) {
        wl.pointer = wl_seat_get_pointer(seat);
        wl_pointer_add_listener(wl.pointer, &pointer_listener, NULL);
        if (wl.shapes) wl.shape = wp_cursor_shape_manager_v1_get_pointer(wl.shapes, wl.pointer);
        if (wl.gestures) {
            wl.pinch = zwp_pointer_gestures_v1_get_pinch_gesture(wl.gestures, wl.pointer);
            zwp_pointer_gesture_pinch_v1_add_listener(wl.pinch, &pinch_listener, NULL);
        }
    } else if (!(has & WL_SEAT_CAPABILITY_POINTER) && wl.pointer) {
        // A mouse that is unplugged says no goodbye.
        if (wl.pointed) { wl.pointed->held = 0u; input_leave(wl.pointed); }
        wl.pointed = NULL;
        if (wl.shape) wp_cursor_shape_device_v1_destroy(wl.shape);
        if (wl.pinch) zwp_pointer_gesture_pinch_v1_destroy(wl.pinch);
        wl.shape = NULL;
        wl.pinch = NULL;
        wl_pointer_release(wl.pointer);
        wl.pointer = NULL;
    }
}
static void seat_name(void *data, struct wl_seat *seat, const char *name) { (void)data; (void)seat; (void)name; }
static const struct wl_seat_listener seat_listener = { .capabilities = seat_capabilities, .name = seat_name };

// ---- Input methods

static void wayland_caret(Window *w) {
    if (!wl.text || wl.keyed != w) return;
    const bool opens = w->caret.active != 0u;
    if (!opens && !wl.texts_open) return;
    if (opens && !wl.texts_open) {
        zwp_text_input_v3_enable(wl.text);
        zwp_text_input_v3_set_content_type(wl.text, ZWP_TEXT_INPUT_V3_CONTENT_HINT_NONE, ZWP_TEXT_INPUT_V3_CONTENT_PURPOSE_NORMAL);
    }
    if (opens) {
        const float margin = frame_margin(w), zoom = window_zoom(w);
        zwp_text_input_v3_set_cursor_rectangle(wl.text, (int32_t)(w->caret.x * zoom + margin), (int32_t)(w->caret.y * zoom + margin),
            (int32_t)fmaxf(1.0f, w->caret.w * zoom), (int32_t)fmaxf(1.0f, w->caret.h * zoom));
    } else {
        zwp_text_input_v3_disable(wl.text);
    }
    wl.texts_open = opens;
    zwp_text_input_v3_commit(wl.text);
}
static void text_enter(void *data, struct zwp_text_input_v3 *text, struct wl_surface *surface) {
    (void)data; (void)text;
    wl.texts_open = false;
    Window *w = window_of(surface);
    if (!w) return;
    if (!wl.keyed) wl.keyed = w;
    wayland_caret(w);
}
static void text_leave(void *data, struct zwp_text_input_v3 *text, struct wl_surface *surface) {
    (void)data;
    Window *w = window_of(surface);
    zwp_text_input_v3_disable(text);
    zwp_text_input_v3_commit(text);
    wl.texts_open = false;
    if (w) window_marks(w, NULL, 0u, 0, 0);
}
static void text_preedit(void *data, struct zwp_text_input_v3 *text, const char *marked, int32_t begin, int32_t end) {
    (void)data; (void)text;
    ui_ime_buf_clear(&wl.typing.preedit);
    if (marked) (void)ui_ime_buf_set(&wl.typing.preedit, (const uint8_t *)marked, strlen(marked));
    wl.typing.begin = begin;
    wl.typing.end = end;
    wl.typing.marked = MARKED_NEW;
}
static void text_commit(void *data, struct zwp_text_input_v3 *text, const char *typed) {
    (void)data; (void)text;
    ui_ime_buf_clear(&wl.typing.commit);
    if (typed) (void)ui_ime_buf_set(&wl.typing.commit, (const uint8_t *)typed, strlen(typed));
}
static void text_delete(void *data, struct zwp_text_input_v3 *text, uint32_t before, uint32_t after) { (void)data; (void)text; (void)before; (void)after; }
static void text_done(void *data, struct zwp_text_input_v3 *text, uint32_t serial) {
    (void)data; (void)text; (void)serial;
    Window *w = wl.keyed;
    if (w) {
        if (wl.typing.commit.len) window_types(w, (const uint8_t *)ui_ime_buf_data(&wl.typing.commit), wl.typing.commit.len);
        // Each `done` says all there is, so without marked text there is none any more.
        const bool marked = wl.typing.marked == MARKED_NEW;
        window_marks(w, (const uint8_t *)ui_ime_buf_data(&wl.typing.preedit), marked ? wl.typing.preedit.len : 0u, wl.typing.begin, wl.typing.end);
    }
    ui_ime_buf_clear(&wl.typing.commit);
    ui_ime_buf_clear(&wl.typing.preedit);
    wl.typing.marked = MARKED_NONE;
}
static const struct zwp_text_input_v3_listener text_listener = {
    .enter = text_enter, .leave = text_leave, .preedit_string = text_preedit, .commit_string = text_commit, .delete_surrounding_text = text_delete, .done = text_done,
};

// ---- The clipboard

static void offer_free(Offer *o) {
    if (!o) return;
    wl_data_offer_destroy(o->offer);
    for (uint32_t i = 0; i < o->count; i++) free(o->types[i]);
    free(o->types);
    free(o);
}
static void offer_type(void *data, struct wl_data_offer *offer, const char *type) {
    (void)offer;
    Offer *o = data;
    char **grown = o->count < 256u ? realloc(o->types, (o->count + 1u) * sizeof *grown) : NULL;
    if (!grown) return;
    o->types = grown;
    if ((o->types[o->count] = strdup(type))) o->count++;
}
static void offer_actions(void *data, struct wl_data_offer *offer, uint32_t actions) { (void)data; (void)offer; (void)actions; }
static const struct wl_data_offer_listener offer_listener = { .offer = offer_type, .source_actions = offer_actions, .action = offer_actions };

static void data_offer(void *data, struct wl_data_device *device, struct wl_data_offer *offer) {
    (void)data; (void)device;
    offer_free(wl.offer);
    wl.offer = calloc(1, sizeof *wl.offer);
    if (!wl.offer) { wl_data_offer_destroy(offer); return; }
    wl.offer->offer = offer;
    wl_data_offer_add_listener(offer, &offer_listener, wl.offer);
}
static void data_enter(void *data, struct wl_data_device *device, uint32_t serial, struct wl_surface *surface, wl_fixed_t x, wl_fixed_t y, struct wl_data_offer *offer) {
    (void)data; (void)device; (void)surface; (void)x; (void)y;
    if (offer) wl_data_offer_accept(offer, serial, NULL);
}
static void data_leave(void *data, struct wl_data_device *device) { (void)data; (void)device; }
static void data_motion(void *data, struct wl_data_device *device, uint32_t ms, wl_fixed_t x, wl_fixed_t y) { (void)data; (void)device; (void)ms; (void)x; (void)y; }
static void data_drop(void *data, struct wl_data_device *device) { (void)data; (void)device; }
static void data_selection(void *data, struct wl_data_device *device, struct wl_data_offer *offer) {
    (void)data; (void)device;
    offer_free(wl.selection);
    wl.selection = NULL;
    if (!offer || !wl.offer || wl.offer->offer != offer) return;
    wl.selection = wl.offer;
    wl.offer = NULL;
}
static const struct wl_data_device_listener data_listener = {
    .data_offer = data_offer, .enter = data_enter, .leave = data_leave, .motion = data_motion, .drop = data_drop, .selection = data_selection,
};

static uint64_t ms_after(int ms) { return blood_ui_probe_clock() + (uint64_t)ms * 1000000uLL; }
static bool ready(int fd, short events, uint64_t until) {
    for (;;) {
        const uint64_t now = blood_ui_probe_clock();
        struct pollfd p = { .fd = fd, .events = events };
        const int n = now < until ? poll(&p, 1u, (int)((until - now) / 1000000uLL) + 1) : 0;
        if (n > 0) return true;
        if (n == 0 || errno != EINTR) return false;
    }
}

static void source_target(void *data, struct wl_data_source *source, const char *type) { (void)data; (void)source; (void)type; }
// Whoever pastes may be slow or gone, and we can't wait for them for ever.
static void source_send(void *data, struct wl_data_source *source, const char *type, int32_t fd) {
    (void)data; (void)source; (void)type;
    const uint64_t until = ms_after(READ_MS);
    (void)fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    for (size_t at = 0; at < wl.own.len;) {
        const ssize_t n = write(fd, wl.own.text + at, wl.own.len - at);
        if (n > 0) at += (size_t)n;
        else if (n < 0 && errno == EINTR) continue;
        else if (n == 0 || errno != EAGAIN || !ready(fd, POLLOUT, until)) break;
    }
    close(fd);
}
static void own_free(void) {
    if (wl.own.source) wl_data_source_destroy(wl.own.source);
    free(wl.own.text);
    wl.own = (typeof(wl.own)){ 0 };
}
static void source_cancelled(void *data, struct wl_data_source *source) { (void)data; if (source == wl.own.source) own_free(); else wl_data_source_destroy(source); }
static void source_nothing(void *data, struct wl_data_source *source) { (void)data; (void)source; }
static void source_action(void *data, struct wl_data_source *source, uint32_t action) { (void)data; (void)source; (void)action; }
static const struct wl_data_source_listener source_listener = {
    .target = source_target, .send = source_send, .cancelled = source_cancelled, .dnd_drop_performed = source_nothing, .dnd_finished = source_nothing, .action = source_action,
};

static bool wayland_write(const uint8_t *text, size_t len) {
    static const char *const types[] = { "text/plain;charset=utf-8", "text/plain", "UTF8_STRING", "STRING", "TEXT" };
    uint8_t *copy = wl.data ? malloc(len + 1u) : NULL;
    if (!copy) return false;
    memcpy(copy, text, len);
    own_free();
    wl.own = (typeof(wl.own)){ wl_data_device_manager_create_data_source(wl.data_manager), copy, len };
    wl_data_source_add_listener(wl.own.source, &source_listener, NULL);
    for (size_t i = 0; i < sizeof types / sizeof *types; i++) wl_data_source_offer(wl.own.source, types[i]);
    wl_data_device_set_selection(wl.data, wl.own.source, wl.serial);
    wl_display_flush(wl.display);
    return true;
}

static uint8_t *read_all(int fd, size_t *len) {
    const uint64_t until = ms_after(READ_MS);
    uint8_t *all = NULL;
    size_t n = 0u, room = 0u;
    for (;;) {
        if (n == room) {
            room = room ? room * 2u : 4096u;
            uint8_t *grown = room <= (size_t)1 << 30 ? realloc(all, room) : NULL;
            if (!grown) break;
            all = grown;
        }
        if (!ready(fd, POLLIN, until)) break;
        const ssize_t got = read(fd, all + n, room - n);
        if (got == 0) { *len = n; return all; }
        if (got > 0) n += (size_t)got;
        else if (errno != EINTR && errno != EAGAIN) break;
    }
    free(all);
    return NULL;
}
static uint8_t *offer_read(const Offer *o, const char *type, size_t *len) {
    int ends[2];
    if (pipe2(ends, O_CLOEXEC) != 0) return NULL;
    wl_data_offer_receive(o->offer, type, ends[1]);
    close(ends[1]);
    wl_display_flush(wl.display);
    (void)fcntl(ends[0], F_SETFL, O_NONBLOCK);
    uint8_t *got = read_all(ends[0], len);
    close(ends[0]);
    return got;
}
static uint8_t *wayland_read(const char *type, size_t *len) {
    if (wl.own.source) {
        uint8_t *copy = malloc(wl.own.len + 1u);
        if (copy) memcpy(copy, wl.own.text, *len = wl.own.len);
        return copy;
    }
    const Offer *o = wl.selection;
    const char *text[] = { type, "text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "STRING" };
    for (size_t k = 0; o && k < (type ? 1u : 5u); k++) {
        const char *want = type ? type : text[k];
        for (uint32_t i = 0; want && i < o->count; i++) if (!strcmp(o->types[i], want)) return offer_read(o, want, len);
    }
    return NULL;
}

// ---- The connection

static void output_geometry(void *data, struct wl_output *output, int32_t x, int32_t y, int32_t w_mm, int32_t h_mm, int32_t subpixel, const char *make, const char *model, int32_t transform) {
    (void)output; (void)w_mm; (void)h_mm; (void)subpixel; (void)make; (void)model;
    Output *o = data;
    o->x = x;
    o->y = y;
    o->transform = transform;
}
static void output_mode(void *data, struct wl_output *output, uint32_t flags, int32_t width, int32_t height, int32_t mhz) {
    (void)output;
    if (!(flags & WL_OUTPUT_MODE_CURRENT)) return;
    ((Output *)data)->width_px = width;
    ((Output *)data)->height_px = height;
    ((Output *)data)->mhz = mhz;
}
static void output_done(void *data, struct wl_output *output) { (void)data; (void)output; }
static void output_scale(void *data, struct wl_output *output, int32_t scale) { (void)output; ((Output *)data)->scale = scale; }
static void output_text(void *data, struct wl_output *output, const char *text) { (void)data; (void)output; (void)text; }
static const struct wl_output_listener output_listener = {
    .geometry = output_geometry, .mode = output_mode, .done = output_done, .scale = output_scale, .name = output_text, .description = output_text,
};
static void add_output(uint32_t name, uint32_t version) {
    Output *o = calloc(1, sizeof *o);
    if (!o) return;
    *o = (Output){ .output = wl_registry_bind(wl.registry, name, &wl_output_interface, older(version, 4u)), .name = name, .scale = 1, .next = wl.outputs };
    wl_output_add_listener(o->output, &output_listener, o);
    wl.outputs = o;
}
static bool leaves_output(void *window, void *output) {
    Window *w = window;
    if (w->desktop == &wayland_desktop && native_of(w)->output == output) native_of(w)->output = NULL;
    return false;
}

static void registry_global(void *data, struct wl_registry *registry, uint32_t name, const char *interface, uint32_t version) {
    (void)data;
#define BIND(field, type, most) if (!strcmp(interface, type##_interface.name)) { if (!wl.field) wl.field = wl_registry_bind(registry, name, &type##_interface, older(version, most)); return; }
    BIND(compositor, wl_compositor, 4u)
    BIND(shm, wl_shm, 1u)
    BIND(seat, wl_seat, 9u)
    BIND(data_manager, wl_data_device_manager, 3u)
    BIND(shell, xdg_wm_base, 6u)
    BIND(viewporter, wp_viewporter, 1u)
    BIND(fractions, wp_fractional_scale_manager_v1, 1u)
    BIND(shapes, wp_cursor_shape_manager_v1, 1u)
    BIND(decorations, zxdg_decoration_manager_v1, 1u)
    BIND(texts, zwp_text_input_manager_v3, 1u)
    BIND(gestures, zwp_pointer_gestures_v1, 1u)
    BIND(activation, xdg_activation_v1, 1u)
    BIND(exporter, zxdg_exporter_v2, 1u)
#undef BIND
    if (!strcmp(interface, wl_output_interface.name)) add_output(name, version);
}
static void registry_remove(void *data, struct wl_registry *registry, uint32_t name) {
    (void)data; (void)registry;
    for (Output **at = &wl.outputs; *at; at = &(*at)->next) {
        Output *o = *at;
        if (o->name != name) continue;
        *at = o->next;
        (void)ui_host_table_for_each(&g_windows, leaves_output, o);
        wl_output_destroy(o->output);
        free(o);
        return;
    }
}
static const struct wl_registry_listener registry_listener = { .global = registry_global, .global_remove = registry_remove };

const Desktop *wayland_connect(void) {
    if (wl.display) return &wayland_desktop;
    if (!getenv("WAYLAND_DISPLAY") && !getenv("WAYLAND_SOCKET")) return NULL;
    wl.display = wl_display_connect(NULL);
    if (!wl.display) return NULL;
    wl.registry = wl_display_get_registry(wl.display);
    wl_registry_add_listener(wl.registry, &registry_listener, NULL);
    (void)wl_display_roundtrip(wl.display);
    if (!wl.compositor || !wl.shell || !wl.seat) {
        wl_display_disconnect(wl.display);
        memset(&wl, 0, sizeof wl);
        return NULL;
    }
    xdg_wm_base_add_listener(wl.shell, &shell_listener, NULL);
    wl_seat_add_listener(wl.seat, &seat_listener, NULL);
    if (wl.data_manager) {
        wl.data = wl_data_device_manager_get_data_device(wl.data_manager, wl.seat);
        wl_data_device_add_listener(wl.data, &data_listener, NULL);
    }
    if (wl.texts) {
        wl.text = zwp_text_input_manager_v3_get_text_input(wl.texts, wl.seat);
        zwp_text_input_v3_add_listener(wl.text, &text_listener, NULL);
    }
    // What the screens and the seat have to say.
    (void)wl_display_roundtrip(wl.display);
    return &wayland_desktop;
}

static struct pollfd wayland_sleeps(void) {
    while (wl_display_prepare_read(wl.display) != 0) if (wl_display_dispatch_pending(wl.display) < 0) { desktop_lost(&wayland_desktop); break; }
    const bool full = wl_display_flush(wl.display) < 0 && errno == EAGAIN;
    return (struct pollfd){ .fd = wl_display_get_fd(wl.display), .events = (short)(POLLIN | (full ? POLLOUT : 0)) };
}
static void wayland_slept(short happened) {
    const bool good = happened & POLLIN ? wl_display_read_events(wl.display) >= 0 : (wl_display_cancel_read(wl.display), !(happened & (POLLHUP | POLLERR)));
    if (!good || wl_display_dispatch_pending(wl.display) < 0) desktop_lost(&wayland_desktop);
}

const Desktop wayland_desktop = {
    .open = wayland_open, .close = wayland_close, .show = wayland_show, .rename = wayland_rename, .limit = wayland_limit, .point = wayland_point,
    .move = wayland_move, .pull = wayland_pull, .menu = wayland_menu, .fill = ask_fill, .minimize = wayland_minimize, .raise = wayland_raise, .foreign = wayland_foreign, .frame = wayland_frame, .no_frame = wayland_no_frame,
    .caret = wayland_caret, .display = wayland_display, .refresh_hz = wayland_refresh_hz, .read = wayland_read, .write = wayland_write, .sleeps = wayland_sleeps, .slept = wayland_slept,
};
