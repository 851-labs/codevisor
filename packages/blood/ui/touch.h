// Fingers on the screen, for an app that knows a pointer. A tap is a click, one that moves scrolls, and two zoom. A finger
// that rests first drags, or opens the menu if it leaves from where it came.
#pragma once
#include <math.h>
#include "ui_inbox.h"

#define TOUCH_REST_MS 350u
#define TOUCH_AGAIN_NS 600000000uLL
// In sixteenths of a point: how far a finger slips without meaning it, and how far from a tap a second one may lie.
enum { TOUCH_SLIP = 6 * 16, TOUCH_NEAR = 16 * 16 };

// Sixteenths of a logical point, as on the wire.
typedef struct {
    uint32_t id;
    int32_t x, y;
} Contact;
typedef enum {
    TOUCH_DOWN,
    TOUCH_STOPS, // Down on something that was gliding. That stops, and it is no tap.
    TOUCH_GRIPS, // Down where nothing scrolls, so moving drags at once.
    TOUCH_MOVES,
    TOUCH_RESTS, // It came TOUCH_REST_MS ago. Only while touch_may_rest().
    TOUCH_UP,
    TOUCH_LOST, // The system has it from now on.
} TouchNews;
typedef struct {
    enum { NO_TOUCH, POSSIBLE_TAP, STOPPING, GRIPPING, HOLDING, PANNING, DRAGGING, PINCHING, FINISH_PINCH } kind;
    union {
        Contact single;
        struct {
            Contact a, b;
        } pair;
    };
    struct {
        Contact at;
        uint64_t ns;
    } tapped; // The last tap.
} Touch;
typedef struct {
    HostEvent events[2];
    unsigned count;
} TouchEvents;

static inline void touch_at(TouchEvents *events, Contact point, uint32_t kind, uint32_t mods, uint64_t time) {
    events->events[events->count++] = (HostEvent){.kind = kind, .a = point.x, .b = point.y, .mods = mods, .t_ns = time};
}
static inline void touch_scroll(TouchEvents *events, int32_t dx, int32_t dy, uint32_t phase, uint32_t mods, uint64_t time) {
    touch_at(events, (Contact){0, dx, dy}, UI_INBOX_EV_SCROLL,
             mods | UI_WHEEL_PRECISE | (phase << UI_WHEEL_PHASE_SHIFT), time);
}
static inline double distance_between(Contact a, Contact b) { return hypot((double)a.x - b.x, (double)a.y - b.y); }
static inline bool touch_has(const Touch *t, uint32_t id) {
    return t->kind == PINCHING ? id == t->pair.a.id || id == t->pair.b.id : t->kind != NO_TOUCH && id == t->single.id;
}
static inline bool touch_may_rest(const Touch *t) { return t->kind == POSSIBLE_TAP || t->kind == GRIPPING; }

static inline void touch_comes(Touch *t, TouchEvents *events, TouchNews news, Contact p, uint32_t mods, uint64_t time) {
    // A new finger can have the number of an old one whose end the system kept for itself.
    if (touch_has(t, p.id)) {
        if (t->kind == DRAGGING)
            touch_at(events, (Contact){p.id, -16, -16}, UI_INBOX_EV_UP, mods, time);
        t->kind = NO_TOUCH;
    }
    if (t->kind == NO_TOUCH) {
        t->kind = news == TOUCH_STOPS ? STOPPING : news == TOUCH_GRIPS ? GRIPPING : POSSIBLE_TAP;
        t->single = p;
        touch_at(events, p, UI_INBOX_EV_MOVE, mods, time);
    } else if (t->kind == POSSIBLE_TAP || t->kind == STOPPING || t->kind == HOLDING || t->kind == PANNING) {
        if (t->kind == PANNING)
            touch_scroll(events, 0, 0, UI_WHEEL_PHASE_ENDED, mods, time);
        const Contact first = t->single;
        t->kind = PINCHING;
        t->pair.a = first;
        t->pair.b = p;
    }
}
static inline void touch_pinches(Touch *t, TouchEvents *events, bool ends, Contact p, uint32_t mods, uint64_t time) {
    const Contact other = p.id == t->pair.a.id ? t->pair.b : t->pair.a;
    if (ends) {
        t->kind = FINISH_PINCH;
        t->single = other;
        return;
    }
    const double old = distance_between(t->pair.a, t->pair.b), now = distance_between(p, other);
    t->pair.a = other;
    t->pair.b = p;
    if (old < 16 || now < 16)
        return;
    touch_at(events, (Contact){0, p.x / 2 + other.x / 2, p.y / 2 + other.y / 2}, UI_INBOX_EV_MOVE, mods, time);
    const int32_t change = (int32_t)lround((fmin(2.0, now / old) - 1) * 65536);
    if (change)
        touch_at(events, (Contact){0, change, 0}, UI_EV_PINCH, mods, time);
}
// Fingers don't hit the same point twice, and a double click has to.
static inline void touch_taps(Touch *t, TouchEvents *events, uint32_t mods, uint64_t time) {
    const bool again = t->tapped.ns && time - t->tapped.ns < TOUCH_AGAIN_NS && distance_between(t->tapped.at, t->single) < TOUCH_NEAR;
    const Contact at = again ? t->tapped.at : t->single;
    t->tapped.at = at;
    t->tapped.ns = time;
    touch_at(events, at, UI_INBOX_EV_DOWN, mods, time);
    touch_at(events, at, UI_INBOX_EV_UP, mods, time);
}

