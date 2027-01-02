// What a window needs from the system it is shown on. wayland.c and x11.c each fill in one Desktop, and host.c, frame.c
// and input.c don't know which of them it is. Everything here runs on the thread that polls.
#pragma once
#include "cargo.h"
#include "guests.h"
#include "host.h"
#include "keys.h"
#include "settings.h"
#include <poll.h>

// A side of a window, or two of them for a corner.
typedef enum { EDGE_NONE = 0, EDGE_TOP = 1, EDGE_BOTTOM = 2, EDGE_LEFT = 4, EDGE_RIGHT = 8 } WindowEdge;
// The cursors of an app, and after them those of the corners.
enum { CURSOR_NWSE = UI_CURSOR_LAST + 1u, CURSOR_NESW, CURSOR_DROPS_NOT, CURSOR_DROPS_COPY, CURSOR_DROPS_MOVE, CURSOR_DROPS_LINK, CURSOR_COUNT };

// The name of the app for the system: that of its desktop file.
#define APP_ID "dev.codevisor.Codevisor"

// Where one app leaves something for another: what was copied, what is selected, which the middle button pastes, and what
// is being dragged.
typedef enum { BOARD_CLIPBOARD, BOARD_SELECTION, BOARD_DRAG, BOARD_COUNT } Board;
// How a drag ends. Those that somebody allows are or-ed.
typedef enum { WAY_NONE = 0, WAY_COPY = 1, WAY_MOVE = 2, WAY_LINK = 4 } DragWay;
// What a drag shows under the pointer: pixels as BGRA with their alpha in them, and where their corner lies from the
// pointer, in pixels.
typedef struct { uint32_t width, height; int32_t x, y; uint8_t *pixels; } DragPicture;

// What the input method hears of the caret. CARET_ANEW: the text has the keyboard from now on, or the app took the marked
// text itself, so what was begun is over.
typedef enum { CARET_MOVED, CARET_ANEW } CaretNews;

struct Desktop {
    bool (*clipboard_changes)(void);
    // Makes the window, not yet shown, and says what the renderer draws on. `native` is then set.
    bool (*open)(Window *w, UiSurface *surface);
    void (*close)(Window *w);
    void (*show)(Window *w); // As `w->shown` says.
    void (*rename)(Window *w); // To `w->title`.
    void (*limit)(Window *w); // To `w->min_w` and `min_h`.
    void (*shape)(Window *w); // To `w->parts`.
    void (*point)(Window *w, uint32_t cursor);
    void (*move)(Window *w); // The system moves it with the pointer, until the button is up.
    void (*pull)(Window *w, WindowEdge edge);
    void (*menu)(Window *w, float x, float y); // What the system offers for a window.
    void (*fill)(Window *w, WindowFill fill); // From the whole screen it goes back to what it was before.
    void (*minimize)(Window *w);
    bool (*beep)(void); // What the system plays for something that can't be done. None on Wayland.
    // To the front, with the token that somebody gave for what the person did, or "".
    void (*raise)(Window *w, const char *token);
    // Asks for the token with which another app may come to the front, for what the person just did here. It goes to
    // outside_token(), now or later.
    void (*lets_start)(Window *w);
    // By what name dialogs of other apps lie over the window: a portal's `parent_window`, or "".
    const char *(*foreign)(Window *w);
    // Before a frame is drawn, and when there was none after all. The answer to the first is window_seen().
    void (*frame)(Window *w);
    void (*no_frame)(Window *w);
    void (*caret)(Window *w, CaretNews news); // `w->caret` changed: where an input method shows what it offers.
    bool (*display)(Window *w, bool at_pointer, DisplayMetrics *out);
    float (*refresh_hz)(const Window *w); // Of the screen it is on, or 0.
    // Where the app's corner lies on the screen and how long a point of the desktop is there, as other apps count.
    // Wayland doesn't say where a window is.
    void (*lies)(const Window *w, float *x, float *y, float *point);
    // What another app left on a board: as which types it can be had, until the next event, and it as one of them, which
    // the caller frees.
    const char *const *(*types)(Board board, uint32_t *count);
    uint8_t *(*read)(Board board, const char *type, size_t *len);
    // Something of ours is there from now on. board_cargo() has it whenever somebody asks.
    bool (*write)(Board board, const Cargo *cargo);
    // The person drags the cargo of BOARD_DRAG from the window, until drag_ends(). It allows `ways`, and `first` is the one
    // for somebody who asks for none.
    bool (*drag)(Window *w, uint32_t ways, DragWay first, const DragPicture *picture);
    // How the app takes what is over its window, and in which ways it would if the person asked for them.
    void (*answer)(Window *w, DragWay way, uint32_t ways);
    // What to poll, after everything that is here already was handled. Each goes with one `slept`.
    struct pollfd (*sleeps)(void);
    void (*slept)(short happened);
};
extern const Desktop wayland_desktop, x11_desktop;
// NULL when the session isn't of this kind, or can't be reached.
const Desktop *wayland_connect(void);
const Desktop *x11_connect(void);
// The system is gone, and every window with it.
void desktop_lost(void);

