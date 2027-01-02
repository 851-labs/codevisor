// Fingers on the screen. A page gets them as they are. For the app and the frame of its window they do what the pointer
// does, as ../touch.h reads them.
#include "desktop.h"
#include <math.h>

#define MOST_FINGERS 16u
#define STOPS_FROM 150.0f // Points in a second. A tap on something slower is meant for what lies there.

static struct { Window *on; uint32_t id; float x, y; } fingers[MOST_FINGERS];
static uint32_t finger_count;
static bool has_screen;

void touch_is_there(bool is) { has_screen = is; }
bool touch_works(void) { return has_screen; }

static uint32_t finger_of(uint32_t id) {
    uint32_t i = 0;
    while (i < finger_count && fingers[i].id != id) i++;
    return i;
}
Window *touch_window(uint32_t id) {
    const uint32_t i = finger_of(id);
    return i < finger_count ? fingers[i].on : NULL;
}
static Contact contact_of(uint32_t id, float x, float y) { return (Contact){ id, (int32_t)lroundf(x * 16.0f), (int32_t)lroundf(y * 16.0f) }; }

static void point_to(Window *w, const HostEvent *e) { input_move(w, (float)e->a / 16.0f, (float)e->b / 16.0f); }
static void act(Window *w, const HostEvent *e) {
    const uint32_t button = (e->mods & UI_BUTTON_MASK) >> UI_BUTTON_SHIFT;
    switch (e->kind) {
        case UI_INBOX_EV_MOVE:
            point_to(w, e);
            return;
        case UI_INBOX_EV_DOWN: case UI_INBOX_EV_UP:
            point_to(w, e);
            input_button(w, button, e->kind == UI_INBOX_EV_DOWN);
            return;
        case UI_INBOX_EV_SCROLL:
            switch ((e->mods & UI_WHEEL_PHASE_MASK) >> UI_WHEEL_PHASE_SHIFT) {
                case UI_WHEEL_PHASE_CANCELLED: w->glide.vx = w->glide.vy = 0.0f; [[fallthrough]];
                case UI_WHEEL_PHASE_ENDED: input_lift(w); return;
                default: input_scroll(w, SCROLL_FINGERS, (float)e->a / 16.0f, (float)e->b / 16.0f); return;
            }
        default:
            window_push(w, *e);
            return;
    }
}
static void hear(Window *w, TouchNews news, Contact at) {
    const bool may_tap = touch_may_rest(&w->touch.now);
    const TouchEvents events = move_touch(&w->touch.now, news, at, keys_mods(), host_now());
    if (guests_have_fingers(w)) {
        // It gets the keyboard from a tap or from a finger that rests, but not from scrolling.
        if (may_tap && (news == TOUCH_RESTS || news == TOUCH_UP)) guests_greet(w, (float)at.x / 16.0f, (float)at.y / 16.0f);
        return;
    }
    for (uint32_t i = 0; i < events.count; i++) act(w, &events.events[i]);
    // The window moves with the finger, so the system has it now.
    if (w->press.state == PRESS_TITLE_DONE) touch_taken(w);
}
static TouchNews news_of_arrival(Window *w, float y) {
    const WindowGlide g = w->glide;
    w->glide.state = GLIDE_NONE;
    if (g.state == GLIDE_RUNS && hypotf(g.vx, g.vy) > STOPS_FROM) return TOUCH_STOPS;
    return y < FRAME_TOOLBAR ? TOUCH_GRIPS : TOUCH_DOWN;
}

void touch_down(Window *w, uint32_t id, float x, float y) {
    const uint32_t i = finger_of(id);
    if (i == MOST_FINGERS) return;
    if (i == finger_count) finger_count++;
    else fingers[i].on->touch.fingers--;
    const bool is_first = !w->touch.fingers;
    // A mouse that rests somewhere is out of it until it moves, or a page would hide what it shows only for fingers.
    if (is_first && !w->held && w->at_x >= 0.0f) input_leave(w);
    fingers[i] = (typeof(fingers[i])){ w, id, x, y };
    w->touch.fingers++;
    if (is_first && frame_at(w, x, y).part == PART_EDGE) {
        input_move(w, x, y);
        input_button(w, UI_BUTTON_LEFT, true);
        touch_forget(w);
        return;
    }
    if (is_first) w->touch.since = blood_ui_probe_clock();
    if (is_first ? guests_take_fingers(w, x, y) : guests_have_fingers(w)) guests_touch(w, GUEST_FINGER_DOWN, id, x, y);
    hear(w, guests_have_fingers(w) ? TOUCH_DOWN : news_of_arrival(w, y), contact_of(id, x, y));
}
void touch_move(uint32_t id, float x, float y) {
    const uint32_t i = finger_of(id);
    if (i == finger_count) return;
    Window *w = fingers[i].on;
    fingers[i].x = x;
    fingers[i].y = y;
    guests_touch(w, GUEST_FINGER_MOVES, id, x, y);
    hear(w, TOUCH_MOVES, contact_of(id, x, y));
}
static void leaves(uint32_t i, TouchNews news) {
    const typeof(fingers[0]) f = fingers[i];
    fingers[i] = fingers[--finger_count];
    f.on->touch.fingers--;
    hear(f.on, news, contact_of(f.id, f.x, f.y));
    guests_touch(f.on, news == TOUCH_UP ? GUEST_FINGER_UP : GUEST_FINGER_LOST, f.id, f.x, f.y);
    if (!f.on->touch.fingers) guests_lose_fingers(f.on);
}
void touch_up(uint32_t id) {
    const uint32_t i = finger_of(id);
    if (i < finger_count) leaves(i, TOUCH_UP);
}
void touch_lost(void) { while (finger_count) leaves(finger_count - 1u, TOUCH_LOST); }

void touch_taken(Window *w) {
    if (w->touch.now.kind == NO_TOUCH) return;
    touch_forget(w);
    w->held = 0u;
    w->press.state = PRESS_NONE;
    input_leave(w);
}
void touch_forget(Window *w) {
    for (uint32_t i = finger_count; i--;) if (fingers[i].on == w) fingers[i] = fingers[--finger_count];
    w->touch.fingers = 0u;
    w->touch.now.kind = NO_TOUCH;
    guests_lose_fingers(w);
}

static uint64_t rests_at(const Window *w) { return touch_may_rest(&w->touch.now) ? w->touch.since + TOUCH_REST_MS * 1000000uLL : UINT64_MAX; }
uint64_t touch_due(void) {
    uint64_t due = UINT64_MAX;
    for (uint32_t i = 0; i < finger_count; i++) if (rests_at(fingers[i].on) < due) due = rests_at(fingers[i].on);
    return due;
}
void touch_run(uint64_t now) {
    for (uint32_t i = 0; i < finger_count; i++) {
        Window *w = fingers[i].on;
        if (rests_at(w) <= now) hear(w, TOUCH_RESTS, w->touch.now.single);
    }
}
