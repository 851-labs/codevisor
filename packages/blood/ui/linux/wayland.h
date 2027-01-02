// What wayland.c and wayland_boards.c share: the connection, and what belongs to each window.
#pragma once
#include "drag.h"
#include "protocols/cursor-shape-v1.h"
#include "protocols/fractional-scale-v1.h"
#include "protocols/pointer-gestures-unstable-v1.h"
#include "protocols/primary-selection-unstable-v1.h"
#include "protocols/text-input-unstable-v3.h"
#include "protocols/viewporter.h"
#include "protocols/xdg-activation-v1.h"
#include "protocols/xdg-decoration-unstable-v1.h"
#include "protocols/xdg-foreign-unstable-v2.h"
#include "protocols/xdg-output-unstable-v1.h"
#include "protocols/xdg-shell.h"
#include <wayland-client.h>
#include <wayland-cursor.h>

typedef struct Output {
    struct wl_output *output;
    struct zxdg_output_v1 *places;
    uint32_t name;
    int32_t x, y, width_px, height_px, scale, transform, mhz;
    int32_t width, height; // In points of the desktop, where `places` says it. `scale` is rounded up, so it can't.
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
    struct { int32_t width, height; WindowFill fill; enum { NEXT_AT_REST, NEXT_IN_USE } use; } next; // What the next configure brings.
    struct { int32_t width, height; } room; // What the screen has for a window beside its panels, or 0 when nobody said.
    const Output *output; // Where it was last.
} Native;

// A piece of data that somebody offers, and as what it can be had.
typedef struct {
    enum { OFFER_DATA, OFFER_SELECTED } kind;
    union { struct wl_data_offer *data; struct zwp_primary_selection_offer_v1 *selected; };
    char **types;
    uint32_t count;
    uint32_t actions; // OFFER_DATA: the ways that whoever drags it allows, of wl_data_device_manager.
} Offer;

extern struct Wayland {
    struct wl_display *display;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct wl_shm *shm;
    struct wl_seat *seat;
    struct wl_keyboard *keyboard;
    struct wl_pointer *pointer;
    struct wl_touch *touch;
    struct wl_data_device_manager *data_manager;
    struct wl_data_device *data;
    struct zwp_primary_selection_device_manager_v1 *selections;
    struct zwp_primary_selection_device_v1 *selecting;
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
    struct zxdg_output_manager_v1 *placing;
    Output *outputs;
    Window *keyed, *pointed; // The windows with the keyboard and the pointer.
    Window *used; // The one that the person uses, as the desktop shows it. Without a keyboard it is `keyed` too.
    uint32_t serial, pointer_serial, press_serial; // Of the last thing the person did, of the pointer's arrival, and of a press.
    struct wl_cursor_theme *theme;
    char theme_name[64];
    int theme_size; // In pixels.
    struct wl_surface *cursor;
    struct { float dx, dy; bool moved, stopped, stepped; ScrollSource source; } axis; // What one frame of the pointer brings.
    double pinched; // How far the pinch is, as a factor.
    Offer *described, *offers[BOARD_COUNT]; // The one that we hear the types of, and what others have on each board.
    struct wl_data_source *sources[BOARD_COUNT]; // What we have there ourselves.
    struct zwp_primary_selection_source_v1 *selected; // The same for BOARD_SELECTION.
    // A drag over a window of ours: its serial, its place, how the app takes it when no key asks for something else.
    struct { Window *over; uint32_t serial; float x, y; DragWay natural; DragWish wish; } visit;
    // A drag of ours: how it would end now, and what it shows under the pointer.
    struct { Window *from; DragWay way; enum { HAUL_REFUSED, HAUL_ACCEPTED } target; struct wl_surface *icon; struct wp_viewport *viewport; struct wl_buffer *buffer; } haul;
    struct {
        UiImeBuf preedit, commit;
        int32_t begin, end;
        enum { MARKED_NONE, MARKED_NEW } marked;
    } typing; // What one `done` of the input method brings.
    Marks marks;
    Letters texts_open; // What it was told of the text that has the keyboard.
} wl;

// Where an event of the system is, in points of the app.
void wayland_place(const Window *w, wl_fixed_t x, wl_fixed_t y, float *out_x, float *out_y);
struct wl_buffer *wayland_buffer(const uint8_t *bgra, uint32_t width, uint32_t height); // A copy of the pixels.

// ---- wayland_boards.c

void wayland_open_boards(void); // Once the seat is there.
const char *const *wayland_types(Board board, uint32_t *count);
uint8_t *wayland_read(Board board, const char *type, size_t *len);
bool wayland_write(Board board, const Cargo *cargo);
bool wayland_drag(Window *w, uint32_t ways, DragWay first, const DragPicture *picture);
void wayland_answer(Window *w, DragWay way, uint32_t ways);
void wayland_boards_forget(const Window *w);