// ---- desktop.c: what host.c asks

bool desktop_open(Window *w, UiSurface *surface);
void desktop_close(Window *w);
// Where the next frame of a window goes, before it is drawn and after.
typedef enum { TURN_SHOWN, TURN_OFFSCREEN, TURN_NONE } WindowTurn;
WindowTurn desktop_frame(Window *w, uint64_t flags);
void desktop_framed(Window *w, bool drawn);
// The app's host sleeps with the windows from now on, and hears the desktop also while there is none.
void desktop_joins(Window *w);
// Until a window has news for the app, or for `ms`.
void desktop_sleep(uint64_t ms);
bool desktop_withholds(const Window *w); // It waits for its frame, so nothing could be shown.
void desktop_nudge(void); // Any thread: ends the sleep.

// What outside.c needs of the thread that polls: a worker may wait for a token.
void outside_serve(void);
void outside_token(const char *token);
// Asks for one in the window that the person uses. False when there is none.
bool desktop_asks_token(void);
void desktop_keep_place(const Window *w);
// The window that had the keyboard last comes to the front, as the person wants to see the app. False when none is open.
bool desktop_rises(const char *token);

// ---- What the system tells a window

// The person changed something of settings().
void window_restyle(Window *w, const Settings *before);
// The size of the window in points of the desktop, and how it lies there.
void window_lies(Window *w, float width, float height, WindowFill fill);
void window_scales(Window *w, float scale);
void window_focus(Window *w, WindowFocus focus);
// An input method typed this, or shows this while it isn't sure yet, with a selection in bytes.
void window_types(Window *w, const uint8_t *text, size_t len);
void window_marks(Window *w, const uint8_t *text, size_t len, int32_t begin, int32_t end);
void window_seen(Window *w); // The last frame is on the screen, and there is time for the next.

// ---- frame.c: the edge, the buttons and the shadow of a window

#define FRAME_MARGIN 32.0f // For the shadow, in points of the desktop.
#define FRAME_RADIUS 26.0f // Around the round buttons of the toolbar, which lie 7 points from the edge.
#define FRAME_TOOLBAR 52.0f // The part of the window by which it moves, as high as on the Mac.
#define FRAME_REACH 8.0f // How far outside the window its edge still takes the pointer.

typedef enum { PART_APP, PART_EDGE, PART_CLOSE, PART_MINIMIZE, PART_MAXIMIZE } FramePart;
typedef struct { FramePart part; WindowEdge edge; } FrameSpot;

bool frame_floats(const Window *w); // It has a shadow and round corners.
float frame_margin(const Window *w); // In points of the desktop.
bool frame_set_buttons(const char *layout);
FrameSpot frame_at(const Window *w, float x, float y);
uint64_t frame_look(const Window *w); // How many buttons lie left and right, for ui.Look.
void frame_draw(Window *w, UiScene *scene);
void frame_press(Window *w, FramePart button);
uint32_t frame_cursor(WindowEdge edge);

// ---- input.c: the pointer, and how scrolling goes on

typedef enum { SCROLL_WHEEL, SCROLL_FINGERS } ScrollSource;
// In points of the app. `mods` are those of keys_mods().
void input_move(Window *w, float x, float y);
void input_leave(Window *w);
void input_cursor(Window *w); // `w->cursor` changed.
void input_button(Window *w, uint32_t button, bool down);
// How far the content moves, and that the fingers left.
void input_scroll(Window *w, ScrollSource source, float dx, float dy);
void input_lift(Window *w);
// What time alone brings. The first is when it is due next, or UINT64_MAX.
uint64_t input_due(void);
void input_run(uint64_t now);
void input_forget(Window *w);
float window_zoom(const Window *w); // Points of the desktop for one of the app.
void window_rezoom(Window *w, float before); // That changed.

// ---- touch.c: fingers on the screen

void touch_is_there(bool is); // Whether any screen feels them.
bool touch_works(void);
// Each has a number while it is there, in points of the app.
void touch_down(Window *w, uint32_t id, float x, float y);
void touch_move(uint32_t id, float x, float y);
void touch_up(uint32_t id);
void touch_lost(void); // All of them, to the system.
Window *touch_window(uint32_t id); // Where it came down, or NULL.
void touch_taken(Window *w); // The system moves something with the finger from now on, and says nothing more of it.
void touch_forget(Window *w);
uint64_t touch_due(void);
void touch_run(uint64_t now);

// ---- keys.c: the keyboard

