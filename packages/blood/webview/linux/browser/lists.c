// What a field of a page suggests, from its `<datalist>`. Chromium would show that in a window, and there is none here. So
// lists.js runs in each frame and finds out what fits, and the client draws it over the page.
#include "linux.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

// ---- In the process of the page

static const char script[] = {
#embed "lists.js"
    , 0};
// The list that was told last, and what takes the value of a row in it.
static struct { cef_v8_context_t *context; cef_v8_value_t *take; } told;
static void forget_told(void) {
    if (told.context) RELEASE(told.context);
    if (told.take) RELEASE(told.take);
    told = (typeof(told)){0};
}
enum { ROWS, TAKE, NUMBERS };
// `tell(rows, take, x, y, w, h, and for a frame inside another where the pointer was, for itself and for the whole page)`,
// or `tell("")` once there is none.
static int CEF_CALLBACK tell(cef_v8_handler_t *self, const cef_string_t *name, cef_v8_value_t *object, size_t count, cef_v8_value_t *const *all, cef_v8_value_t **result, cef_string_t *problem) {
    (void)self;
    (void)name;
    (void)result;
    (void)problem;
    forget_told();
    told.context = cef_v8_context_get_current_context();
    cef_process_message_t *message = message_named(PAGE_SUGGESTS);
    cef_list_value_t *parts = message->get_argument_list(message);
    cef_string_userfree_t rows = count ? all[ROWS]->get_string_value(all[ROWS]) : NULL;
    if (rows) {
        parts->set_string(parts, 1, rows);
        cef_string_userfree_free(rows);
    }
    for (size_t i = NUMBERS; i < count; i++) parts->set_double(parts, i, all[i]->get_double_value(all[i]));
    for (size_t i = 0; i < count; i++) {
        if (i == TAKE) told.take = all[i];
        else RELEASE(all[i]);
    }
    cef_frame_t *frame = told.context->get_frame(told.context);
    if (frame) {
        frame->send_process_message(frame, PID_BROWSER, message);
        RELEASE(frame);
    } else RELEASE(message);
    RELEASE(parts);
    if (object) RELEASE(object);
    return 1;
}
static cef_v8_handler_t teller = {.base = BASE(cef_v8_handler_t), .execute = tell};
void CEF_CALLBACK frame_begins(cef_render_process_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_v8_context_t *context) {
    (void)self;
    cef_string_t name = string_of("tell", 4);
    call_in(context, "tell", cef_v8_value_create_function(&name, &teller), script);
    cef_string_clear(&name);
    RELEASE(context);
    RELEASE(frame);
    RELEASE(browser);
}
void CEF_CALLBACK frame_ends(cef_render_process_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_v8_context_t *context) {
    (void)self;
    if (told.context) {
        context->base.add_ref(&context->base);
        if (told.context->is_same(told.context, context)) forget_told();
    }
    RELEASE(context);
    RELEASE(frame);
    RELEASE(browser);
}
void take_told(const cef_string_t *value) {
    if (!told.take || !told.context->enter(told.context)) return;
    cef_v8_context_t *context = told.context;
    context->base.add_ref(&context->base);
    cef_v8_value_t *take = told.take;
    take->base.add_ref(&take->base);
    cef_v8_value_t *const given[] = {value ? cef_v8_value_create_string(value) : cef_v8_value_create_undefined()};
    cef_v8_value_t *nothing = take->execute_function(take, NULL, 1, given);
    if (nothing) RELEASE(nothing);
    RELEASE(take);
    context->exit(context);
    RELEASE(context);
}

// ---- In ours

enum { MOST_TOLD = 1 << 18 };
static struct { const Page *page; cef_frame_t *frame; } shown;
static void forget_shown(void) {
    if (shown.frame) RELEASE(shown.frame);
    shown = (typeof(shown)){0};
}
void drop_list(const Page *page) {
    if (shown.page == page) forget_shown();
}
// Without a value the frame tells no list any more.
static void answer(cef_frame_t *frame, const cef_string_t *value) {
    cef_process_message_t *message = message_named(PAGE_TAKES);
    cef_list_value_t *parts = message->get_argument_list(message);
    if (value) parts->set_string(parts, 0, value);
    RELEASE(parts);
    if (frame->is_valid(frame)) frame->send_process_message(frame, PID_RENDERER, message);
    else RELEASE(message);
}
void suggested_there(Page *page, cef_frame_t *frame, const char *told_rows, cef_list_value_t *parts) {
    if (page->is_tools || is_guest(page->browser)) {
        if (*told_rows) answer(frame, NULL);
        return;
    }
    const size_t size = strlen(told_rows);
    Json *is_good = size && size < MOST_TOLD ? json_of(told_rows, size) : NULL;
    if (!is_good && shown.page != page) return;
    forget_shown();
    Text t = {0};
    if (is_good) {
        RELEASE(is_good);
        frame->base.add_ref(&frame->base);
        shown = (typeof(shown)){page, frame};
        double at[8] = {0};
        for (size_t i = 0; i < COUNT_OF(at) && NUMBERS + i < parts->get_size(parts); i++) at[i] = parts->get_double(parts, NUMBERS + i);
        cef_browser_host_t *host = page->browser->get_host(page->browser);
        const double zoom = pow(1.2, host->get_zoom_level(host)), by = zoom * fit_of(page).device_scale * scale_of(page);
        RELEASE(host);
        const Corner corner = corner_of(page);
        const double points[] = {at[0] + at[6] / zoom - at[4], at[1] + at[7] / zoom - at[5], at[2], at[3]};
        put(&t, "{\"place\":[");
        for (size_t i = 0; i < COUNT_OF(points); i++) {
            if (i) put(&t, ",");
            put_number(&t, lround(points[i] * by) + (i == 0 ? corner.x : i == 1 ? corner.y : 0));
        }
        put(&t, "],\"list\":");
        put(&t, told_rows);
        put(&t, "}");
    } else put(&t, "{\"place\":[0,0,0,0],\"list\":{\"rows\":[],\"marked\":-1}}");
    set_json(&news_of(page)->suggested, t.text);
}
void take_row(const Page *page, const void *bytes, size_t size) {
    if (shown.page != page) return;
    cef_string_t value = string_of(bytes, size);
    answer(shown.frame, &value);
    cef_string_clear(&value);
}
