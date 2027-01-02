#define _GNU_SOURCE
#include "a11y.h"
#include "tray.h"
#include <malloc.h>
#include <errno.h>
#include <math.h>
#include <poll.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/eventfd.h>
#include <unistd.h>

enum {
    LARGEST_16 = 16384 * 16, SMALLEST_16 = 10 * 16, LONGEST_WAIT_MS = 2000,
};
#define LOOK_READ (1uLL << 31)
#define CONTENT_LIGHT 0xFFFFFFFFu
#define CONTENT_DARK 0x1E1E1EFFu
#define CAPABILITIES (UI_CAP_TRIS | UI_CAP_ICONS | UI_CAP_GLASS | UI_CAP_EXTERNAL_TEX | UI_CAP_UI_SCALE | UI_CAP_PANEL_ORIGIN \
    | UI_CAP_LAYER_OVERLAY | UI_CAP_A11Y | UI_CAP_IME | UI_CAP_QUAD_FROST | UI_CAP_DRAWN_MENUS | UI_CAP_DRAWN_ALERTS \
    | UI_CAP_SELECTED_TEXT)

UiHostTable g_windows = UI_HOST_TABLE_INIT;
// The callback of blood_ui_poll_live runs on this thread now. It may not poll.
static _Thread_local bool lives;

// ---- Events

static HostEvent *event_at(Inbox *in, uint32_t i) { return &in->events[(in->first + i) % in->room]; }

static bool inbox_add(Inbox *in, HostEvent e) {
    HostEvent *last = in->count ? event_at(in, in->count - 1u) : NULL;
    // Only the newest size and place of the pointer matter, unless something happened in between.
    const bool newest = e.kind == UI_INBOX_EV_RESIZE || e.kind == UI_INBOX_EV_MOVE || e.kind == UI_INBOX_EV_TICK || e.kind == UI_EV_LOOK;
    if (newest && last && last->kind == e.kind && last->mods == e.mods) {
        *last = e;
        return true;
    }
    if (in->count == in->room) {
        const uint32_t room = in->room ? in->room * 2u : 64u;
        HostEvent *grown = malloc(room * sizeof *grown);
        if (!grown) return false;
        for (uint32_t i = 0; i < in->count; i++) grown[i] = *event_at(in, i);
        free(in->events);
        *in = (Inbox){ .events = grown, .room = room, .count = in->count };
    }
    *event_at(in, in->count++) = e;
    return true;
}
static bool inbox_take(Inbox *in, HostEvent *out) {
    if (!in->count) return false;
    *out = *event_at(in, 0u);
    in->first = (in->first + 1u) % in->room;
    in->count--;
    return true;
}

// The app itself, beside its windows (../host/app.blood): one without a canvas, whose inbox works like theirs.
static _Atomic uint64_t app_host;

static bool push(Window *w, HostEvent e) {
    pthread_mutex_lock(&w->mu);
    const bool added = inbox_add(&w->inbox, e);
    pthread_mutex_unlock(&w->mu);
    (void)eventfd_write(w->wake, 1u);
    // While the app has windows, it sleeps with them.
    if (w->handle && w->handle == app_host) desktop_nudge();
    return added;
}
void window_push(Window *w, HostEvent e) { (void)push(w, e); }
void window_repaint(Window *w) { window_push(w, (HostEvent){ .kind = UI_INBOX_EV_RESIZE, .a = w->w_16, .b = w->h_16, .t_ns = host_now() }); }

uint64_t blood_ui_post_event(uint64_t host, uint64_t kind, uint64_t mods, int64_t a, int64_t b) {
    BORROW(w, host);
    return w && push(w, (HostEvent){ .kind = (uint32_t)kind, .mods = (uint32_t)mods, .a = (int32_t)a, .b = (int32_t)b, .t_ns = host_now() });
}

// Tells the app which glass now lies over something dark or bright, as far as the GPU has found out. True while there
// is more to come, which nothing wakes us for.
static bool take_glass(Window *w) {
    if (!w->canvas) return false;
    UiRenderer *r = ui_canvas_renderer(w->canvas);
    // A stopped clock is one that somebody moves by hand, who wants the same steps from a slow GPU as from a fast one.
    if (host_clock_stands()) ui_renderer_wait(r);
    UiGlassTurn turns[16];
    const uint32_t n = ui_renderer_glass(r, turns, 16u);
    for (uint32_t i = 0; i < n; i++) window_push(w, (HostEvent){ .kind = UI_EV_GLASS, .a = (int32_t)turns[i].slot, .b = turns[i].dark, .t_ns = host_now() });
    const bool waits = ui_renderer_pending(r, 0) != 0u;
    probe_drawn(r);
    return waits;
}
static bool take_glass_of(void *window, void *waits) {
    if (take_glass(window)) *(bool *)waits = true;
    return false;
}

