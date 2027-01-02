// Windows on a screen: which system shows them, what it tells them, and when the next frame of each is due.
#define _GNU_SOURCE
#include "a11y.h"
#include "bus.h"
#include "drag.h"
#include "portal.h"
#include <errno.h>
#include <math.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/stat.h>
#include <unistd.h>

#define PRESENT_TICKS 1uLL // The app moves something, and wants to draw as often as the screen shows.
#define UNSEEN_NS 100000000uLL // A screen that took a frame would have shown it long before.

// The one that all windows are on, once there is a window.
static const Desktop *shared;
static enum { CONNECTION_GOOD, CONNECTION_LOST } connection;
static int shared_wake = -1;
static atomic_bool nudged; // A worker has something for the app.
static atomic_bool told_to_end; // By SIGTERM, which is all that a session says when the person logs out.
static uint64_t used_last; // The window that had the keyboard last.

// ---- Opening

static const Desktop *connect_any(void) {
    if (!shared && !(shared = wayland_connect())) shared = x11_connect();
    return shared;
}
// Any thread can get the signal, and a handler may call very little.
static void note_end(int number) {
    const int before = errno;
    (void)number;
    atomic_store(&told_to_end, true);
    (void)eventfd_write(shared_wake, 1u);
    errno = before;
}
// Without a handler the process would end at once, with what isn't saved yet.
static void take_end_signal(void) {
    struct sigaction take = { .sa_handler = note_end, .sa_flags = SA_RESTART };
    (void)sigemptyset(&take.sa_mask);
    (void)sigaction(SIGTERM, &take, NULL);
}
void desktop_joins(Window *w) {
    if (shared_wake < 0 && (shared_wake = eventfd(0u, EFD_CLOEXEC | EFD_NONBLOCK)) >= 0) take_end_signal();
    w->wake = shared_wake;
    w->sleeps = SLEEPS_WITH_DESKTOP;
}
bool desktop_open(Window *w, UiSurface *surface) {
    w->desktop = connect_any();
    if (!w->desktop) {
        (void)fputs("No screen to open a window on: neither Wayland nor X11 answers. --headless works without one.\n", stderr);
        return false;
    }
    desktop_joins(w);
    w->shape = UINT32_MAX;
    w->free_w_16 = w->w_16;
    w->free_h_16 = w->h_16;
    w->kind = w->desktop == &wayland_desktop ? UI_WAYLAND : UI_X11;
    settings_ask();
    return shared_wake >= 0 && w->desktop->open(w, surface);
}
void desktop_close(Window *w) {
    input_forget(w);
    portal_forget(w->handle);
    drag_forget(w->handle);
    a11y_closes(w);
    if (w->native) w->desktop->close(w);
    free(w->title);
}

// The windows hear it, and so does the app itself, which has no canvas and decides what comes of it.
static bool quits(void *window, void *context) {
    const Window *w = window;
    (void)context;
    if (w->desktop || !w->canvas) window_push(window, (HostEvent){ .kind = UI_INBOX_EV_QUIT, .mods = UI_QUIT_APP, .t_ns = host_now() });
    return false;
}
void desktop_lost(void) {
    if (connection == CONNECTION_LOST) return;
    connection = CONNECTION_LOST;
    (void)fputs("The screen went away.\n", stderr);
    (void)ui_host_table_for_each(&g_windows, quits, NULL);
}

// ---- What the system says

static bool stands_open(void *window, void *handle) {
    const Window *w = window;
    if (!w->desktop || w->shown != WINDOW_SHOWN || w->role != WINDOW_STANDARD) return false;
    *(uint64_t *)handle = w->handle;
    return w->handle == used_last;
}
bool desktop_rises(const char *token) {
    uint64_t handle = 0;
    (void)ui_host_table_for_each(&g_windows, stands_open, &handle);
    BORROW(w, handle);
    if (w) w->desktop->raise(w, token);
    return w;
}

static bool is_in_use(void *window, void *handle) {
    const Window *w = window;
    if (w->desktop && w->desktop->lets_start && w->shown == WINDOW_SHOWN && w->focus == WINDOW_FOCUSED) *(uint64_t *)handle = w->handle;
    return *(uint64_t *)handle != 0u;
}
bool desktop_asks_token(void) {
    uint64_t handle = 0;
    (void)ui_host_table_for_each(&g_windows, is_in_use, &handle);
    BORROW(w, handle);
    if (w) w->desktop->lets_start(w);
    return w;
}