struct xkb_keymap;
// What the letters that the person types are for. Input methods only see those of texts.
typedef enum { LETTERS_ARE_KEYS, LETTERS_ARE_TEXT, LETTERS_ARE_SECRET } Letters;
Letters keys_letters(const Window *w);
struct xkb_context *keys_context(void);
void keys_take_map(struct xkb_keymap *map);
// What each key types, for ui.KeyLayout. A change of it is a change of the look.
bool keys_layout(uint32_t *out, size_t count);
void keys_set_mods(Window *w, uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group);
void keys_set_repeat(int32_t each_second, int32_t delay_ms);
uint32_t keys_mods(void);
void keys_press(Window *w, uint32_t code, bool confirmed); // An xkb code. It repeats until the key is up.
void keys_release(Window *w, uint32_t code);
Key keys_named(uint32_t sym, uint32_t mods); // A key that nobody pressed.
// What a key does that no input method took.
void keys_enter(Window *w, Key key);
void keys_reach_app(Window *w, Key key); // Also one that a guest had first.
bool keys_is_insert(uint32_t sym);
bool keys_is_shortcut(Key key); // Whether the app may have a use for it that a page hasn't. A page has those for text.
void keys_drop(void); // The window lost the keyboard.
uint64_t keys_due(void);
void keys_run(uint64_t now);
// Some input methods commit what is marked and then give back the key that did it, as Korean ones do with Return.
// Where we aren't told which key that was, its time says it: the person pressed it before the commit came.
typedef struct {
    enum { MARKS_NONE, MARKS_SHOWN, MARKS_CLEARED, MARKS_COMMITTED } state;
    uint64_t since; // Of MARKS_CLEARED and MARKS_COMMITTED.
} Marks;
void marks_change(Marks *m, bool shows, bool commits, uint64_t now);
bool marks_confirmed(Marks *m, uint32_t pressed_ms, uint64_t now); // Asked once for each key. `pressed_ms` is its time of the system.

// ---- behind.c: what is typed behind a shortcut, until it is known who has the keyboard after it

typedef enum { BEHIND_PRESS, BEHIND_RELEASE, BEHIND_TEXT } BehindWhat;
void behind_sent(const Window *w);     // A guest looks at a shortcut.
void behind_returned(const Window *w); // It had no use for it, and the app looks at it.
// True when it has to wait. Then it goes its way again later.
bool behind_waits(const Window *w, BehindWhat what, Key key, const uint8_t *text, size_t size);
void behind_ends(Window *w); // Something has the keyboard now.
void behind_forget(const Window *w);
uint64_t behind_due(void);
void behind_run(uint64_t now);
void behind_turn(void); // The app goes on now.

// ---- guests.c: what the rest of the window asks it. Each bool says whether a guest took what happened.

// Where somebody can write now: the caret of the app, or that of the guest with the keyboard.
UiImeCursor window_caret(const Window *w);
void guests_focus(Window *w);       // `w->focus` changed.
bool guests_press(Window *w, Key key);
void guests_release(Window *w, Key key);
bool guests_type(Window *w, const uint8_t *text, size_t len);
bool guests_mark(Window *w, const uint8_t *text, size_t len, int32_t from, int32_t to);
// The pointer is at `w->at_x`. Without `may` something of the window's frame is there.
bool guests_move(Window *w, bool may);
bool guests_hold(const Window *w);
void guests_leave(Window *w);
bool guests_button(Window *w, uint32_t button, bool down);
void guests_turn(Window *w, bool forward); // The buttons at the side of a mouse.
bool guests_scroll(Window *w, bool precise, float dx, float dy);
// Whether a guest lies where the first finger comes down. It has all of them from then on, until the last one leaves.
bool guests_take_fingers(Window *w, float x, float y);
bool guests_have_fingers(const Window *w);
void guests_touch(Window *w, GuestFingerAct act, uint32_t id, float x, float y);
void guests_lose_fingers(Window *w);
void guests_greet(Window *w, float x, float y); // A finger picks the guest.
// A drag is at this place of the app, and one of a guest's own may be. False when no guest lies there, and one that it was
// over before has heard that it left.
bool guests_drag(Window *w, float x, float y, uint32_t ways, bool is_own);
// How the guest takes it, as one of the ways that are allowed.
DragWay guests_drag_way(void);
void guests_drag_ends(bool lands);
void guests_lent(uint32_t slot, DragWay way);
#define GUESTS_HAVE_NO_CURSOR UINT32_MAX
uint32_t guests_cursor(const Window *w);
// Keeps a frame of the app, and puts the guests into one.
void guests_keep(Window *w, const UiScene *scene, uint64_t flags);
void guests_draw(Window *w, UiScene *scene);
// Draws the windows again in which only a guest changed. `app_was_first`: the app just had its turn.
void guests_run(bool app_was_first);
void guests_forget(Window *w);
// What guests_listen() gave.
int guests_file(void);
void guests_ready(void);
