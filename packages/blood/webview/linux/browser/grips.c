// The grips at the ends of what somebody selected with a finger, and the one at the caret. Chromium says where they are and
// hears the finger that moves one. The client draws them, over the page.
#include "asks/asks.h"

#include <string.h>

enum { MOST_HANDLES = 24 };
// Chromium keeps its handles and says only what changes in one, piece by piece.
static struct { uint32_t slot; int id; bool is_there, was_said; GuestGrip grip; } handles[MOST_HANDLES];

static void say_grips(void *slot) {
    const Page *page = page_in((uint32_t)(uintptr_t)slot);
    if (!page) return;
    const Corner corner = corner_of(page);
    const float scale = (float)scale_of(page);
    GuestGrips all = {.has_menu = has_menu(page)};
    for (size_t i = 0; i < COUNT_OF(handles); i++) {
        if (handles[i].slot != page->slot) continue;
        handles[i].was_said = handles[i].is_there;
        if (!handles[i].is_there || all.count == MOST_GUEST_GRIPS) continue;
        GuestGrip *grip = &all.grips[all.count++];
        *grip = handles[i].grip;
        grip->x += (float)corner.x / scale;
        grip->y += (float)corner.y / scale;
    }
    say(page->slot, SAY_GRIPS, &all, sizeof all, NULL, 0);
}
bool has_grips(const Page *page) {
    size_t i = 0;
    while (i < COUNT_OF(handles) && !(handles[i].slot == page->slot && (handles[i].is_there || handles[i].was_said))) i++;
    return i < COUNT_OF(handles);
}
void grips_changed(const Page *page) { if (has_grips(page)) later(say_grips, (void *)(uintptr_t)page->slot); }
void drop_grips(const Page *page) {
    for (size_t i = 0; i < COUNT_OF(handles); i++) if (handles[i].slot == page->slot) memset(&handles[i], 0, sizeof handles[i]);
}
static size_t handle_of(const Page *page, int id) {
    for (size_t i = 0; i < COUNT_OF(handles); i++) if (handles[i].slot == page->slot && handles[i].id == id) return i;
    size_t at = 0;
    while (at < COUNT_OF(handles) && handles[at].slot) at++;
    // One that isn't there any more gives its place to a new one.
    if (at == COUNT_OF(handles)) for (at = 0; at < COUNT_OF(handles) - 1 && handles[at].is_there; at++) {}
    memset(&handles[at], 0, sizeof handles[at]);
    handles[at].slot = page->slot;
    handles[at].id = id;
    return at;
}

void CEF_CALLBACK grip_measured(cef_render_handler_t *self, cef_browser_t *browser, cef_horizontal_alignment_t side, cef_size_t *size) {
    (void)self;
    (void)side;
    *size = (cef_size_t){GUEST_GRIP_SIZE, GUEST_GRIP_SIZE};
    RELEASE(browser);
}
void CEF_CALLBACK grip_changed(cef_render_handler_t *self, cef_browser_t *browser, const cef_touch_handle_state_t *now) {
    (void)self;
    static const uint32_t sides[] = {[CEF_HORIZONTAL_ALIGNMENT_LEFT] = GUEST_GRIP_START, [CEF_HORIZONTAL_ALIGNMENT_CENTER] = GUEST_GRIP_CARET, [CEF_HORIZONTAL_ALIGNMENT_RIGHT] = GUEST_GRIP_END};
    const Page *page = page_of(browser);
    if (page) {
        const size_t i = handle_of(page, now->touch_handle_id);
        GuestGrip *grip = &handles[i].grip;
        if (now->flags & CEF_THS_FLAG_ORIENTATION && now->orientation < COUNT_OF(sides)) grip->side = sides[now->orientation];
        if (now->flags & CEF_THS_FLAG_ORIGIN) { grip->x = (float)now->origin.x; grip->y = (float)now->origin.y; }
        if (now->flags & CEF_THS_FLAG_ALPHA) grip->strength = now->alpha;
        if (now->flags & CEF_THS_FLAG_ENABLED) handles[i].is_there = now->enabled;
        grips_changed(page);
    }
    RELEASE(browser);
}
