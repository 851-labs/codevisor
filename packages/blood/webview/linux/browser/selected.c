// What somebody selects, which the middle button pastes elsewhere at once, in every program on Linux. Without a display
// Chromium knows nothing of it, neither of what others selected nor whom to tell.
#include "linux.h"

#include <stdlib.h>
#include <string.h>

#include "include/capi/cef_trace_capi.h"

// ---- Out of a page

// Chromium tells of every selection, also of one that the page made by itself, and a moment after what led to it. It tells
// the words of a password too, so we ask the page for them.
enum { ACT_MS = 1000 };
static uint64_t now_ms(void) { return (uint64_t)cef_now_from_system_trace_time() / 1000; }
static struct {
    enum { NOBODY_SELECTS, BUTTON_IS_DOWN, BUTTON_SELECTS, JUST_ACTED } stage;
    uint32_t slot;
    uint64_t at; // With JUST_ACTED: when.
    uint32_t asked; // How many answers are still to come.
} selecting;
static void ask_selected(const Page *page) {
    selecting.asked++;
    ask_page(page, PAGE_SELECTED);
}
static void begin(const Page *page, int stage) {
    if (selecting.slot != page->slot) selecting.asked = 0;
    selecting.stage = stage;
    selecting.slot = page->slot;
    selecting.at = now_ms();
}
void select_by_pointer(const Page *page, bool is_down) {
    const bool has_selected = selecting.stage == BUTTON_SELECTS && selecting.slot == page->slot;
    begin(page, is_down ? BUTTON_IS_DOWN : JUST_ACTED);
    if (has_selected && !is_down) ask_selected(page);
}
void select_by_key(const Page *page) {
    const bool has_button = selecting.stage == BUTTON_IS_DOWN || selecting.stage == BUTTON_SELECTS;
    if (!has_button) begin(page, JUST_ACTED);
}
void CEF_CALLBACK selection_changed(cef_render_handler_t *self, cef_browser_t *browser, const cef_string_t *text, const cef_range_t *range) {
    (void)self;
    (void)range;
    const Page *page = page_of(browser);
    // Without anything selected the last one stays, as everywhere.
    if (page && page->slot == selecting.slot && text && text->length) {
        if (selecting.stage == BUTTON_IS_DOWN) selecting.stage = BUTTON_SELECTS;
        else if (selecting.stage == JUST_ACTED && now_ms() - selecting.at < ACT_MS) ask_selected(page);
    }
    RELEASE(browser);
}
void selected_there(const Page *page, const char *text) {
    if (selecting.slot != page->slot || !selecting.asked) return;
    selecting.asked--;
    if (*text) say(page->slot, SAY_SELECTED, text, strlen(text), NULL, 0);
}

// ---- Into a page

// Chromium pastes what its own clipboard has. What is selected comes there with the press, and the client gives the real
// one again before the next paste. The click goes first, since it says where. Chromium answers a step of the pointer
// once it has done all that came before.
static struct {
    enum { PASTES_NOTHING, WAITS_FOR_RELEASE, WAITS_FOR_CLICK } stage;
    uint32_t slot;
    int step; // The number of that question.
    cef_registration_t *observer;
} pasting;
static void forget_paste(void) {
    if (pasting.observer) RELEASE(pasting.observer);
    pasting = (typeof(pasting)){0};
}
static void CEF_CALLBACK clicked(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, int number, int is_good, const void *bytes, size_t size) {
    (void)self;
    (void)is_good;
    (void)bytes;
    (void)size;
    if (pasting.stage == WAITS_FOR_CLICK && number == pasting.step) {
        cef_frame_t *frame = browser->get_focused_frame(browser);
        if (frame) {
            frame->paste(frame);
            RELEASE(frame);
        }
        forget_paste();
    }
    RELEASE(browser);
}
static cef_dev_tools_message_observer_t ear = {.base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_method_result = clicked};
void paste_selected(const Page *page, const void *bytes, size_t size) {
    forget_paste();
    if (!give_clipboard(bytes, size)) return;
    pasting.stage = WAITS_FOR_RELEASE;
    pasting.slot = page->slot;
}
void release_middle(const Page *page, const cef_mouse_event_t *at) {
    if (pasting.stage != WAITS_FOR_RELEASE || pasting.slot != page->slot) return;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    Text t = {0};
    put(&t, "{\"type\":\"mouseMoved\",\"x\":");
    put_number(&t, at->x);
    put(&t, ",\"y\":");
    put_number(&t, at->y);
    put(&t, "}");
    pasting.stage = WAITS_FOR_CLICK;
    pasting.step = next_number();
    pasting.observer = host->add_dev_tools_message_observer(host, &ear);
    if (!send_method(host, pasting.step, "Input.dispatchMouseEvent", t.text)) forget_paste();
    free(t.text);
    RELEASE(host);
}
void drop_selected(const Page *page) {
    if (pasting.slot == page->slot) forget_paste();
    if (selecting.slot == page->slot) selecting = (typeof(selecting)){0};
}