bool windows_take_glass(void) {
    bool waits = false;
    (void)ui_host_table_for_each(&g_windows, take_glass_of, &waits);
    return waits;
}
bool window_has_events(Window *w) {
    pthread_mutex_lock(&w->mu);
    const bool has = w->inbox.count > 0u;
    pthread_mutex_unlock(&w->mu);
    return has;
}

static void sleep_until_news(Window *w, uint64_t ms) {
    const uint64_t most = ms < LONGEST_WAIT_MS ? ms : LONGEST_WAIT_MS, gpu_nap = GPU_NAP_NS / 1000000uLL;
    if (w->sleeps == SLEEPS_WITH_DESKTOP) { desktop_sleep(!w->desktop && window_has_events(w) ? 0u : most); return; }
    for (uint64_t left = most;;) {
        const bool waits = windows_take_glass();
        const bool has = window_has_events(w);
        const uint64_t nap = has ? 0u : waits && left > gpu_nap ? gpu_nap : left;
        struct pollfd on[] = { { .fd = w->wake, .events = POLLIN }, { .fd = guests_file(), .events = POLLIN } };
        eventfd_t seen;
        const bool any = poll(on, 2u, (int)nap) > 0;
        if (any && on[1].revents) guests_ready();
        if (any && on[0].revents) (void)eventfd_read(w->wake, &seen);
        else if ((left -= nap) && !has) continue;
        return;
    }
}
static uint64_t take_events(Window *w, HostEvent *out, uint64_t cap) {
    uint64_t n = 0;
    if (desktop_withholds(w)) return 0;
    pthread_mutex_lock(&w->mu);
    while (n < cap && inbox_take(&w->inbox, &out[n])) n++;
    pthread_mutex_unlock(&w->mu);
    return n;
}

uint64_t blood_ui_poll_live(uint64_t host, uint64_t wait_ms, HostEvent *out, uint64_t cap, UiLiveEventFn on_live, uint64_t context) {
    if ((!out && cap) || lives) return 0;
    BORROW(w, host);
    if (!w) return 0;
    // With room for none it is only the time for the system that the app gives.
    sleep_until_news(w, wait_ms);
    if (!on_live) return take_events(w, out, cap);
    uint64_t n = 0;
    // Not those that the callback adds, or this could go on for ever.
    pthread_mutex_lock(&w->mu);
    uint32_t left = w->inbox.count;
    pthread_mutex_unlock(&w->mu);
    for (; left && n < cap; left--) {
        HostEvent e;
        if (!take_events(w, &e, 1u)) break;
        if (e.kind == UI_INBOX_EV_RESIZE) {
            if (w->kind == UI_HEADLESS && window_resize(w, e.a, e.b)) {
                e.a = w->w_16;
                e.b = w->h_16;
            }
            lives = true;
            const uint64_t done = on_live(host, &e, context);
            lives = false;
            if (done) continue;
        }
        out[n++] = e;
    }
    return n;
}
uint64_t blood_ui_poll(uint64_t host, uint64_t wait_ms, HostEvent *out, uint64_t cap) { return blood_ui_poll_live(host, wait_ms, out, cap, NULL, 0u); }
// Without a desktop nothing else listens to what web pages say.
static void hear_guests(int ms) {
    struct pollfd on = { .fd = guests_file(), .events = POLLIN };
    if (poll(&on, 1u, ms) > 0) guests_ready();
}
uint64_t blood_ui_drain(uint64_t host, HostEvent *out, uint64_t cap) {
    BORROW(w, host);
    if (!w || !out) return 0;
    if (w->kind == UI_HEADLESS) hear_guests(0);
    if (w->canvas && w->kind == UI_HEADLESS) ui_renderer_wait(ui_canvas_renderer(w->canvas));
    (void)take_glass(w);
    return take_events(w, out, cap);
}

static bool has_events(void *window, void *context) {
    (void)context;
    return window_has_events(window);
}
void blood_ui_wait(uint64_t wait_ms) {
    if (!wait_ms || lives || ui_host_table_for_each(&g_windows, has_events, NULL)) return;
    hear_guests((int)(wait_ms < LONGEST_WAIT_MS ? wait_ms : LONGEST_WAIT_MS));
}

// ---- A window

