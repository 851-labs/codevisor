// The pointer in a window: what belongs to its frame and what to the app, and how scrolling goes on after the fingers.
#include "ibus.h"
#include <math.h>

#define DRAG_START 4.0f // Points until a press on the toolbar moves the window.
#define GLIDE_STEP_NS 4000000uLL
#define GLIDE_EASE 0.325f // Seconds until about a third of the speed is left, as on the Mac.
#define GLIDE_LEAST 20.0f // Points in a second, where it stops.
#define LIFT_NS 60000000uLL // Fingers that rested this long before they left let nothing glide.

static void tell(Window *w, uint32_t kind, uint32_t mods, float x, float y) {
    window_push(w, (HostEvent){ .kind = kind, .mods = mods, .a = (int32_t)lroundf(x * 16.0f), .b = (int32_t)lroundf(y * 16.0f), .t_ns = host_now() });
}
static void show_cursor(Window *w, uint32_t cursor) {
    if (w->shape == cursor) return;
    w->shape = cursor;
    w->desktop->point(w, cursor);
}
void input_cursor(Window *w) {
    if (w->at_x < 0.0f || w->at_y < 0.0f) return;
    const uint32_t of_guest = guests_cursor(w);
    if (of_guest != GUESTS_HAVE_NO_CURSOR) { show_cursor(w, of_guest); return; }
    const FrameSpot spot = frame_at(w, w->at_x, w->at_y);
    if (w->held || spot.part == PART_APP) show_cursor(w, w->cursor);
}
static void hover(Window *w, FramePart part) {
    if (w->hover == (int)part) return;
    w->hover = (int)part;
    window_repaint(w);
}

void input_move(Window *w, float x, float y) {
    w->at_x = x;
    w->at_y = y;
    const FrameSpot spot = frame_at(w, x, y);
    switch (w->press.state) {
        case PRESS_BUTTON:
            hover(w, spot.part == (FramePart)w->press.button ? spot.part : PART_APP);
            return;
        case PRESS_TITLE:
            if (hypotf(x - w->press.x, y - w->press.y) < DRAG_START) return;
            w->press.state = PRESS_TITLE_DONE;
            w->held = 0u;
            w->desktop->move(w);
            return;
        case PRESS_TITLE_DONE:
            return;
        case PRESS_NONE: case PRESS_APP: case PRESS_APP_TWICE: case PRESS_TWICE_OVER: case PRESS_ASIDE:
            break;
    }
    // What the app holds stays with it, wherever the pointer goes.
    if (w->held) { tell(w, UI_INBOX_EV_MOVE, keys_mods(), x, y); return; }
    if (guests_move(w, spot.part == PART_APP)) {
        hover(w, PART_APP);
        input_cursor(w);
        return;
    }
    hover(w, spot.part == PART_EDGE ? PART_APP : spot.part);
    show_cursor(w, spot.part == PART_EDGE ? frame_cursor(spot.edge) : spot.part == PART_APP ? w->cursor : UI_CURSOR_DEFAULT);
    const bool app = spot.part == PART_APP;
    tell(w, UI_INBOX_EV_MOVE, keys_mods() | UI_MOVE_FREE, app ? x : -1.0f, app ? y : -1.0f);
}
void input_leave(Window *w) {
    w->shape = UINT32_MAX;
    hover(w, PART_APP);
    guests_leave(w);
    if (w->held) return;
    w->press.state = PRESS_NONE;
    w->at_x = w->at_y = -1.0f;
    tell(w, UI_INBOX_EV_MOVE, keys_mods() | UI_MOVE_FREE, -1.0f, -1.0f);
}