void window_lies(Window *w, float width, float height, WindowFill fill) {
    const float zoom = window_zoom(w);
    const int32_t w_16 = (int32_t)lroundf(width * 16.0f / zoom), h_16 = (int32_t)lroundf(height * 16.0f / zoom);
    const bool filled = w->fill != fill, sized = w->w_16 != w_16 || w->h_16 != h_16;
    w->fill = fill;
    if (fill == FILLS_NOTHING) {
        w->free_w_16 = w_16;
        w->free_h_16 = h_16;
    }
    if (filled) window_push(w, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
    if (!filled && !sized) return;
    (void)window_take_size(w, w_16, h_16);
    window_repaint(w);
}
void window_scales(Window *w, float scale) {
    if (!(scale > 0.0f) || scale > 8.0f || fabsf(w->scale - scale) < 0.001f) return;
    w->scale = scale;
    (void)window_take_size(w, w->w_16, w->h_16);
    w->shape = UINT32_MAX;
    window_repaint(w);
}
void window_focus(Window *w, WindowFocus focus) {
    if (w->focus == focus) return;
    w->focus = focus;
    if (focus == WINDOW_FOCUSED) used_last = w->handle;
    guests_focus(w);
    window_push(w, (HostEvent){ .kind = focus == WINDOW_FOCUSED ? UI_EV_FOCUS : UI_EV_BLUR, .t_ns = host_now() });
    window_push(w, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = host_now() });
    a11y_focus(w);
}
void window_seen(Window *w) {
    const bool stale = w->pace.state == PACE_UNSEEN_STALE;
    w->pace.state = PACE_FREE;
    probe_shown(ui_canvas_renderer(w->canvas));
    if (stale) window_repaint(w);
    if (w->ticks == TICKS_RUN) window_push(w, (HostEvent){ .kind = UI_INBOX_EV_TICK, .t_ns = host_now() });
}

// ---- Input methods

void window_types(Window *w, const uint8_t *text, size_t len) {
    if (!len || ui_utf8_clamp(text, len, len) != len || guests_type(w, text, len)) return;
    pthread_mutex_lock(&w->mu);
    const bool marked = w->preedit.len > 0u;
    ui_ime_buf_clear(&w->preedit);
    const uint32_t queued = ui_ime_commit_queue_push(&w->commits, text, len);
    pthread_mutex_unlock(&w->mu);
    if (marked) window_push(w, (HostEvent){ .kind = UI_EV_PREEDIT, .t_ns = host_now() });
    if (queued) window_push(w, (HostEvent){ .kind = UI_EV_COMMIT, .mods = marked ? UI_COMMIT_COMPOSED : 0u, .a = (int32_t)queued, .b = (int32_t)ui_utf8_first_scalar(text, len), .t_ns = host_now() });
}
void window_marks(Window *w, const uint8_t *text, size_t len, int32_t begin, int32_t end) {
    if (guests_mark(w, text, len, begin, end)) return;
    pthread_mutex_lock(&w->mu);
    const bool had = w->preedit.len > 0u;
    if (len) (void)ui_ime_buf_set(&w->preedit, text, len); else ui_ime_buf_clear(&w->preedit);
    const int32_t n = (int32_t)w->preedit.len;
    pthread_mutex_unlock(&w->mu);
    if (!had && !n) return;
    // A caret that the input method hides is at the end for us.
    if (begin < 0 || begin > n) begin = n;
    if (end < 0 || end > n) end = n;
    window_push(w, (HostEvent){ .kind = UI_EV_PREEDIT, .mods = (uint32_t)n, .a = begin < end ? begin : end, .b = begin < end ? end : begin, .t_ns = host_now() });
}

// ---- Frames