static UiExtent extent_of(const Window *w) {
    const float scale = w->scale * window_zoom(w);
    return (UiExtent){
        .width_px = (uint32_t)fmaxf(1.0f, roundf((float)w->w_16 * scale / 16.0f)), .height_px = (uint32_t)fmaxf(1.0f, roundf((float)w->h_16 * scale / 16.0f)),
        .scale = scale, .margin_px = (uint32_t)lroundf(frame_margin(w) * w->scale),
    };
}
static int32_t side_16(int32_t want, float least) {
    const int32_t lowest = least > 0.0f ? (int32_t)ceilf(least) * 16 : SMALLEST_16;
    return want < lowest ? lowest : want > LARGEST_16 ? LARGEST_16 : want;
}
bool window_resize(Window *w, int32_t w_16, int32_t h_16) { return window_take_size(w, side_16(w_16, w->min_w), side_16(h_16, w->min_h)); }
bool window_take_size(Window *w, int32_t w_16, int32_t h_16) {
    w->w_16 = side_16(w_16, 0.0f);
    w->h_16 = side_16(h_16, 0.0f);
    // The app hasn't heard of the last size yet, and would lay out for one that is gone.
    pthread_mutex_lock(&w->mu);
    for (uint32_t i = 0; i < w->inbox.count; i++) {
        HostEvent *e = event_at(&w->inbox, i);
        if (e->kind == UI_INBOX_EV_RESIZE && !e->mods) {
            e->a = w->w_16;
            e->b = w->h_16;
        }
    }
    pthread_mutex_unlock(&w->mu);
    return ui_canvas_resize(w->canvas, extent_of(w));
}

static void picture_arrived(void *window) { window_repaint(window); }

static void destroy(void *window) {
    Window *w = window;
    watches_forget(w->handle);
    guests_forget(w);
    ui_canvas_destroy(w->canvas);
    if (w->desktop) desktop_close(w);
    if (w->wake >= 0 && w->sleeps == SLEEPS_ALONE) close(w->wake);
    free(w->inbox.events);
    free(w->spots);
    ui_ime_buf_free(&w->preedit);
    ui_ime_commit_queue_free(&w->commits);
    pthread_mutex_destroy(&w->mu);
    free(w);
}
static void wake(void *window) { (void)eventfd_write(((Window *)window)->wake, 1u); }

static WindowRole role_of(uint64_t kind) {
    switch (kind & UI_WINDOW_KIND_MASK) {
        case UI_WINDOW_FLOATING_PANEL: return WINDOW_PANEL;
        case UI_WINDOW_OVERLAY_HUD: return WINDOW_OVERLAY;
        default: return kind & UI_WINDOW_AUXILIARY ? WINDOW_AUXILIARY : WINDOW_STANDARD;
    }
}

// A large block goes back to the system as soon as it is free. By itself glibc stops doing so once it has seen a few of
// them, and a long list that grew leaves all its earlier sizes behind. No frame takes a block of this size.
static void return_large_blocks(void) {
#ifdef M_MMAP_THRESHOLD
    (void)mallopt(M_MMAP_THRESHOLD, 1 << 20);
#endif
}
uint64_t blood_ui_open(uint64_t w_pt, uint64_t h_pt, const uint8_t *title, uint64_t title_len, uint64_t kind) {
    return_large_blocks();
    const bool headless = kind & UI_WINDOW_HEADLESS_DAEMON;
    Window *w = calloc(1, sizeof *w);
    if (!w) return 0;
    *w = (Window){
        .in_parts = (kind & UI_WINDOW_IN_PARTS) != 0u,
        .role = role_of(kind), .shown = kind & UI_WINDOW_START_HIDDEN ? WINDOW_HIDDEN : WINDOW_SHOWN, .focus = headless ? WINDOW_FOCUSED : WINDOW_BLURRED,
        .light = kind & UI_WINDOW_LIGHT, .scale = kind & UI_WINDOW_SCALE_1X ? 1.0f : 2.0f, .ui_scale = 1.0f, .kind = UI_HEADLESS,
        .w_16 = side_16((int32_t)(w_pt < 16384u ? w_pt : 16384u) * 16, 0.0f), .h_16 = side_16((int32_t)(h_pt < 16384u ? h_pt : 16384u) * 16, 0.0f),
        .wake = -1,
    };
    pthread_mutex_init(&w->mu, NULL);
    UiSurface surface = { .kind = UI_HEADLESS };
    if (headless) w->wake = eventfd(0u, EFD_CLOEXEC | EFD_NONBLOCK);
    else if (!desktop_open(w, &surface)) { destroy(w); return 0; }
    w->canvas = ui_canvas_create(&surface, extent_of(w), picture_arrived, w);
    if (w->canvas && w->wake >= 0) w->handle = ui_host_table_alloc(&g_windows, w);
    const uint64_t handle = w->handle;
    if (!handle) { destroy(w); return 0; }
    (void)blood_ui_set_title(handle, title, title_len);
    if (!headless) a11y_opens(w);
    if (!headless && w->shown == WINDOW_SHOWN) w->desktop->show(w);
    return handle;
}

