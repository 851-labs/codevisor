// What Chromium says of a page only in the process of that page: whether somebody writes a password there, and what is
// selected. We ask there, and hear both of the same moment. What a frame does for us goes the same way.
#include "linux.h"

#include <stdlib.h>
#include <string.h>

cef_process_message_t *message_named(const char *name) {
    cef_string_t called = string_of(name, strlen(name));
    cef_process_message_t *message = cef_process_message_create(&called);
    cef_string_clear(&called);
    return message;
}

// ---- In the process of the page

void call_in(cef_v8_context_t *context, const char *name, cef_v8_value_t *given, const char *body) {
    Text t = {0};
    const char *const all[] = {"((", name, ") => {", body, "})"};
    for (size_t i = 0; i < COUNT_OF(all); i++) put(&t, all[i]);
    cef_string_t code = string_of(t.text, t.size), nowhere = {0};
    cef_v8_value_t *function = NULL, *nothing = NULL;
    cef_v8_exception_t *problem = NULL;
    if (context->eval(context, &code, &nowhere, 1, &function, &problem) && function) nothing = function->execute_function(function, NULL, 1, &given);
    else RELEASE(given);
    if (nothing) RELEASE(nothing);
    if (function) RELEASE(function);
    if (problem) RELEASE(problem);
    cef_string_clear(&code);
    free(t.text);
}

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
static void answer_what(cef_frame_t *frame, const char *name) {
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
    RELEASE(parts);
}
static void take_folder(cef_frame_t *frame, cef_list_value_t *given) {
    cef_process_message_t *answer = message_named(PAGE_FOLDER);
    cef_list_value_t *parts = answer->get_argument_list(answer);
    cef_string_userfree_t paths = given->get_string(given, 1);
    if (paths) {
        hear_folder(frame, paths);
        cef_string_userfree_free(paths);
    }
    parts->set_int(parts, 0, given->get_int(given, 0));
    frame->send_process_message(frame, PID_BROWSER, answer);
    RELEASE(parts);
}
static void take_value(cef_list_value_t *given) {
    cef_string_userfree_t value = given->get_size(given) ? given->get_string(given, 0) : NULL;
    take_told(value);
    if (value) cef_string_userfree_free(value);
}
static int CEF_CALLBACK asked(cef_render_process_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_process_id_t from, cef_process_message_t *message) {
    (void)self;
    (void)from;
    char *name = take_utf8(message->get_name(message));
    cef_list_value_t *given = message->get_argument_list(message);
    if (!strcmp(name, PAGE_TAKES)) take_value(given);
    else if (!strcmp(name, PAGE_FOLDER)) take_folder(frame, given);
    else answer_what(frame, name);
    free(name);
    RELEASE(given);
    RELEASE(message);
    RELEASE(frame);
    RELEASE(browser);
    return 1;
}
cef_render_process_handler_t in_page = {.base = BASE(cef_render_process_handler_t), .on_process_message_received = asked, .on_context_created = frame_begins, .on_context_released = frame_ends};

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
    Page *page = page_of(browser);
    cef_list_value_t *parts = message->get_argument_list(message);
    char *name = take_utf8(message->get_name(message)), *text = take_utf8(parts->get_string(parts, 1));
    const bool is_secret = parts->get_bool(parts, 0);
    if (page && !strcmp(name, PAGE_WRITES)) writes_there(page, is_secret);
    if (page && !strcmp(name, PAGE_SUGGESTS)) suggested_there(page, frame, text ? text : "", parts);
    if (!strcmp(name, PAGE_FOLDER)) folder_heard(parts->get_int(parts, 0));
    if (page && !strcmp(name, PAGE_SELECTED)) selected_there(page, is_secret ? "" : text);
    free(text);
    free(name);
    RELEASE(parts);
    RELEASE(message);
    RELEASE(frame);
    RELEASE(browser);
    return 1;
}
