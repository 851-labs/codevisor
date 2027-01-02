// The windows of an app on Linux, for ../ui_host_abi.h. `host.c` has what all of them share: the table, the events that
// wait, the frame and the text. What a display does for a window is behind `kind`.
#pragma once
#include "../ui_ime.h"
#include "../ui_inbox.h"
#include "../ui_host_table.h"
#include "../touch.h"
#include "canvas.h"
#include <pthread.h>

typedef enum { WINDOW_STANDARD, WINDOW_PANEL, WINDOW_OVERLAY, WINDOW_AUXILIARY } WindowRole;
typedef enum { WINDOW_HIDDEN, WINDOW_SHOWN } WindowShown;
typedef enum { WINDOW_BLURRED, WINDOW_FOCUSED } WindowFocus;
// Which look a window has, and whose choice that is.
typedef enum { APPEARANCE_SYSTEM, APPEARANCE_LIGHT, APPEARANCE_DARK } WindowAppearance;
// The content color lies behind the first frame only once the app has asked for the look.
typedef enum { BACKDROP_CLEAR, BACKDROP_CONTENT } WindowBackdrop;

// The flags of blood_ui_look(), as in ../look.blood.
enum {
    LOOK_DARK = 1, LOOK_CONTRAST = 2, LOOK_REDUCE_MOTION = 4, LOOK_REDUCE_TRANSPARENCY = 8, LOOK_OVERLAY_SCROLLERS = 16,
    LOOK_KEY = 64, LOOK_ACTIVE = 128, LOOK_KEYBOARD_NAVIGATION = 256, LOOK_DIFFERENTIATE = 512, LOOK_NO_BUTTONS = 1024,
};

// Events that wait for the app, the oldest first. It grows, so none is lost.
typedef struct {
    HostEvent *events;
    uint32_t room, first, count;
} Inbox;

typedef struct {
    enum { PLACED_BY_SYSTEM, PLACED_BY_APP } by;
    float x, y; // PLACED_BY_APP
} WindowPlace;

// What of the screen a window takes up. One that fills something has no corners and no shadow.
typedef enum { FILLS_NOTHING, FILLS_TILE, FILLS_WORKSPACE, FILLS_SCREEN } WindowFill;
typedef struct {
    enum {
        PACE_FREE,
        PACE_WAITS,        // A frame is on its way to the screen. What happens meanwhile belongs to the next one.
        PACE_UNSEEN,       // None came back for long, so nobody sees the window.
        PACE_UNSEEN_STALE, // And the app drew since.
    } state;
    uint64_t since; // PACE_WAITS
} WindowPace;
// What the system can't do with a window. What it can't do has no button.
enum { LACKS_MINIMIZE = 1, LACKS_MAXIMIZE = 2, LACKS_SHADOW = 4 };
// Whether the app wants to draw each time the screen can show something new.
typedef enum { TICKS_REST, TICKS_RUN } WindowTicks;
typedef struct {
    enum {
        PRESS_NONE,
        PRESS_APP,
        PRESS_APP_TWICE, // Soon after and close to one before.
        PRESS_TWICE_OVER, // It is up again, and the app hasn't said yet what was there.
        PRESS_BUTTON, // On a button of the frame.
        PRESS_TITLE,  // On what moves the window. It does once the pointer has gone a little way.
        PRESS_TITLE_DONE, // The system took it, or a double click did something.
        PRESS_ASIDE,  // On the app, with another button than the left one.
    } state;
    int button; // PRESS_BUTTON: a FramePart. PRESS_ASIDE: a UI_BUTTON_*.
    float x, y; // Where the left button went down last, and when.
    uint64_t ns;
} WindowPress;
typedef struct {
    enum { GLIDE_NONE, GLIDE_FOLLOWS, GLIDE_RUNS } state; // With the fingers, and on its own after them.
    float vx, vy; // Points in a second.
    float rest_x, rest_y; // Less than a sixteenth of a point, which no event can say.
    uint64_t last, next;
} WindowGlide;
typedef struct Desktop Desktop;
typedef struct WindowGuests WindowGuests;