uint64_t blood_ui_app_open(uint64_t how) {
    const bool headless = how & UI_APP_HEADLESS;
    if (!headless && app_host) return app_host;
    Window *w = calloc(1, sizeof *w);
    if (!w) return 0;
    *w = (Window){ .scale = 1.0f, .ui_scale = 1.0f, .kind = UI_HEADLESS, .wake = -1 };
    pthread_mutex_init(&w->mu, NULL);
    if (headless) w->wake = eventfd(0u, EFD_CLOEXEC | EFD_NONBLOCK);
    else desktop_joins(w);
    if (w->wake >= 0) w->handle = ui_host_table_alloc(&g_windows, w);
    const uint64_t handle = w->handle;
    if (!handle) destroy(w);
    else if (!headless) app_host = handle;
    return handle;
}
uint64_t blood_ui_app_show_in_dock(uint64_t app, uint64_t on) { (void)app; (void)on; return 0; }
uint64_t blood_ui_app_set_item(uint64_t app, uint64_t token, const uint8_t *wire, uint64_t len) {
    BORROW(w, app);
    if (!w || (len && !wire)) return 0;
    return app != app_host || tray_put(app, (uint32_t)token, wire, len);
}
void app_reopens(const char *token) {
    const bool seen = desktop_rises(token);
    (void)blood_ui_post_event(app_host, UI_EV_REOPEN, seen, seen, 0);
}

uint64_t blood_ui_close(uint64_t host) {
    {
        BORROW(w, host);
        if (w && w->desktop) desktop_keep_place(w);
    }
    if (host && host == app_host) {
        (void)tray_put(host, 0u, NULL, 0u);
        app_host = 0;
    }
    (void)ui_host_table_close(&g_windows, host, wake, destroy);
    return 0;
}

uint64_t blood_ui_adopt(uint64_t host) {
    BORROW(w, host);
    if (!w || lives) return 0;
    watches_forget(host);
    pthread_mutex_lock(&w->mu);
    w->cursor = UI_CURSOR_DEFAULT;
    w->caret = (UiImeCursor){ 0 };
    ui_ime_buf_free(&w->preedit);
    ui_ime_commit_queue_free(&w->commits);
    w->spot_count = 0u;
    // The app that took over starts anew. Only that it should quit still counts.
    Inbox before = w->inbox;
    w->inbox = (Inbox){ 0 };
    HostEvent e;
    const uint64_t now = host_now();
    (void)inbox_add(&w->inbox, (HostEvent){ .kind = UI_INBOX_EV_RESIZE, .a = w->w_16, .b = w->h_16, .t_ns = now });
    (void)inbox_add(&w->inbox, (HostEvent){ .kind = w->focus == WINDOW_FOCUSED ? UI_EV_FOCUS : UI_EV_BLUR, .t_ns = now });
    while (inbox_take(&before, &e)) if (e.kind == UI_INBOX_EV_QUIT) (void)inbox_add(&w->inbox, e);
    free(before.events);
    pthread_mutex_unlock(&w->mu);
    wake(w);
    return host;
}