WindowTurn desktop_frame(Window *w, uint64_t flags) {
    if (w->shown == WINDOW_HIDDEN || flags & UI_PRESENT_OFFSCREEN || connection == CONNECTION_LOST) return TURN_OFFSCREEN;
    w->ticks = flags & PRESENT_TICKS ? TICKS_RUN : TICKS_REST;
    if (w->pace.state == PACE_UNSEEN || w->pace.state == PACE_UNSEEN_STALE) {
        w->pace.state = PACE_UNSEEN_STALE;
        return TURN_NONE;
    }
    w->desktop->frame(w);
    return TURN_SHOWN;
}
void desktop_framed(Window *w, bool drawn) {
    if (drawn) w->pace = (WindowPace){ .state = PACE_WAITS, .since = blood_ui_probe_clock() };
    else w->desktop->no_frame(w);
}

// ---- Sleeping

typedef struct { uint64_t now, due; bool news, waits; } Round;
static bool look_around(void *window, void *round) {
    Window *w = window;
    Round *r = round;
    if (!w->desktop) return false;
    if (w->pace.state == PACE_WAITS) {
        const uint64_t over = w->pace.since + UNSEEN_NS;
        if (over > r->now) {
            if (over < r->due) r->due = over;
            r->waits = true;
            return false;
        }
        w->pace.state = PACE_UNSEEN;
    }
    if (window_has_events(w)) r->news = true;
    return false;
}
bool desktop_withholds(const Window *w) { return w->desktop && w->pace.state == PACE_WAITS; }

void desktop_sleep(uint64_t ms) {
    const uint64_t end = blood_ui_probe_clock() + ms * 1000000uLL;
    a11y_settle();
    for (bool app_was_first = true;; app_was_first = false) {
        bus_handle();
        outside_serve();
        if (atomic_exchange(&told_to_end, false)) (void)ui_host_table_for_each(&g_windows, quits, NULL);
        const bool glass = windows_take_glass();
        input_run(blood_ui_probe_clock());
        // A page that moves all the time would otherwise always have a frame on its way, and the workers never their turn.
        if (app_was_first || !atomic_load(&nudged)) guests_run(app_was_first);
        Round r = { .now = blood_ui_probe_clock(), .due = end };
        (void)ui_host_table_for_each(&g_windows, look_around, &r);
        const uint64_t timer = input_due();
        if (timer < r.due) r.due = timer;
        if (glass && r.now + GPU_NAP_NS < r.due) r.due = r.now + GPU_NAP_NS;
        // What a worker has is for every window, and one that waits for its frame couldn't show it.
        const bool ends = r.news || (!r.waits && atomic_exchange(&nudged, false)) || r.now >= end;
        const uint64_t left = ends || r.due <= r.now ? 0u : r.due - r.now;
        struct pollfd on[3 + BUS_COUNT] = { { .fd = shared_wake, .events = POLLIN }, { .fd = -1 }, { .fd = guests_file(), .events = POLLIN } };
        bus_sleeps(on + 3);
        if (shared && connection == CONNECTION_GOOD) on[1] = shared->sleeps();
        // Reading may have told a window something already, and that wrote to `shared_wake`.
        const struct timespec nap = { (time_t)(left / 1000000000uLL), (long)(left % 1000000000uLL) };
        const int n = ppoll(on, 3u + BUS_COUNT, &nap, NULL);
        if (on[1].fd >= 0) shared->slept(n > 0 ? on[1].revents : 0);
        bool said = false;
        for (uint32_t i = 3u; n > 0 && i < 3u + BUS_COUNT; i++) said = said || on[i].revents;
        if (said) bus_read();
        if (n > 0 && on[2].revents) guests_ready();
        eventfd_t seen;
        if (n > 0 && on[0].revents) (void)eventfd_read(shared_wake, &seen);
        if (ends) { behind_turn(); return; }
    }
}
void desktop_nudge(void) {
    if (shared_wake < 0) return;
    atomic_store(&nudged, true);
    (void)eventfd_write(shared_wake, 1u);
}

// ---- Where a window was

