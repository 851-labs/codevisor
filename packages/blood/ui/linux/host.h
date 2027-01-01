// The windows of an app on Linux, for ../ui_host_abi.h. `host.c` has what all of them share: the table, the events that
// wait, the frame and the text. What a display does for a window is behind `kind`.
#pragma once
#include "../ui_ime.h"
#include "../ui_inbox.h"
#include "../ui_host_table.h"
#include "canvas.h"
#include <pthread.h>

typedef enum { WINDOW_STANDARD, WINDOW_PANEL, WINDOW_OVERLAY, WINDOW_AUXILIARY } WindowRole;
typedef enum { WINDOW_HIDDEN, WINDOW_SHOWN } WindowShown;
typedef enum { WINDOW_BLURRED, WINDOW_FOCUSED } WindowFocus;
// Which look a window has, and whose choice that is.
typedef enum { APPEARANCE_SYSTEM, APPEARANCE_LIGHT, APPEARANCE_DARK } WindowAppearance;
// The content color lies behind the first frame only once the app has asked for the look.
typedef enum { BACKDROP_CLEAR, BACKDROP_CONTENT } WindowBackdrop;

// Events that wait for the app, the oldest first. It grows, so none is lost.
typedef struct {
    HostEvent *events;
    uint32_t room, first, count;
} Inbox;

typedef struct {
    enum { PLACED_BY_SYSTEM, PLACED_BY_APP } by;
    float x, y; // PLACED_BY_APP
} WindowPlace;

typedef struct Window {
    uint64_t handle;
    WindowRole role;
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
    UiImeCursor caret;
    UiImeBuf preedit;
    UiImeCommitQueue commits;
    UiTextSpot *spots;
    uint32_t spot_count;

    UiSurfaceKind kind;
} Window;

#define BORROW(var, host) UI_HOST_BORROW(Window, var, &g_windows, host)
extern UiHostTable g_windows;

// Any thread. Adds an event and wakes whoever waits for one.
void window_push(Window *w, HostEvent event);
// Asks the app to draw the window again.
void window_repaint(Window *w);
// Gives it another size, and the canvas with it. The app learns of it from an event, unless it asked for that size.
bool window_resize(Window *w, int32_t w_16, int32_t h_16);

// probe.c: the clocks and what is known of each frame.
uint64_t host_now(void);
bool host_clock_stands(void);
UiPicturesCome host_pictures(void);
void probe_frame(UiRenderer *renderer);

// watch.c
void watches_forget(uint64_t host);
