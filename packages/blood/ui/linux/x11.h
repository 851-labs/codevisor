// What x11.c, x11_boards.c, x11_drags.c and x11_fingers.c share: the connection, and what belongs to each window.
#pragma once
#include "drag.h"
#include <xcb/xcb.h>
#include <xcb/sync.h>
#include <xcb/xcb_cursor.h>
#include <xcb/xinput.h>

#define ATOMS(each) \
    each(WM_PROTOCOLS) each(WM_DELETE_WINDOW) each(WM_CHANGE_STATE) each(WM_CLIENT_MACHINE) each(_NET_WM_PING) each(_NET_WM_SYNC_REQUEST) \
    each(_NET_WM_SYNC_REQUEST_COUNTER) each(_NET_WM_PID) each(_NET_WM_NAME) each(_NET_WM_ICON_NAME) each(_NET_WM_WINDOW_TYPE) \
    each(_NET_WM_WINDOW_TYPE_NORMAL) each(_NET_WM_STATE) each(_NET_WM_STATE_ABOVE) each(_NET_WM_STATE_HIDDEN) each(_NET_WM_STATE_FULLSCREEN) \
    each(_NET_WM_STATE_MAXIMIZED_HORZ) each(_NET_WM_STATE_MAXIMIZED_VERT) each(_NET_WM_MOVERESIZE) each(_NET_WM_CM_S0) each(_NET_WORKAREA) \
    each(_NET_ACTIVE_WINDOW) each(_NET_STARTUP_ID) each(_NET_STARTUP_INFO_BEGIN) each(_NET_STARTUP_INFO) each(_NET_SUPPORTED) each(_GTK_FRAME_EXTENTS) each(_GTK_SHOW_WINDOW_MENU) each(_GTK_EDGE_CONSTRAINTS) \
    each(_MOTIF_WM_HINTS) each(UTF8_STRING) each(CLIPBOARD) each(TARGETS) each(TIMESTAMP) each(MULTIPLE) each(ATOM_PAIR) each(CLIPBOARD_MANAGER) each(SAVE_TARGETS) each(INCR) each(TEXT) \
    each(CODEVISOR_SELECTION) each(RESOURCE_MANAGER) each(XdndAware) each(XdndProxy) each(XdndSelection) each(XdndEnter) each(XdndLeave) \
    each(XdndPosition) each(XdndStatus) each(XdndDrop) each(XdndFinished) each(XdndTypeList) each(XdndActionList) each(XdndActionCopy) each(XdndActionMove) \
    each(XdndActionLink) each(XdndDirectSave0) each(_NET_WM_WINDOW_TYPE_DND)
#define NAME(atom) X_##atom,
enum { ATOMS(NAME) X_SCROLL_VERTICAL, X_SCROLL_HORIZONTAL, X_TAPPING, X_COUNT };
#undef NAME

typedef struct {
    xcb_window_t id;
    xcb_sync_counter_t counter; // By which the window manager knows that we drew the size it gave.
    int64_t drew; // What the counter gets with the next frame, or 0.
    uint32_t present, frame_serial; // Who listens for the screen, and the frame that waits for it.
    enum { SEEN_BY_PERSON, SEEN_BY_NOBODY } seen;
    int32_t x, y, width_px, height_px; // With the shadow.
} Native;

typedef struct { xcb_input_device_id_t device; enum { DEVICE_MOUSE, DEVICE_TRACKPAD, DEVICE_TOUCHSCREEN } is; } Pointer;
typedef struct { uint16_t number; enum { SCROLLS_DOWN, SCROLLS_RIGHT } way; double step, last; enum { LAST_UNKNOWN, LAST_KNOWN } is; } ScrollAxis;

// Types by their names, until the next ones are asked for.
typedef struct { char *all[256]; uint32_t count; } TypeList;

extern struct X11 {
    xcb_connection_t *c;
    struct _XDisplay *drawing; // OpenGL only knows Xlib.
    xcb_screen_t *screen;
    xcb_atom_t atoms[X_COUNT];
    xcb_visualid_t visual;
    uint8_t depth, xinput, present, xkb_event, randr_event, fixes_event;
    uint32_t finger_events; // What a window asks for to hear of fingers, or 0 before XInput 2.2.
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
    xcb_window_t helper; // Owns the boards while something of ours is there, and gets what others send.
    xcb_timestamp_t since[BOARD_COUNT]; // When that was.
} x11;
#define ATOM(name) x11.atoms[X_##name]

Window *x11_window(xcb_window_t id);
void x11_set(xcb_window_t on, xcb_atom_t name, xcb_atom_t type, uint8_t bits, const void *data, uint32_t count);
// The caller frees it.
xcb_get_property_reply_t *x11_property(xcb_window_t of, xcb_atom_t name, xcb_atom_t type, uint32_t words);
void x11_handle(const xcb_generic_event_t *e);
// Where a pixel of a window is, in points of the app.
float x11_points(const Window *w, float pixel);
int32_t x11_margin(const Window *w); // The pixels around a window for its shadow.
void x11_least(const Window *w, int32_t *width, int32_t *height); // Its smallest size in pixels, with the shadow.
// A button or a finger went down, for what the window manager does with it then.
void x11_pressed(xcb_timestamp_t time, uint32_t button, int16_t x, int16_t y);
bool x11_fits_a_display(const double frame[static 4]); // Left, top, width and height in points, beside the panels of any display.

// ---- x11_boards.c

// The next event. Some wait here, because they came while somebody was asked for something.
xcb_generic_event_t *x11_next(void);
xcb_atom_t x11_selection(Board board);
const char *const *x11_types(Board board, uint32_t *count);
uint8_t *x11_read(Board board, const char *type, size_t *len);
bool x11_write(Board board, const Cargo *cargo);
// Another app gives what is on `selection` as `type`. NULL when it doesn't.
uint8_t *x11_ask(xcb_atom_t selection, xcb_atom_t type, xcb_timestamp_t time, size_t *len);
xcb_atom_t x11_atom(const char *name);
void x11_name_types(TypeList *list, const xcb_atom_t *atoms, uint32_t count);
void x11_asked(const xcb_selection_request_event_t *e);
void x11_sent(xcb_window_t to, xcb_atom_t name); // The other app took a piece.
void x11_lost(const xcb_selection_clear_event_t *e);
void x11_leave_boards(void); // The last window closes, and with it goes what was copied, unless somebody keeps it.

// ---- x11_drags.c

const TypeList *x11_dragged_types(void);
uint8_t *x11_dragged(const char *type, size_t *len);
bool x11_drag(Window *w, uint32_t ways, DragWay first, const DragPicture *picture);
void x11_answer(Window *w, DragWay way, uint32_t ways);
bool x11_drag_message(Window *w, const xcb_client_message_event_t *e);
// A drag of ours has the pointer and the keys. Both return whether they were for it.
bool x11_drags_pointer(const xcb_ge_generic_event_t *e);
bool x11_drags_key(const xcb_key_press_event_t *e);
void x11_drags_keys_changed(void);
void x11_drags_gone(xcb_window_t window); // It was destroyed.
void x11_drags_forget(const Window *w);

// ---- x11_fingers.c

bool x11_fingers_hear(const xcb_ge_generic_event_t *e); // Whether it was about one.
// The finger on a window moves it from now on, or pulls an edge of it. False when it is the pointer that should.
bool x11_finger_takes(Window *w, WindowEdge edge);
bool x11_finger_drags(const Window *w, int16_t *x, int16_t *y); // The same for what it drags out of the window, and where it is.
void x11_fingers_forget(const Window *w);