uint64_t blood_ui_capabilities(void) { return CAPABILITIES; }
uint64_t blood_ui_set_visible(uint64_t host, uint64_t visible) {
    BORROW(w, host);
    if (!w) return 0;
    const WindowShown shown = visible ? WINDOW_SHOWN : WINDOW_HIDDEN;
    if (w->shown == shown) {
        // The runner also asks to show a mapped window when a person brings it back.
        if (visible && w->desktop && w->role == WINDOW_STANDARD) w->desktop->raise(w, "");
        return 1;
    }
    w->shown = shown;
    if (!w->desktop) return 1;
    w->pace.state = PACE_FREE;
    w->desktop->show(w);
    if (visible) window_repaint(w);
    return 1;
}
uint64_t blood_ui_hide_to_app(uint64_t host, int32_t pid) { (void)pid; return blood_ui_set_visible(host, 0u); }
uint64_t blood_ui_set_title(uint64_t host, const uint8_t *title, uint64_t len) {
    BORROW(w, host);
    if (!w || (!title && len) || len > 4096u) return 0;
    char *copy = w->desktop ? strndup(title ? (const char *)title : "", len) : NULL;
    if (!copy) return 1;
    free(w->title);
    w->title = copy;
    w->desktop->rename(w);
    a11y_renamed(w);
    return 1;
}
uint64_t blood_ui_set_window_level(uint64_t host, uint64_t level) {
    BORROW(w, host);
    return w && level <= UI_WINDOW_LEVEL_SCREEN_SAVER;
}
void blood_ui_set_logical_size(uint64_t host, uint32_t w_pt, uint32_t h_pt) {
    BORROW(w, host);
    if (!w || w_pt < 10u || h_pt < 10u) return;
    // While it fills something its size is the system's.
    if (w->fill != FILLS_NOTHING) return;
    (void)window_resize(w, (int32_t)(w_pt < 16384u ? w_pt : 16384u) * 16, (int32_t)(h_pt < 16384u ? h_pt : 16384u) * 16);
    w->free_w_16 = w->w_16;
    w->free_h_16 = w->h_16;
}
static float least_side(float pt) { return pt > 0.0f ? fminf(pt, 16384.0f) : 0.0f; }
uint64_t blood_ui_set_min_size(uint64_t host, float min_w, float min_h) {
    BORROW(w, host);
    if (!w || !isfinite(min_w) || !isfinite(min_h)) return 0;
    w->min_w = least_side(min_w);
    w->min_h = least_side(min_h);
    if (w->fill == FILLS_NOTHING) (void)window_resize(w, w->w_16, w->h_16);
    if (w->desktop) w->desktop->limit(w);
    return 1;
}
uint64_t blood_ui_set_panel_parts(uint64_t host, const float *parts, uint64_t n) {
    BORROW(w, host);
    enum { NUMBERS = sizeof(PanelPart) / sizeof(float) };
    if (!w || !w->in_parts || n % NUMBERS != 0u || n / NUMBERS > PANEL_PARTS_MAX || (n > 0u && !parts)) return 0;
    for (uint64_t i = 0; i < n; i++) if (!isfinite(parts[i]) || fabsf(parts[i]) > 16384.0f) return 0;
    if (n > 0u) memcpy(w->parts, parts, n * sizeof *parts);
    w->part_n = (uint8_t)(n / NUMBERS);
    if (w->desktop) w->desktop->shape(w);
    return 1;
}
uint64_t blood_ui_set_cursor(uint64_t host, uint32_t kind) {
    BORROW(w, host);
    if (!w || kind > UI_CURSOR_LAST) return 0;
    w->cursor = kind;
    if (w->desktop) input_cursor(w);
    return 1;
}
uint64_t blood_ui_toggle_fullscreen(uint64_t host) {
    BORROW(w, host);
    if (!w || !w->desktop) return 0;
    w->desktop->fill(w, w->fill == FILLS_SCREEN ? FILLS_NOTHING : FILLS_SCREEN);
    return 1;
}

// The window stays as large as it is, and holds fewer or more points.
void window_rezoom(Window *w, float before) {
    const float by = before / window_zoom(w);
    if (by == 1.0f) return;
    (void)window_take_size(w, (int32_t)lroundf((float)w->w_16 * by), (int32_t)lroundf((float)w->h_16 * by));
    w->free_w_16 = (int32_t)lroundf((float)w->free_w_16 * by);
    w->free_h_16 = (int32_t)lroundf((float)w->free_h_16 * by);
    w->desktop->limit(w);
    window_repaint(w);
}
uint64_t blood_ui_set_ui_scale(uint64_t host, uint64_t milli) {
    BORROW(w, host);
    if (!w || !milli) return 0;
    const uint64_t most = w->role == WINDOW_PANEL || w->role == WINDOW_OVERLAY ? 1600u : 2000u;
    const float before = window_zoom(w);
    w->ui_scale = (float)(milli < 750u ? 750u : milli > most ? most : milli) / 1000.0f;
    if (!w->desktop) { (void)ui_canvas_resize(w->canvas, extent_of(w)); return 1; }
    window_rezoom(w, before);
    return 1;
}
float blood_ui_ui_scale(uint64_t host) {
    BORROW(w, host);
    return w ? w->ui_scale : 1.0f;
}

uint64_t blood_ui_panel_has_key_focus(uint64_t host) {
    BORROW(w, host);
    return w && w->focus == WINDOW_FOCUSED;
}
uint64_t blood_ui_panel_origin(uint64_t host, float *out, uint64_t cap) {
    BORROW(w, host);
    if (!w || !out || cap < 2u || w->place.by == PLACED_BY_SYSTEM) return 0;
    out[0] = w->place.x;
    out[1] = w->place.y;
    return 1;
}
uint64_t blood_ui_set_panel_origin(uint64_t host, float x, float y) {
    BORROW(w, host);
    if (!w || !isfinite(x) || !isfinite(y)) return 0;
    w->place = (WindowPlace){ .by = PLACED_BY_APP, .x = x, .y = y };
    return 1;
}

