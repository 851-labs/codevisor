// Fingers on X11. A window manager moves a window only with the pointer, so with a finger the window does it itself.
#include "x11.h"
#include <math.h>

// The first finger in a window.
static struct {
    enum { HAND_AWAY, HAND_TOUCHES, HAND_MOVES, HAND_PULLS, HAND_DRAGS } state;
    uint32_t finger;
    Window *on;
    int32_t from_x, from_y, x, y; // Where it came down on the screen, and where it is.
    float share, grip; // HAND_MOVES: what of the window's width is left of it, and how many pixels are above it.
    WindowEdge edge; // HAND_PULLS: what it pulls.
    int32_t left, top, right, bottom; // Where the window was when it came down.
} hand;

bool x11_finger_takes(Window *w, WindowEdge edge) {
    if (hand.state != HAND_TOUCHES || hand.on != w) return false;
    const Native *n = w->native;
    const int32_t margin = x11_margin(w), width = n->width_px - 2 * margin;
    hand.state = edge == EDGE_NONE ? HAND_MOVES : HAND_PULLS;
    hand.edge = edge;
    hand.share = width > 0 ? (float)(hand.from_x - hand.left - margin) / (float)width : 0.0f;
    hand.grip = (float)(hand.from_y - hand.top - margin);
    // One that fills the screen gets its own size back, and stays under the finger.
    if (hand.state == HAND_MOVES && w->fill != FILLS_NOTHING) w->desktop->fill(w, FILLS_NOTHING);
    return true;
}
bool x11_finger_drags(const Window *w, int16_t *x, int16_t *y) {
    if (hand.state != HAND_TOUCHES || hand.on != w) return false;
    hand.state = HAND_DRAGS;
    *x = (int16_t)hand.x;
    *y = (int16_t)hand.y;
    return true;
}
void x11_fingers_forget(const Window *w) { if (hand.on == w) hand.state = HAND_AWAY; }

static void moves(void) {
    const Native *n = hand.on->native;
    const int32_t margin = x11_margin(hand.on);
    const int32_t to[] = { hand.x - margin - (int32_t)lroundf(hand.share * (float)(n->width_px - 2 * margin)), hand.y - margin - (int32_t)lroundf(hand.grip) };
    xcb_configure_window(x11.c, n->id, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y, to);
}
static void pulls(void) {
    const Native *n = hand.on->native;
    const int32_t dx = hand.x - hand.from_x, dy = hand.y - hand.from_y;
    int32_t least_w, least_h, left = hand.left, top = hand.top, right = hand.right, bottom = hand.bottom;
    x11_least(hand.on, &least_w, &least_h);
    if (hand.edge & EDGE_LEFT) left = left + dx < right - least_w ? left + dx : right - least_w;
    if (hand.edge & EDGE_RIGHT) right = right + dx > left + least_w ? right + dx : left + least_w;
    if (hand.edge & EDGE_TOP) top = top + dy < bottom - least_h ? top + dy : bottom - least_h;
    if (hand.edge & EDGE_BOTTOM) bottom = bottom + dy > top + least_h ? bottom + dy : top + least_h;
    const int32_t to[] = { left, top, right - left, bottom - top };
    xcb_configure_window(x11.c, n->id, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y | XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, to);
}
static void follows(const xcb_ge_generic_event_t *g) {
    if (hand.state == HAND_MOVES) moves();
    else if (hand.state == HAND_PULLS) pulls();
    else if (hand.state == HAND_DRAGS) (void)x11_drags_pointer(g);
}

static void comes_down(Window *w, const xcb_input_touch_begin_event_t *e, float x, float y) {
    if (!w->touch.fingers) {
        const Native *n = w->native;
        const int32_t at_x = e->root_x >> 16, at_y = e->root_y >> 16, left = (e->root_x - e->event_x) >> 16, top = (e->root_y - e->event_y) >> 16;
        hand = (typeof(hand)){
            .state = HAND_TOUCHES, .finger = e->detail, .on = w, .from_x = at_x, .from_y = at_y, .x = at_x, .y = at_y,
            .left = left, .top = top, .right = left + n->width_px, .bottom = top + n->height_px,
        };
        x11_pressed(e->time, XCB_BUTTON_INDEX_1, (int16_t)at_x, (int16_t)at_y);
    }
    touch_down(w, e->detail, x, y);
}
bool x11_fingers_hear(const xcb_ge_generic_event_t *g) {
    if (g->event_type != XCB_INPUT_TOUCH_BEGIN && g->event_type != XCB_INPUT_TOUCH_UPDATE && g->event_type != XCB_INPUT_TOUCH_END) return false;
    const xcb_input_touch_begin_event_t *e = (const void *)g;
    const bool is_first = hand.state != HAND_AWAY && hand.finger == e->detail, is_up = g->event_type == XCB_INPUT_TOUCH_END;
    x11.time = e->time;
    if (is_first) {
        hand.x = e->root_x >> 16;
        hand.y = e->root_y >> 16;
    }
    // The window goes along with one finger, and the others do nothing then.
    if (hand.state > HAND_TOUCHES) {
        if (is_first) follows(g);
        if (is_first && is_up) hand.state = HAND_AWAY;
        return true;
    }
    if (is_first && is_up) hand.state = HAND_AWAY;
    Window *w = x11_window(e->event);
    if (!w) return true;
    const float x = x11_points(w, (float)e->event_x / 65536.0f), y = x11_points(w, (float)e->event_y / 65536.0f);
    if (g->event_type == XCB_INPUT_TOUCH_BEGIN) comes_down(w, e, x, y);
    else if (is_up) touch_up(e->detail);
    else touch_move(e->detail, x, y);
    return true;
}