void input_button(Window *w, uint32_t button, bool down) {
    const uint32_t bit = 1u << button, mods = keys_mods() | button << UI_BUTTON_SHIFT;
    w->glide.state = GLIDE_NONE;
    if (guests_hold(w) && guests_button(w, button, down)) return;
    if (!down) {
        const WindowPress press = w->press;
        w->held &= ~bit;
        if (button == UI_BUTTON_LEFT) w->press.state = press.state == PRESS_APP_TWICE ? PRESS_TWICE_OVER : PRESS_NONE;
        if (button == UI_BUTTON_LEFT && press.state == PRESS_BUTTON) {
            if (w->hover == press.button) frame_press(w, (FramePart)press.button);
            window_repaint(w);
            return;
        }
        if (press.state == PRESS_ASIDE && press.button == (int)button) w->press.state = PRESS_NONE;
        if (button == UI_BUTTON_LEFT && press.state == PRESS_TITLE_DONE) return;
        tell(w, UI_INBOX_EV_UP, mods, w->at_x, w->at_y);
        return;
    }
    const FrameSpot spot = frame_at(w, w->at_x, w->at_y);
    if (spot.part == PART_EDGE) {
        if (button == UI_BUTTON_LEFT) w->desktop->pull(w, spot.edge);
        return;
    }
    if (spot.part != PART_APP) {
        if (button != UI_BUTTON_LEFT) return;
        w->press = (WindowPress){ .state = PRESS_BUTTON, .button = (int)spot.part };
        window_repaint(w);
        return;
    }
    if (!w->held && guests_button(w, button, true)) return;
    w->held |= bit;
    if (button == UI_BUTTON_LEFT) {
        // A second press on the toolbar, soon and close to the first, fills the screen with the window.
        const uint64_t now = blood_ui_probe_clock();
        const bool again = w->press.ns && now - w->press.ns < settings()->double_click_ms * 1000000uLL && hypotf(w->at_x - w->press.x, w->at_y - w->press.y) < DRAG_START;
        w->press = (WindowPress){ .state = again ? PRESS_APP_TWICE : PRESS_APP, .x = w->at_x, .y = w->at_y, .ns = again ? 0u : now };
    } else if (w->press.state == PRESS_NONE) w->press = (WindowPress){ .state = PRESS_ASIDE, .button = (int)button, .x = w->at_x, .y = w->at_y };
    tell(w, UI_INBOX_EV_DOWN, mods, w->at_x, w->at_y);
}

static void act(Window *w, TitleAction action) {
    switch (action) {
        case TITLE_NOTHING: return;
        case TITLE_MAXIMIZE: w->desktop->fill(w, w->fill == FILLS_WORKSPACE ? FILLS_NOTHING : FILLS_WORKSPACE); return;
        case TITLE_MINIMIZE: w->desktop->minimize(w); return;
        case TITLE_MENU:
            // The system has the pointer now, and says nothing of the release.
            w->held = 0u;
            w->desktop->menu(w, w->at_x, w->at_y);
            return;
    }
}
// The app says that the press it just heard of was on nothing, in its toolbar.
uint64_t blood_ui_move_window(uint64_t host) {
    BORROW(w, host);
    if (!w || !w->desktop || w->fill == FILLS_SCREEN || w->press.y >= FRAME_TOOLBAR) return 0;
    switch (w->press.state) {
        case PRESS_APP:
            w->press.state = PRESS_TITLE;
            return 1;
        case PRESS_APP_TWICE: case PRESS_TWICE_OVER:
            w->press.state = w->press.state == PRESS_APP_TWICE ? PRESS_TITLE_DONE : PRESS_NONE;
            act(w, settings()->twice);
            return 1;
        case PRESS_ASIDE:
            w->press.state = PRESS_NONE;
            act(w, w->press.button == UI_BUTTON_RIGHT ? settings()->right : settings()->middle);
            return 1;
        case PRESS_NONE: case PRESS_BUTTON: case PRESS_TITLE: case PRESS_TITLE_DONE:
            return 0;
    }
    return 0;
}

// ---- Scrolling