// A window without a screen is on no display, and nobody could want a picture of it.
uint64_t blood_ui_display_at_pointer(uint64_t host, DisplayMetrics *out, uint64_t cap) {
    BORROW(w, host);
    return w && w->desktop && out && cap && w->desktop->display(w, true, out);
}
uint64_t blood_ui_window_display(uint64_t host, DisplayMetrics *out, uint64_t cap) {
    BORROW(w, host);
    return w && w->desktop && out && cap && w->desktop->display(w, false, out);
}
uint64_t blood_ui_window_number(uint64_t host) { (void)host; return 0; }
uint64_t blood_ui_refresh_hz(uint64_t host) {
    BORROW(w, host);
    return w && w->desktop ? (uint64_t)lroundf(w->desktop->refresh_hz(w)) : 0u;
}
uint64_t blood_ui_content_size(uint64_t host) {
    BORROW(w, host);
    if (!w || !w->desktop) return 0;
    return (uint64_t)lroundf((float)w->w_16 / 16.0f) << 32 | (uint32_t)lroundf((float)w->h_16 / 16.0f);
}

uint64_t blood_ui_set_own_keys(uint64_t host, const uint32_t *keys, uint64_t count) {
    BORROW(w, host);
    return w && (keys || !count);
}

uint64_t blood_ui_set_grips(uint64_t host, const float *rects, uint64_t count) {
    BORROW(w, host);
    return w && count % 4u == 0u && (rects || !count);
}
uint64_t blood_ui_register_hotkey(uint64_t host, uint64_t id, uint64_t key, uint64_t mods) {
    BORROW(w, host);
    (void)mods;
    return w && id <= UINT32_MAX && key <= UINT32_MAX;
}
uint64_t blood_ui_unregister_hotkey(uint64_t host, uint64_t id) {
    BORROW(w, host);
    return w && id <= UINT32_MAX;
}

// ---- Frames

static uint32_t clear_color(const Window *w) {
    if (w->role == WINDOW_OVERLAY || w->backdrop == BACKDROP_CLEAR) return 0u;
    return w->light ? CONTENT_LIGHT : CONTENT_DARK;
}
static uint32_t count_of(uint64_t n) { return n < UINT32_MAX ? (uint32_t)n : UINT32_MAX; }

uint64_t window_present(Window *w, const UiScene *app, uint64_t flags) {
    const WindowTurn turn = w->desktop ? desktop_frame(w, flags) : TURN_SHOWN;
    if (turn == TURN_NONE) return 1;
    if (turn == TURN_OFFSCREEN) flags |= UI_PRESENT_OFFSCREEN;
    UiScene scene = *app;
    guests_draw(w, &scene);
    frame_draw(w, &scene);
    if (!(flags & UI_PRESENT_OFFSCREEN)) probe_frame_starts(ui_canvas_renderer(w->canvas));
    const bool floats = frame_floats(w);
    const UiEdge edge = { .radius = floats ? FRAME_RADIUS / window_zoom(w) : 0.0f, .shadow = !floats ? 0.0f : w->focus == WINDOW_FOCUSED ? 1.0f : 0.55f, .dark = floats && !w->light };
    const uint64_t took = ui_canvas_draw(w->canvas, &scene, clear_color(w), edge, flags, host_pictures());
    if (w->desktop && turn == TURN_SHOWN) desktop_framed(w, took != 0u);
    if (took && !(flags & UI_PRESENT_OFFSCREEN)) probe_frame(ui_canvas_renderer(w->canvas), turn == TURN_SHOWN && w->desktop);
    (void)take_glass(w);
    return took;
}
uint64_t blood_ui_present_frame(uint64_t host, const QuadInst *quads, uint64_t quad_count, const TriInst *tris, uint64_t tri_count,
                                const IconRun *icons, uint64_t icon_count, const TextRun *runs, uint64_t run_count, const uint8_t *text, uint64_t text_len,
                                const StrokeInst *strokes, uint64_t stroke_count, const ImageInst *images, uint64_t image_count,
                                const ClipRect *clips, uint64_t clip_count, uint64_t flags) {
    BORROW(w, host);
    if (!w) return 0;
    const UiScene scene = {
        .quads = quads, .tris = tris, .images = images, .strokes = strokes, .icons = icons, .runs = runs, .clips = clips, .text = text,
        .quad_count = count_of(quad_count), .tri_count = count_of(tri_count), .image_count = count_of(image_count), .stroke_count = count_of(stroke_count),
        .icon_count = count_of(icon_count), .run_count = count_of(run_count), .clip_count = count_of(clip_count), .text_len = text_len,
    };
    guests_keep(w, &scene, flags);
    return window_present(w, &scene, flags);
}
uint64_t blood_ui_gpu_fence(uint64_t host, uint64_t token) {
    BORROW(w, host);
    if (!w || !w->canvas) return 0;
    if (host_clock_stands()) ui_renderer_wait(ui_canvas_renderer(w->canvas));
    return ui_renderer_pending(ui_canvas_renderer(w->canvas), token);
}
uint64_t blood_ui_screenshot(uint64_t host, const uint8_t *path, uint64_t len) {
    BORROW(w, host);
    char name[4096];
    if (!w || !path || !len || len >= sizeof name || memchr(path, 0, len)) return 0;
    memcpy(name, path, len);
    name[len] = 0;
    return ui_canvas_save_png(w->canvas, name);
}
uint64_t blood_ui_read_pixels(uint64_t host, uint8_t *out, uint64_t cap) {
    BORROW(w, host);
    if (!w) return 0;
    const UiExtent e = ui_canvas_extent(w->canvas);
    if (!out || !cap) return (uint64_t)e.width_px << 32 | e.height_px;
    return ui_renderer_read(ui_canvas_renderer(w->canvas), out, cap) ? 4uLL * e.width_px * e.height_px : 0u;
}

