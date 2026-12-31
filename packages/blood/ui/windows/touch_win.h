#pragma once
#include <math.h>
#include "../ui_inbox.h"

// Sixteenths of a logical point, as on the wire.
typedef struct {
    UINT id;
    int32_t x, y;
} Contact;
typedef struct {
    enum { NO_TOUCH, POSSIBLE_TAP, PANNING, DRAGGING, PINCHING, FINISH_PINCH } kind;
    union {
        Contact single;
        struct {
            Contact a, b;
        } pair;
    };
} WinTouch;
typedef struct {
    HostEvent events[2];
    unsigned count;
} TouchEvents;

static void touch_at(TouchEvents *events, Contact point, uint32_t kind, uint32_t mods, uint64_t time) {
    events->events[events->count++] = (HostEvent){.kind = kind, .a = point.x, .b = point.y, .mods = mods, .t_ns = time};
}
static void touch_scroll(TouchEvents *events, int32_t dx, int32_t dy, uint32_t phase, uint32_t mods, uint64_t time) {
    touch_at(events, (Contact){0, dx, dy}, UI_INBOX_EV_SCROLL,
             mods | UI_WHEEL_PRECISE | (phase << UI_WHEEL_PHASE_SHIFT), time);
}
static double distance_between(Contact a, Contact b) { return hypot((double)a.x - b.x, (double)a.y - b.y); }

static TouchEvents move_touch(WinTouch *t, UINT message, Contact p, uint32_t mods, uint64_t time) {
    TouchEvents events = {0};
    if (message == WM_POINTERDOWN) {
        if (t->kind == NO_TOUCH) {
            *t = (WinTouch){.kind = POSSIBLE_TAP, .single = p};
            touch_at(&events, p, UI_INBOX_EV_MOVE, mods, time);
        } else if ((t->kind == POSSIBLE_TAP || t->kind == PANNING) && p.id != t->single.id) {
            if (t->kind == PANNING)
                touch_scroll(&events, 0, 0, UI_WHEEL_PHASE_ENDED, mods, time);
            *t = (WinTouch){.kind = PINCHING, .pair = {t->single, p}};
        }
        return events;
    }
    bool cancel = message == WM_POINTERCAPTURECHANGED;
    bool end = cancel || message == WM_POINTERUP;
    if (t->kind == PINCHING) {
        if (p.id != t->pair.a.id && p.id != t->pair.b.id)
            return events;
        Contact other = p.id == t->pair.a.id ? t->pair.b : t->pair.a;
        if (end) {
            *t = (WinTouch){.kind = FINISH_PINCH, .single = other};
            return events;
        }
        double old = distance_between(t->pair.a, t->pair.b);
        double now = distance_between(p, other);
        *t = (WinTouch){.kind = PINCHING, .pair = {other, p}};
        if (old >= 16 && now >= 16) {
            Contact center = {0, p.x / 2 + other.x / 2, p.y / 2 + other.y / 2};
            touch_at(&events, center, UI_INBOX_EV_MOVE, mods, time);
            int32_t change = (int32_t)lround((fmin(2.0, now / old) - 1) * 65536);
            if (change)
                touch_at(&events, (Contact){0, change, 0}, UI_EV_PINCH, mods, time);
        }
        return events;
    }
    if (t->kind == NO_TOUCH || p.id != t->single.id)
        return events;
    Contact last = t->single;
    if (message == WM_TIMER && t->kind == POSSIBLE_TAP) {
        t->kind = DRAGGING;
        touch_at(&events, last, UI_INBOX_EV_DOWN, mods, time);
    } else if (t->kind == DRAGGING) {
        if (cancel)
            p.x = p.y = -16;
        touch_at(&events, p, end ? UI_INBOX_EV_UP : UI_INBOX_EV_MOVE, mods, time);
    } else if (t->kind == POSSIBLE_TAP && end) {
        if (!cancel) {
            touch_at(&events, last, UI_INBOX_EV_DOWN, mods, time);
            touch_at(&events, p, UI_INBOX_EV_UP, mods, time);
        }
    } else if (t->kind == PANNING && end) {
        touch_scroll(&events, 0, 0, cancel ? UI_WHEEL_PHASE_CANCELLED : UI_WHEEL_PHASE_ENDED, mods, time);
    } else if (t->kind == PANNING || (t->kind == POSSIBLE_TAP && distance_between(last, p) >= 6 * 16)) {
        touch_scroll(&events, p.x - last.x, p.y - last.y,
                     t->kind == PANNING ? UI_WHEEL_PHASE_CHANGED : UI_WHEEL_PHASE_BEGAN, mods, time);
        *t = (WinTouch){.kind = PANNING, .single = p};
    }
    if (end)
        *t = (WinTouch){0};
    return events;
}