static void scroll(Window *w, uint32_t flags, float dx, float dy) {
    if (guests_scroll(w, flags & UI_WHEEL_PRECISE, dx, dy)) return;
    WindowGlide *g = &w->glide;
    const float x = dx * 16.0f + g->rest_x, y = dy * 16.0f + g->rest_y;
    g->rest_x = x - roundf(x);
    g->rest_y = y - roundf(y);
    window_push(w, (HostEvent){ .kind = UI_INBOX_EV_SCROLL, .mods = keys_mods() | flags, .a = (int32_t)lroundf(x), .b = (int32_t)lroundf(y), .t_ns = host_now() });
}
void input_scroll(Window *w, ScrollSource source, float dx, float dy) {
    WindowGlide *g = &w->glide;
    const uint64_t now = blood_ui_probe_clock();
    if (source == SCROLL_WHEEL) {
        *g = (WindowGlide){ 0 };
        scroll(w, 0u, dx, dy);
        return;
    }
    const bool follows = g->state == GLIDE_FOLLOWS;
    const float dt = follows ? fmaxf((float)(now - g->last) / 1e9f, 0.001f) : 1.0f;
    // The speed of about the last thirtieth of a second. A pause forgets what was before it.
    const float keep = follows ? expf(-dt / 0.03f) : 0.0f;
    g->vx = g->vx * keep + dx / dt * (1.0f - keep);
    g->vy = g->vy * keep + dy / dt * (1.0f - keep);
    if (!follows) g->vx = g->vy = g->rest_x = g->rest_y = 0.0f;
    g->state = GLIDE_FOLLOWS;
    g->last = now;
    scroll(w, UI_WHEEL_PRECISE | (follows ? UI_WHEEL_PHASE_CHANGED : UI_WHEEL_PHASE_BEGAN) << UI_WHEEL_PHASE_SHIFT, dx, dy);
}
void input_lift(Window *w) {
    WindowGlide *g = &w->glide;
    if (g->state != GLIDE_FOLLOWS) return;
    const uint64_t now = blood_ui_probe_clock();
    scroll(w, UI_WHEEL_PRECISE | UI_WHEEL_PHASE_ENDED << UI_WHEEL_PHASE_SHIFT, 0.0f, 0.0f);
    const bool rests = now - g->last > LIFT_NS || hypotf(g->vx, g->vy) < GLIDE_LEAST * 4.0f;
    g->state = rests ? GLIDE_NONE : GLIDE_RUNS;
    g->last = now;
    g->next = now + GLIDE_STEP_NS;
    if (!rests) scroll(w, UI_WHEEL_PRECISE | UI_WHEEL_PHASE_BEGAN << UI_WHEEL_MOMENTUM_SHIFT, 0.0f, 0.0f);
}
static void glide(Window *w, uint64_t now) {
    WindowGlide *g = &w->glide;
    const float dt = (float)(now - g->last) / 1e9f, left = expf(-dt / GLIDE_EASE);
    // What a speed that fades like this covers in the time.
    const float dx = g->vx * GLIDE_EASE * (1.0f - left), dy = g->vy * GLIDE_EASE * (1.0f - left);
    g->vx *= left;
    g->vy *= left;
    g->last = now;
    g->next = now + GLIDE_STEP_NS;
    const bool ends = hypotf(g->vx, g->vy) < GLIDE_LEAST;
    scroll(w, UI_WHEEL_PRECISE | (ends ? UI_WHEEL_PHASE_ENDED : UI_WHEEL_PHASE_CHANGED) << UI_WHEEL_MOMENTUM_SHIFT, dx, dy);
    if (ends) g->state = GLIDE_NONE;
}

static bool glide_due(void *window, void *due) {
    const Window *w = window;
    // While a frame is on its way another step would be lost in it.
    if (w->glide.state == GLIDE_RUNS && w->pace.state == PACE_FREE && w->glide.next < *(uint64_t *)due) *(uint64_t *)due = w->glide.next;
    return false;
}
static bool glide_runs(void *window, void *now) {
    Window *w = window;
    if (w->glide.state == GLIDE_RUNS && w->pace.state == PACE_FREE && w->glide.next <= *(uint64_t *)now) glide(w, *(uint64_t *)now);
    return false;
}
uint64_t input_due(void) {
    uint64_t due = keys_due() < ibus_due() ? keys_due() : ibus_due();
    if (behind_due() < due) due = behind_due();
    if (touch_due() < due) due = touch_due();
    (void)ui_host_table_for_each(&g_windows, glide_due, &due);
    return due;
}
void input_run(uint64_t now) {
    keys_run(now);
    ibus_run(now);
    behind_run(now);
    touch_run(now);
    (void)ui_host_table_for_each(&g_windows, glide_runs, &now);
}
void input_forget(Window *w) {
    keys_drop();
    ibus_leaves(w);
    touch_forget(w);
    w->glide.state = GLIDE_NONE;
}