static bool pixels_fit(const uint8_t *pixels, uint64_t len, uint64_t w, uint64_t h, uint64_t row) {
    return pixels && w && h && w <= 16384u && h <= 16384u && row >= w * 4u && row <= UINT32_MAX && row * (h - 1u) + w * 4u <= len;
}
uint64_t blood_ui_image(uint64_t host, uint64_t id, const uint8_t *rgba, uint64_t len, uint64_t width, uint64_t height) {
    BORROW(w, host);
    if (!w || id > UI_MAX_IMAGES || !pixels_fit(rgba, len, width, height, width * 4u)) return 0;
    if (!id) {
        do id++; while (id <= UI_MAX_IMAGES && w->images[(id - 1u) / 64u] >> (id - 1u) % 64u & 1u);
        if (id > UI_MAX_IMAGES) return 0;
    }
    if (!ui_renderer_upload(ui_canvas_renderer(w->canvas), (UiTextureKey){ UI_IMAGE, (uint32_t)id }, rgba, (uint32_t)width, (uint32_t)height, (uint32_t)width * 4u, 0u)) return 0;
    w->images[(id - 1u) / 64u] |= 1uLL << (id - 1u) % 64u;
    return id;
}
uint64_t blood_ui_image_release(uint64_t host, uint64_t id) {
    BORROW(w, host);
    if (!w || !id || id > UI_MAX_IMAGES) return 0;
    ui_renderer_release(ui_canvas_renderer(w->canvas), (UiTextureKey){ UI_IMAGE, (uint32_t)id });
    w->images[(id - 1u) / 64u] &= ~(1uLL << (id - 1u) % 64u);
    return 1;
}
uint64_t blood_ui_upload_external_pixels(uint64_t host, uint64_t slot, const uint8_t *pixels, uint64_t len, uint64_t width, uint64_t height, uint64_t row, uint64_t order) {
    BORROW(w, host);
    if (!w || !slot || slot > UI_MAX_EXTERNAL || order > 1u || !pixels_fit(pixels, len, width, height, row)) return 0;
    return ui_renderer_upload(ui_canvas_renderer(w->canvas), (UiTextureKey){ UI_EXTERNAL, (uint32_t)slot }, pixels, (uint32_t)width, (uint32_t)height, (uint32_t)row, (uint32_t)order);
}
uint64_t blood_ui_clear_external_texture(uint64_t host, uint64_t slot) {
    BORROW(w, host);
    if (!w || !slot || slot > UI_MAX_EXTERNAL) return 0;
    ui_renderer_release(ui_canvas_renderer(w->canvas), (UiTextureKey){ UI_EXTERNAL, (uint32_t)slot });
    return 1;
}
// Icons from files are read again when they change, so nothing has to go.
uint64_t blood_ui_evict_icon(uint64_t host, const uint8_t *key, uint64_t len) { (void)host; (void)key; (void)len; return 0; }

// ---- Text