// A line for each kind of window: its name, its size in points, and whether it filled the workspace.
static bool places_path(char *out, size_t cap, bool make) {
    const char *state = getenv("XDG_STATE_HOME"), *home = getenv("HOME");
    const bool own = state && *state == '/';
    if (!own && (!home || *home != '/')) return false;
    char folder[3072];
    const int n = snprintf(folder, sizeof folder, "%s%s/" APP_ID, own ? state : home, own ? "" : "/.local/state");
    if (n < 0 || (size_t)n >= sizeof folder) return false;
    for (char *at = folder + 1; make && *at; at++) {
        if (*at != '/') continue;
        *at = 0;
        (void)mkdir(folder, 0700);
        *at = '/';
    }
    if (make) (void)mkdir(folder, 0700);
    const int m = snprintf(out, cap, "%s/windows", folder);
    return m > 0 && (size_t)m < cap;
}
typedef struct { char name[64]; int width, height, filled, x, y; bool located; } Place;
static uint32_t read_places(Place *all, uint32_t cap) {
    char path[4096];
    FILE *f = places_path(path, sizeof path, false) ? fopen(path, "re") : NULL;
    uint32_t n = 0u;
    char line[160];
    while (f && n < cap && fgets(line, sizeof line, f)) {
        Place saved = { 0 };
        const int fields = sscanf(line, "%63s %d %d %d %d %d", saved.name, &saved.width, &saved.height, &saved.filled, &saved.x, &saved.y);
        if (fields != 4 && fields != 6) continue;
        saved.located = fields == 6;
        all[n++] = saved;
    }
    if (f) (void)fclose(f);
    return n;
}
uint64_t blood_ui_remember_place(uint64_t host, const uint8_t *name, uint64_t len, const uint8_t *former, uint64_t former_len) {
    (void)former; (void)former_len; // No version before this one ran here.
    BORROW(w, host);
    Place all[32];
    if (!w || !w->desktop || !name || !len || len >= sizeof w->place_name) return 0;
    for (uint64_t i = 0; i < len; i++) w->place_name[i] = name[i] > ' ' && name[i] < 127 ? (char)name[i] : '_';
    w->place_name[len] = 0;
    const uint32_t n = read_places(all, 32u);
    for (uint32_t i = 0; i < n; i++) {
        if (strcmp(all[i].name, w->place_name)) continue;
        if (w->role == WINDOW_PANEL) {
            w->panel_origin.saved = all[i].located;
            w->panel_origin.x = all[i].x;
            w->panel_origin.y = all[i].y;
            return 0;
        }
        if (all[i].width < 100 || all[i].height < 100 || all[i].width > 16384 || all[i].height > 16384) continue;
        // The screen may be smaller than the one the window was on.
        DisplayMetrics on = { 0 };
        const float zoom = window_zoom(w);
        if (w->desktop->display(w, false, &on)) {
            all[i].width = (int)fminf((float)all[i].width, on.visible[2] / zoom);
            all[i].height = (int)fminf((float)all[i].height, on.visible[3] / zoom);
        }
        (void)window_resize(w, all[i].width * 16, all[i].height * 16);
        w->free_w_16 = w->w_16;
        w->free_h_16 = w->h_16;
        if (all[i].filled) w->fill = FILLS_WORKSPACE;
        return (uint64_t)(w->w_16 / 16) << 32 | (uint64_t)(w->h_16 / 16);
    }
    return 0;
}
void desktop_keep_place(const Window *w) {
    if (!w->place_name[0]) return;
    Place all[32];
    char path[4096], next[4112];
    uint32_t n = read_places(all, 31u), at = 0u;
    while (at < n && strcmp(all[at].name, w->place_name)) at++;
    if (at == n) n++;
    all[at] = (Place){ .width = w->free_w_16 / 16, .height = w->free_h_16 / 16, .filled = w->fill == FILLS_WORKSPACE };
    if (w->role == WINDOW_PANEL && w->panel_origin.saved) {
        all[at].located = true;
        all[at].x = w->panel_origin.x;
        all[at].y = w->panel_origin.y;
    }
    memcpy(all[at].name, w->place_name, sizeof all[at].name);
    if (!places_path(path, sizeof path, true)) return;
    (void)snprintf(next, sizeof next, "%s.%d", path, (int)getpid());
    FILE *f = fopen(next, "we");
    bool good = f != NULL;
    for (uint32_t i = 0; good && i < n; i++) {
        const Place *p = &all[i];
        good = fprintf(f, "%s %d %d %d", p->name, p->width, p->height, p->filled) > 0;
        if (good && p->located) good = fprintf(f, " %d %d", p->x, p->y) > 0;
        if (good) good = fputc('\n', f) != EOF;
    }
    if (f) good = fclose(f) == 0 && good;
    if (!good || rename(next, path) != 0) (void)unlink(next);
}