// What a finger means isn't known until it moves, rests or leaves.
static inline void touch_decides(Touch *t, TouchEvents *events, TouchNews news, Contact p, uint32_t mods, uint64_t time) {
    const Contact from = t->single;
    if (news == TOUCH_RESTS && touch_may_rest(t)) {
        t->kind = HOLDING;
    } else if (news == TOUCH_UP && touch_may_rest(t)) {
        touch_taps(t, events, mods, time);
    } else if (news == TOUCH_UP && t->kind == HOLDING) {
        touch_at(events, from, UI_INBOX_EV_DOWN, mods | UI_BUTTON_RIGHT << UI_BUTTON_SHIFT, time);
        touch_at(events, from, UI_INBOX_EV_UP, mods | UI_BUTTON_RIGHT << UI_BUTTON_SHIFT, time);
    } else if (news == TOUCH_MOVES && distance_between(from, p) >= TOUCH_SLIP) {
        const bool drags = t->kind == GRIPPING || t->kind == HOLDING;
        t->kind = drags ? DRAGGING : PANNING;
        t->single = p;
        if (drags) {
            touch_at(events, from, UI_INBOX_EV_DOWN, mods, time);
            touch_at(events, p, UI_INBOX_EV_MOVE, mods, time);
        } else {
            touch_scroll(events, p.x - from.x, p.y - from.y, UI_WHEEL_PHASE_BEGAN, mods, time);
        }
    }
}

static inline TouchEvents move_touch(Touch *t, TouchNews news, Contact p, uint32_t mods, uint64_t time) {
    TouchEvents events = {0};
    if (news == TOUCH_DOWN || news == TOUCH_STOPS || news == TOUCH_GRIPS) {
        touch_comes(t, &events, news, p, mods, time);
        return events;
    }
    if (!touch_has(t, p.id))
        return events;
    const bool lost = news == TOUCH_LOST, ends = lost || news == TOUCH_UP;
    const Contact from = t->single;
    switch (t->kind) {
    case PINCHING:
        touch_pinches(t, &events, ends, p, mods, time);
        return events;
    case POSSIBLE_TAP:
    case STOPPING:
    case GRIPPING:
    case HOLDING:
        touch_decides(t, &events, news, p, mods, time);
        break;
    case PANNING:
        t->single = p;
        if (ends)
            touch_scroll(&events, 0, 0, lost ? UI_WHEEL_PHASE_CANCELLED : UI_WHEEL_PHASE_ENDED, mods, time);
        else
            touch_scroll(&events, p.x - from.x, p.y - from.y, UI_WHEEL_PHASE_CHANGED, mods, time);
        break;
    case DRAGGING:
        touch_at(&events, lost ? (Contact){p.id, -16, -16} : p, ends ? UI_INBOX_EV_UP : UI_INBOX_EV_MOVE, mods, time);
        break;
    case NO_TOUCH:
    case FINISH_PINCH:
        break;
    }
    if (ends)
        t->kind = NO_TOUCH;
    return events;
}