uint64_t blood_ui_font(uint64_t host, uint64_t face, const uint8_t *spec, uint64_t len, uint64_t weight) {
    BORROW(w, host);
    return w && face >= UI_FACE_USER && face < UI_FACE_SLOTS && ui_text_register_face(ui_canvas_text(w->canvas), (uint32_t)face, spec, len, weight < 3u ? (uint32_t)weight : 3u);
}
uint64_t blood_ui_font_features(uint64_t host, uint64_t face, const uint8_t *features, uint64_t len) { (void)host; (void)face; (void)features; (void)len; return 0; }
float blood_ui_measure_text(uint64_t host, const uint8_t *text, uint64_t len, float size, uint64_t face, const uint8_t *family, uint64_t family_len) {
    BORROW(w, host);
    return w && face <= UINT32_MAX ? ui_text_measure(ui_canvas_text(w->canvas), text, len, size, (uint32_t)face, family, family_len) : 0.0f;
}
uint64_t blood_ui_font_metrics(uint64_t host, float size, uint64_t face, float *out, uint64_t cap) {
    BORROW(w, host);
    return w && out && cap >= 4u && face <= UINT32_MAX && ui_text_metrics(ui_canvas_text(w->canvas), size, (uint32_t)face, out) ? 4u : 0u;
}
uint64_t blood_ui_field_offsets(uint64_t host, const uint8_t *text, uint64_t len, float size, uint64_t face, const uint64_t *bytes, uint64_t count, float *out, uint64_t cap) {
    BORROW(w, host);
    if (!w || !bytes || !out || cap < count || face > UINT32_MAX) return 0;
    return ui_text_carets(ui_canvas_text(w->canvas), text, len, size, (uint32_t)face, bytes, count, out);
}

// ---- Input methods

uint64_t blood_ui_set_ime_cursor(uint64_t host, const ImeCursor *cursor, uint64_t count) {
    BORROW(w, host);
    if (!w || !cursor || !count) return 0;
    pthread_mutex_lock(&w->mu);
    // Another `pad` means that the app took the marked text itself.
    const bool taken = w->caret.active && cursor->active && w->caret.pad != cursor->pad;
    if (!cursor->active || taken) ui_ime_buf_clear(&w->preedit);
    const bool moved = memcmp(&w->caret, cursor, sizeof *cursor) != 0, opens = !w->caret.active;
    w->caret = *cursor;
    pthread_mutex_unlock(&w->mu);
    if (moved && w->desktop) w->desktop->caret(w, taken || opens ? CARET_ANEW : CARET_MOVED);
    return 1;
}
// Composes as an input method does, or inserts the text when `from` is after `to`. For trials and tests.
uint64_t blood_ui_compose_private(uint64_t host, const uint8_t *text, uint64_t len, uint64_t from, uint64_t to) {
    BORROW(w, host);
    if (!w || (from <= to && to > len)) return 0;
    pthread_mutex_lock(&w->mu);
    const bool takes = w->caret.active != 0;
    pthread_mutex_unlock(&w->mu);
    if (!takes) return 0;
    if (from > to) window_types(w, text, len); else window_marks(w, text, len, (int32_t)from, (int32_t)to);
    return 1;
}
uint64_t blood_ui_set_text_spots(uint64_t host, const TextSpot *spots, uint64_t count) {
    BORROW(w, host);
    if (!w || count > UINT32_MAX / sizeof *spots || (count && !spots)) return 0;
    pthread_mutex_lock(&w->mu);
    TextSpot *grown = count ? realloc(w->spots, count * sizeof *spots) : NULL;
    if (grown) {
        memcpy(grown, spots, count * sizeof *spots);
        w->spots = grown;
    }
    w->spot_count = grown ? (uint32_t)count : 0u;
    pthread_mutex_unlock(&w->mu);
    return grown || !count;
}
uint64_t blood_ui_ime_preedit(uint64_t host, uint8_t *out, uint64_t cap) {
    BORROW(w, host);
    if (!w || (!out && cap)) return 0;
    pthread_mutex_lock(&w->mu);
    const uint64_t n = ui_ime_buf_read(&w->preedit, out, cap);
    pthread_mutex_unlock(&w->mu);
    return n;
}
uint64_t blood_ui_ime_commit(uint64_t host, uint8_t *out, uint64_t cap) {
    BORROW(w, host);
    if (!w || (!out && cap)) return 0;
    pthread_mutex_lock(&w->mu);
    const uint64_t n = ui_ime_commit_queue_pop(&w->commits, out, cap);
    pthread_mutex_unlock(&w->mu);
    return n;
}

static bool wake_each(void *window, void *context) {
    (void)context;
    wake(window);
    return false;
}
// For workers of the app, from any thread: every window looks for news.
void blood_linux_wake(void) {
    desktop_nudge();
    (void)ui_host_table_for_each(&g_windows, wake_each, NULL);
}
