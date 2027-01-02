// What Chromium says of a page only in the process of that page: whether somebody writes a password there, and what is
// selected. We ask there, and hear both of the same moment.
#include "linux.h"

#include <stdlib.h>
#include <string.h>

static cef_process_message_t *message_named(const char *name) {
    cef_string_t called = string_of(name, strlen(name));
    cef_process_message_t *message = cef_process_message_create(&called);
    cef_string_clear(&called);
    return message;
}

// ---- In the process of the page

static struct { bool is_secret; char *selected; } found;
static void CEF_CALLBACK look(cef_domvisitor_t *self, cef_domdocument_t *document) {
    (void)self;
    cef_domnode_t *node = document->get_focused_node(document);
    found.is_secret = node && node->is_form_control_element(node) && node->get_form_control_element_type(node) == DOM_FORM_CONTROL_TYPE_INPUT_PASSWORD;
    found.selected = found.is_secret ? NULL : take_utf8(document->get_selection_as_text(document));
    if (node) RELEASE(node);
    RELEASE(document);
}
static cef_domvisitor_t visitor = {.base = BASE(cef_domvisitor_t), .visit = look};
static int CEF_CALLBACK asked(cef_render_process_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_process_id_t from, cef_process_message_t *message) {
    (void)self;
    (void)from;
    char *name = take_utf8(message->get_name(message));
    cef_process_message_t *answer = message_named(name);
    cef_list_value_t *parts = answer->get_argument_list(answer);
    found = (typeof(found)){0};
    frame->visit_dom(frame, &visitor);
    parts->set_bool(parts, 0, found.is_secret);
    if (found.selected && !strcmp(name, PAGE_SELECTED)) {
        cef_string_t text = string_of(found.selected, strlen(found.selected));
        parts->set_string(parts, 1, &text);
        cef_string_clear(&text);
    }
    frame->send_process_message(frame, PID_BROWSER, answer);
    free(found.selected);
    free(name);
    RELEASE(parts);
    RELEASE(message);
    RELEASE(frame);
    RELEASE(browser);
    return 1;
}
cef_render_process_handler_t in_page = {.base = BASE(cef_render_process_handler_t), .on_process_message_received = asked};

// ---- In ours

void ask_page(const Page *page, const char *what) {
    cef_frame_t *frame = page->browser->get_focused_frame(page->browser);
    if (!frame) return;
    frame->send_process_message(frame, PID_RENDERER, message_named(what));
    RELEASE(frame);
}
int CEF_CALLBACK page_answered(cef_client_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_process_id_t from, cef_process_message_t *message) {
    (void)self;
    (void)from;
    const Page *page = page_of(browser);
    cef_list_value_t *parts = message->get_argument_list(message);
    char *name = take_utf8(message->get_name(message)), *text = take_utf8(parts->get_string(parts, 1));
    const bool is_secret = parts->get_bool(parts, 0);
    if (page && !strcmp(name, PAGE_WRITES)) writes_there(page, is_secret);
    if (page && !strcmp(name, PAGE_SELECTED)) selected_there(page, is_secret ? "" : text);
    free(text);
    free(name);
    RELEASE(parts);
    RELEASE(message);
    RELEASE(frame);
    RELEASE(browser);
    return 1;
}