// A piece of a panel, in points.
typedef struct { float x, y, w, h, radius; } PanelPart;
enum { PANEL_PARTS_MAX = 4 };

typedef struct Window {
    uint64_t handle;
    WindowRole role;
    bool in_parts;
    uint8_t part_n;
    PanelPart parts[PANEL_PARTS_MAX];
    WindowShown shown;
    WindowFocus focus;
    WindowAppearance appearance;
    WindowBackdrop backdrop;
    WindowPlace place;
    bool light;
    int32_t w_16, h_16;       // Its size in sixteenths of a point.
    float min_w, min_h;       // In points.
    float scale, ui_scale;    // Pixels to a point of the display, and how large the person wants everything.
    uint32_t cursor;
    UiCanvas *canvas;
    uint64_t images[UI_MAX_IMAGES / 64u]; // The numbers in use.

    pthread_mutex_t mu; // Guards what is below. Any thread posts.
    Inbox inbox;
    int wake;           // An eventfd that `poll` waits on.
    enum { SLEEPS_ALONE, SLEEPS_WITH_DESKTOP } sleeps; // With the desktop `wake` belongs to all who do.
    UiImeCursor caret;
    UiImeBuf preedit;
    UiImeCommitQueue commits;
    UiTextSpot *spots;
    uint32_t spot_count;

    UiSurfaceKind kind;
    // The rest is for a window on a screen.
    const Desktop *desktop;
    void *native;
    char *title;
    struct Tree *tree; // What screen readers find in it, kept whether or not one runs.
    struct { bool saved; int x, y; } panel_origin;
    char place_name[64]; // Under which its size is kept, or empty.
    uint32_t lacks;
    WindowFill fill;
    int32_t free_w_16, free_h_16; // Its size while it fills nothing.
    WindowPace pace;
    WindowTicks ticks;
    WindowPress press;
    WindowGlide glide;
    struct { Touch now; uint32_t fingers; uint64_t since; } touch; // How many are down in it, and when the first came.
    uint32_t held;    // Buttons of the pointer that are down, a bit for each.
    int hover;        // The FramePart under the pointer.
    float at_x, at_y; // The pointer.
    uint32_t shape;   // The cursor that shows now.
    WindowGuests *guests; // See guests.c. NULL until the app has a place for one.
} Window;

#define BORROW(var, host) UI_HOST_BORROW(Window, var, &g_windows, host)
extern UiHostTable g_windows;

// Somebody started the app again, with this token for it or "".
void app_reopens(const char *token);
// Any thread. Adds an event and wakes whoever waits for one.
void window_push(Window *w, HostEvent event);
// Draws a frame: what the app made, and around and in it what is the window's own.
uint64_t window_present(Window *w, const UiScene *app, uint64_t flags);
void blood_linux_wake(void);
// Asks the app to draw the window again.
void window_repaint(Window *w);
// Gives it another size, and the canvas with it. The app learns of it from an event, unless it asked for that size.
bool window_resize(Window *w, int32_t w_16, int32_t h_16);
// The same without a limit, for a size that the system gave.
bool window_take_size(Window *w, int32_t w_16, int32_t h_16);
bool window_has_events(Window *w);
// Tells every app which glass lies over something dark now. True while the GPU still finds out about more.
bool windows_take_glass(void);
#define GPU_NAP_NS 4000000uLL // While the GPU works on what we asked.

// probe.c: the clocks and what is known of each frame.
uint64_t blood_ui_probe_clock(void);
uint64_t host_now(void);
bool host_clock_stands(void);
UiPicturesCome host_pictures(void);
void probe_frame_starts(UiRenderer *renderer);
void probe_frame(UiRenderer *renderer, bool on_screen);
void probe_drawn(UiRenderer *renderer); // Takes what the GPU said about the last frames.
void probe_shown(const UiRenderer *renderer); // The last frame of a window is on the screen.

// watch.c
void watches_forget(uint64_t host);
