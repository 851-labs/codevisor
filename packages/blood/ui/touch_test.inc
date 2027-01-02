// What fingers mean, the same on every system that has them. Included by windows/host_test.c and linux/desktop_test.c.
static bool is_press(TouchEvents got, uint32_t button, int32_t x, int32_t y) {
    const HostEvent *e = got.events;
    return got.count == 2 && e[0].kind == UI_INBOX_EV_DOWN && e[1].kind == UI_INBOX_EV_UP && e[0].mods == button << UI_BUTTON_SHIFT
        && e[1].mods == e[0].mods && e[0].a == x && e[0].b == y && e[1].a == x && e[1].b == y;
}
static bool is_scroll(TouchEvents got, uint32_t phase, int32_t by) {
    return got.count == 1 && got.events[0].kind == UI_INBOX_EV_SCROLL && got.events[0].b == by
        && (got.events[0].mods & UI_WHEEL_PHASE_MASK) >> UI_WHEEL_PHASE_SHIFT == phase;
}
static bool is_drag(TouchEvents got, Contact from, Contact to) {
    const HostEvent *e = got.events;
    return got.count == 2 && e[0].kind == UI_INBOX_EV_DOWN && e[0].b == from.y && e[1].kind == UI_INBOX_EV_MOVE && e[1].b == to.y;
}
static void test_gestures(void) {
    enum { SECOND = 1000000000 };
    Touch t = {0};
    const Contact at = {1, 160, 320}, slipped = {1, 160, 400}, moved = {1, 160, 480}, second = {2, 160, 640};
    // A tap is a click where it began, and a second one close to it one at the same place.
    TouchEvents got = move_touch(&t, TOUCH_DOWN, at, 0, 1);
    assert(got.count == 1 && got.events[0].kind == UI_INBOX_EV_MOVE);
    assert(!move_touch(&t, TOUCH_MOVES, slipped, 0, 2).count);
    assert(is_press(move_touch(&t, TOUCH_UP, slipped, 0, 3), UI_BUTTON_LEFT, 160, 320) && t.kind == NO_TOUCH);
    (void)move_touch(&t, TOUCH_DOWN, (Contact){1, 240, 400}, 0, 4);
    assert(is_press(move_touch(&t, TOUCH_UP, (Contact){1, 240, 400}, 0, 5), UI_BUTTON_LEFT, 160, 320));
    (void)move_touch(&t, TOUCH_DOWN, (Contact){1, 240, 400}, 0, 5 + SECOND);
    assert(is_press(move_touch(&t, TOUCH_UP, (Contact){1, 240, 400}, 0, 6 + SECOND), UI_BUTTON_LEFT, 240, 400));
    // One that moves scrolls, until it leaves or the system takes it.
    (void)move_touch(&t, TOUCH_DOWN, at, 0, 1);
    assert(is_scroll(move_touch(&t, TOUCH_MOVES, moved, 0, 2), UI_WHEEL_PHASE_BEGAN, 160));
    assert(is_scroll(move_touch(&t, TOUCH_MOVES, at, 0, 3), UI_WHEEL_PHASE_CHANGED, -160) && !touch_may_rest(&t));
    assert(is_scroll(move_touch(&t, TOUCH_UP, at, 0, 4), UI_WHEEL_PHASE_ENDED, 0) && t.kind == NO_TOUCH);
    (void)move_touch(&t, TOUCH_DOWN, at, 0, 1);
    (void)move_touch(&t, TOUCH_MOVES, moved, 0, 2);
    assert(is_scroll(move_touch(&t, TOUCH_LOST, moved, 0, 3), UI_WHEEL_PHASE_CANCELLED, 0));
    // The one that stops what glides is no tap, but can scroll on.
    (void)move_touch(&t, TOUCH_STOPS, at, 0, 1);
    assert(!touch_may_rest(&t) && !move_touch(&t, TOUCH_UP, at, 0, 2).count && t.kind == NO_TOUCH);
    (void)move_touch(&t, TOUCH_STOPS, at, 0, 1);
    assert(is_scroll(move_touch(&t, TOUCH_MOVES, moved, 0, 2), UI_WHEEL_PHASE_BEGAN, 160));
    (void)move_touch(&t, TOUCH_UP, moved, 0, 3);
    // Two fingers zoom by how far they are apart. The one that is left does nothing more.
    (void)move_touch(&t, TOUCH_DOWN, at, 0, 1);
    (void)move_touch(&t, TOUCH_MOVES, moved, 0, 2);
    assert(is_scroll(move_touch(&t, TOUCH_DOWN, second, 0, 3), UI_WHEEL_PHASE_ENDED, 0));
    got = move_touch(&t, TOUCH_MOVES, (Contact){2, 160, 720}, 0, 4);
    assert(got.count == 2 && got.events[0].b == 600 && got.events[1].kind == UI_EV_PINCH && got.events[1].a == 32768);
    assert(!move_touch(&t, TOUCH_UP, second, 0, 5).count && !move_touch(&t, TOUCH_MOVES, at, 0, 6).count);
    assert(!move_touch(&t, TOUCH_UP, at, 0, 7).count && t.kind == NO_TOUCH);
    // One that rested opens the menu as it leaves, or drags from where it was.
    (void)move_touch(&t, TOUCH_DOWN, at, 0, 1);
    assert(touch_may_rest(&t) && !move_touch(&t, TOUCH_RESTS, at, 0, 2).count && !touch_may_rest(&t));
    assert(is_press(move_touch(&t, TOUCH_UP, slipped, 0, 3), UI_BUTTON_RIGHT, 160, 320));
    (void)move_touch(&t, TOUCH_DOWN, at, 0, 1);
    (void)move_touch(&t, TOUCH_RESTS, at, 0, 2);
    assert(is_drag(move_touch(&t, TOUCH_MOVES, moved, 0, 3), at, moved));
    got = move_touch(&t, TOUCH_UP, moved, 0, 4);
    assert(got.count == 1 && got.events[0].kind == UI_INBOX_EV_UP && got.events[0].b == 480 && t.kind == NO_TOUCH);
    // Where nothing scrolls it drags at once. Its button comes up outside when the system takes it, or kept its end.
    (void)move_touch(&t, TOUCH_GRIPS, at, 0, 1);
    assert(is_drag(move_touch(&t, TOUCH_MOVES, moved, 0, 2), at, moved));
    got = move_touch(&t, TOUCH_LOST, moved, 0, 3);
    assert(got.count == 1 && got.events[0].kind == UI_INBOX_EV_UP && got.events[0].b < 0 && t.kind == NO_TOUCH);
    (void)move_touch(&t, TOUCH_GRIPS, at, 0, 1);
    (void)move_touch(&t, TOUCH_MOVES, moved, 0, 2);
    got = move_touch(&t, TOUCH_DOWN, at, 0, 3);
    assert(got.count == 2 && got.events[0].kind == UI_INBOX_EV_UP && got.events[0].b < 0 && t.kind == POSSIBLE_TAP);
}
