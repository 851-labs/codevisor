#include "system.h"

#include <math.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../heard.h"
#include "include/capi/cef_trace_capi.h"

enum { MOST_NEWS = 16384, MOST_FETCHED = 4096, ICON_SIDE = 32, SETTLED_MS = 90, REFRESH_MS = 250 };

Page *pages;
static int last_number;
int next_number(void) { return ++last_number; }

Page *page_in(uint32_t slot) {
    Page *p = pages;
    while (p && p->slot != slot) p = p->next;
    return p;
}
Page *page_of(cef_browser_t *browser) {
    const int id = browser->get_identifier(browser);
    Page *p = pages;
    while (p && p->id != id) p = p->next;
    return p;
}
Page *add_page(uint32_t slot, const Place *place) {
    Page *p = calloc(1, sizeof *p);
    if (!p) return NULL;
    *p = (Page){.next = pages, .slot = slot, .place = *place, .news = {.matches = -1, .match_index = -1, .zoom = -1}};
    return pages = p;
}

// ---- What the client hears

static void drop_rows(Row **rows) {
    for (Row *row; (row = *rows);) {
        *rows = row->next;
        free(row->json);
        free(row);
    }
}
static void clear_news(News *n, bool also_rows) {
    char *const texts[] = {n->title, n->address, n->icon, n->dialog, n->activity, n->resize, n->response, n->menu, n->files, n->hint, n->evaluated};
    for (size_t i = 0; i < COUNT_OF(texts); i++) free(texts[i]);
    if (also_rows) {
        drop_rows(&n->links);
        drop_rows(&n->downloads);
    }
    *n = (News){.links = n->links, .downloads = n->downloads, .matches = -1, .match_index = -1, .zoom = -1};
}
void set_json(char **field, char *json) {
    free(*field);
    *field = json;
}
void add_row(Row **rows, uint32_t id, char *json) {
    for (Row **at = rows; id && *at; at = &(*at)->next) {
        if ((*at)->id != id) continue;
        Row *old = *at;
        *at = old->next;
        free(old->json);
        free(old);
        break;
    }
    Row *row = json ? calloc(1, sizeof *row) : NULL;
    if (!row) return;
    *row = (Row){.id = id, .json = json};
    while (*rows) rows = &(*rows)->next;
    *rows = row;
}

static bool is_sending;
static void send_soon(void *unused) {
    (void)unused;
    is_sending = false;
    send_news();
}
News *news_of(Page *page) {
    page->news.is_new = true;
    if (!is_sending) {
        is_sending = true;
        later(send_soon, NULL);
    }
    return &page->news;
}
void begin_news(Page *page) {
    clear_news(news_of(page), false);
    page->news.is_new = page->news.started = true;
    page->picture = page->icon = 0;
    // The client forgets the icon now too, also where only the address changes and Chromium says it again.
    free(page->icon_link);
    page->icon_link = NULL;
}

static void put_name(Text *t, const char *name) {
    put(t, t->size ? "," : "{");
    put_quoted(t, name);
    put(t, ":");
}
static void put_flag(Text *t, const char *name, bool is_set) {
    if (!is_set) return;
    put_name(t, name);
    put(t, "true");
}
static void put_count(Text *t, const char *name, int count) {
    if (count < 0) return;
    put_name(t, name);
    put_number(t, count);
}
static void put_json(Text *t, const char *name, const char *json) {
    if (!json) return;
    put_name(t, name);
    put(t, json);
}
static void put_rows(Text *t, const char *name, const Row *rows) {
    if (!rows) return;
    put_name(t, name);
    for (const Row *row = rows; row; row = row->next) {
        put(t, row == rows ? "[" : ",");
        put(t, row->json);
    }
    put(t, "]");
}
static Text written(const News *n) {
    Text t = {0};
    put_flag(&t, "started", n->started);
    put_flag(&t, "finished", n->finished);
    put_flag(&t, "closed", n->closed);
    put_flag(&t, "changed", n->changed);
    if (n->picture != PICTURE_NONE) {
        put_name(&t, "picture");
        put(&t, n->picture == PICTURE_TAKEN ? "true" : "false");
    }
    if (n->has_history) {
        put_count(&t, "back", n->back);
        put_count(&t, "forward", n->forward);
    }
    if (n->has_error) {
        put_name(&t, "error");
        put_number(&t, n->error);
    }
    if (n->has_dismissed) put_count(&t, "dismissed", (int)n->dismissed);
    put_count(&t, "matches", n->matches);
    put_count(&t, "matchIndex", n->match_index);
    put_count(&t, "zoom", n->zoom);
    if (n->tools) put_count(&t, "tools", (int)n->tools);
    put_json(&t, "title", n->title);
    put_json(&t, "address", n->address);
    put_json(&t, "icon", n->icon);
    put_json(&t, "dialog", n->dialog);
    put_json(&t, "activity", n->activity);
    put_json(&t, "resize", n->resize);
    put_json(&t, "response", n->response);
    put_json(&t, "menu", n->menu);
    put_json(&t, "files", n->files);
    put_json(&t, "hint", n->hint);
    put_json(&t, "evaluated", n->evaluated);
    put_rows(&t, "links", n->links);
    put_rows(&t, "downloads", n->downloads);
    if (t.size) put(&t, "}");
    return t;
}
// A page that the client hasn't heard the last news of collects the next ones, so a busy page can't flood it.
void send_news(void) {
    for (Page *p = pages; p; p = p->next) {
        if (!p->news.is_new || p->is_waiting) continue;
        Text t = written(&p->news);
        if (t.size > MOST_NEWS && p->news.response) {
            // A large answer that nobody has to have must not turn a good page into a failed one.
            set_json(&p->news.response, NULL);
            free(t.text);
            t = written(&p->news);
        }
        clear_news(&p->news, true);
        if (!t.size) continue;
        p->is_waiting = true;
        say(p->slot, SAY_UPDATE, NULL, 0, t.text, t.size);
        free(t.text);
    }
}

// ---- The page and its window

static void drop_session(Session *s) {
    if (!s) return;
    free(s->user);
    free(s->password);
    free(s->host);
    free(s);
}
void drop_page(Page *page) {
    for (Page **at = &pages; *at; at = &(*at)->next) {
        if (*at != page) continue;
        *at = page->next;
        break;
    }
    for (Page *p = pages; p; p = p->next) if (p->tools == page->slot) p->tools = 0;
    // Its last news has to come first. The client may not have asked for more yet, but nothing follows.
    page->is_waiting = false;
    Text t = page->news.is_new ? written(&page->news) : (Text){0};
    if (t.size) say(page->slot, SAY_UPDATE, NULL, 0, t.text, t.size);
    free(t.text);
    say(page->slot, SAY_GONE, NULL, 0, NULL, 0);
    clear_dialog(page);
    drop_transfers(page);
    if (page->observer) RELEASE(page->observer);
    if (page->browser) RELEASE(page->browser);
    forget_place(page);
    clear_news(&page->news, true);
    drop_session(page->session);
    drop_orders(page->kept);
    free(page->icon_link);
    free(page->link);
    free(page->home);
    free(page->script);
    free(page->goes_to);
    free(page);
}
Fit fit_of(const Page *page) {
    const Fit whole = {page->place.width, page->place.height, 1};
    const double scale = scale_of(page);
    if (!page->has_device) return whole;
    // All of it is in the pane, and never larger than in real life.
    const double wide = whole.width / scale / page->device.width, high = whole.height / scale / page->device.height;
    const double device = fmin(1, fmin(wide, high));
    return (Fit){(int)lround(page->device.width * device * scale), (int)lround(page->device.height * device * scale), device};
}
void close_page(Page *page, bool at_once) {
    if (at_once) page->stage = page->browser ? CLOSING : CLOSED;
    if (!page->browser) return;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->close_browser(host, at_once);
    RELEASE(host);
}

// ---- The tools for developers, which the client asks with too

// To a frame that runs in a program of its own, or to the page with NULL.
static bool send_to(const char *frame, cef_browser_host_t *host, int number, const char *method, const char *params) {
    Text t = {0};
    put(&t, "{\"id\":");
    put_number(&t, number);
    if (frame) {
        put(&t, ",\"sessionId\":");
        put_quoted(&t, frame);
    }
    put(&t, ",\"method\":");
    put_quoted(&t, method);
    put(&t, ",\"params\":");
    put(&t, params);
    put(&t, "}");
    const bool is_sent = t.text && host->send_dev_tools_message(host, t.text, t.size);
    free(t.text);
    return is_sent;
}
bool send_method(cef_browser_host_t *host, int number, const char *method, const char *params) { return send_to(NULL, host, number, method, params); }
static bool is_dark;
void dress(const Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    send_method(host, next_number(), "Emulation.setEmulatedMedia", is_dark ? "{\"features\":[{\"name\":\"prefers-color-scheme\",\"value\":\"dark\"}]}"
                                                                           : "{\"features\":[{\"name\":\"prefers-color-scheme\",\"value\":\"light\"}]}");
    RELEASE(host);
}
void dress_pages(bool dark) {
    is_dark = dark;
    for (Page *p = pages; p; p = p->next) {
        if (!p->browser) continue;
        if (!tools_choose_look(p)) dress(p);
        touch_page(p);
    }
}
Page *begun_page(cef_browser_t *browser) {
    Page *page = page_of(browser);
    return page && !page->goes_to ? page : NULL;
}
// Chromium keeps both for every page that comes, and says so when `number` comes back.
static void give_script(const char *frame, cef_browser_host_t *host, const Page *page, int number) {
    Text t = {0};
    put(&t, "{\"source\":");
    put_quoted(&t, page->script);
    // A frame is there already when we hear of it.
    put(&t, frame ? ",\"runImmediately\":true}" : "}");
    send_to(frame, host, next_number(), "Page.enable", "{}");
    send_to(frame, host, number, "Page.addScriptToEvaluateOnNewDocument", t.text);
    free(t.text);
}
static void begin_with_script(Page *page, cef_browser_host_t *host) {
    page->install = next_number();
    // A frame from elsewhere is a program of its own, and gets nothing that the page has.
    send_method(host, next_number(), "Target.setAutoAttach", "{\"autoAttach\":true,\"waitForDebuggerOnStart\":false,\"flatten\":true}");
    give_script(NULL, host, page, page->install);
}
typedef struct { uint32_t slot; char *frame; } NewFrame;
static void meet_frame(void *context) {
    NewFrame *new = context;
    const Page *page = page_in(new->slot);
    if (page && page->browser && page->script) {
        cef_browser_host_t *host = page->browser->get_host(page->browser);
        give_script(new->frame, host, page, next_number());
        RELEASE(host);
    }
    free(new->frame);
    free(new);
}
static void CEF_CALLBACK happened(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, const cef_string_t *method, const void *params, size_t size) {
    (void)self;
    const Page *page = page_of(browser);
    char *name = page && page->script ? utf8_of(method) : NULL;
    Json *json = name && !strcmp(name, "Target.attachedToTarget") ? json_of(params, size) : NULL;
    NewFrame *new = json ? calloc(1, sizeof *new) : NULL;
    if (new) {
        // Chromium takes no message while it tells of this one.
        *new = (NewFrame){page->slot, json_text(json, "sessionId")};
        later(meet_frame, new);
    }
    free(name);
    if (json) RELEASE(json);
    RELEASE(browser);
}
void join_page(Page *page, cef_browser_t *browser) {
    cef_browser_host_t *host = browser->get_host(browser);
    page->browser = browser;
    page->id = browser->get_identifier(browser);
    page->observer = host->add_dev_tools_message_observer(host, &observer);
    if (page->script) begin_with_script(page, host);
    RELEASE(host);
    dress(page);
    news_of(page)->started = true;
}
static void device_set(Page *page, bool is_done) {
    Text t = {0};
    put(&t, "{\"id\":");
    put_number(&t, (long long)page->resize.id);
    put(&t, is_done ? ",\"ok\":true}" : ",\"ok\":false}");
    set_json(&news_of(page)->resize, t.text);
    page->resize = (Ask){0};
}
// What the page says with the size that it has now.
static bool send_device(Page *page, int first, int last) {
    char size[256];
    const Device *d = &page->device;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    snprintf(size, sizeof size, "{\"width\":%u,\"height\":%u,\"scale\":%f,\"dontSetVisibleSize\":true,\"deviceScaleFactor\":%f,\"mobile\":%s}", d->width,
             d->height, fit_of(page).device_scale, d->ratio, d->is_mobile ? "true" : "false");
    const bool is_sent = page->observer &&
        (page->has_device ? send_method(host, first, "Emulation.setDeviceMetricsOverride", size) : send_method(host, first, "Emulation.clearDeviceMetricsOverride", "{}")) &&
        send_method(host, last, "Emulation.setTouchEmulationEnabled", d->has_touch ? "{\"enabled\":true}" : "{\"enabled\":false}");
    RELEASE(host);
    return is_sent;
}
void repeat_device(Page *page) { if (page->has_device) send_device(page, next_number(), next_number()); }
void set_device(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return;
    page->device = (Device){.width = (uint32_t)json_number(json, "width"), .height = (uint32_t)json_number(json, "height"),
                            .ratio = json_number(json, "ratio"), .is_mobile = json_flag(json, "mobile"), .has_touch = json_flag(json, "touch")};
    page->resize = (Ask){(uint64_t)json_number(json, "id"), next_number(), next_number()};
    RELEASE(json);
    page->has_device = page->device.width && page->device.height;
    page->is_photographed = false;
    if (send_device(page, page->resize.first, page->resize.last)) place_page(page);
    else device_set(page, false);
}


// ---- After somebody did something

static void settled(void *context) {
    const uint64_t which = (uintptr_t)context;
    Page *page = page_in((uint32_t)which);
    if (!page || !page->browser || (page->touches & 0xFFFFu) != which >> 32) return;
    if (page->has_device) {
        // The pane may have another size now.
        send_device(page, next_number(), next_number());
        place_page(page);
    }
    // Control with the wheel changes it, and Chromium tells nobody.
    publish_zoom(page);
    news_of(page)->changed = true;
}
void touch_page(Page *page) {
    const uint64_t now = (uint64_t)cef_now_from_system_trace_time() / 1000;
    if (now >= page->next_refresh && !page->picture) {
        page->next_refresh = now + REFRESH_MS;
        news_of(page)->changed = true;
    }
    page->touches++;
    later_by(SETTLED_MS, settled, (void *)(uintptr_t)((uint64_t)(page->touches & 0xFFFFu) << 32 | page->slot));
}

// Without a value the page could not be asked.
static void page_checked(Page *page, bool is_known, bool is_safe) {
    Text t = {0};
    put(&t, "{\"id\":");
    put_number(&t, (long long)page->check.id);
    put(&t, is_safe ? ",\"safe\":true" : ",\"safe\":false");
    put(&t, is_known ? ",\"known\":true}" : ",\"known\":false}");
    set_json(&news_of(page)->activity, t.text);
    page->check = (Ask){0};
}
void check_page(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return;
    page->check = (Ask){.id = (uint64_t)json_number(json, "id"), .first = next_number()};
    char *expression = json_text(json, "expression");
    Text t = {0};
    put(&t, "{\"expression\":");
    put_quoted(&t, expression);
    put(&t, ",\"returnByValue\":true}");
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    const bool is_inspected = (host->has_dev_tools(host) || page->tools) && !json_flag(json, "inspected");
    if (is_inspected || !page->observer || !send_method(host, page->check.first, "Runtime.evaluate", t.text)) page_checked(page, false, false);
    RELEASE(host);
    free(t.text);
    free(expression);
    RELEASE(json);
}
static void check_answered(Page *page, const void *bytes, size_t size) {
    Json *json = bytes ? json_of(bytes, size) : NULL;
    cef_string_t result = string_of("result", 6), value = string_of("value", 5);
    Json *said = json ? json->get_dictionary(json, &result) : NULL;
    const bool is_known = said && said->get_type(said, &value) == VTYPE_BOOL;
    page_checked(page, is_known, is_known && said->get_bool(said, &value));
    if (said) RELEASE(said);
    if (json) RELEASE(json);
    cef_string_clear(&result);
    cef_string_clear(&value);
}
static void evaluated(Page *page, const void *bytes, size_t size) {
    Json *json = bytes ? json_of(bytes, size) : NULL;
    cef_string_t result = string_of("result", 6), value = string_of("value", 5);
    Json *said = json ? json->get_dictionary(json, &result) : NULL;
    Text t = {0};
    put(&t, "{");
    if (said && said->get_type(said, &value) == VTYPE_STRING) {
        cef_string_userfree_t text = said->get_string(said, &value);
        char *whole = utf8_of(text);
        put(&t, "\"text\":");
        put_quoted(&t, whole);
        free(whole);
        if (text) cef_string_userfree_free(text);
    }
    put(&t, "}");
    page->evaluation = 0;
    set_json(&news_of(page)->evaluated, t.text);
    if (said) RELEASE(said);
    if (json) RELEASE(json);
    cef_string_clear(&result);
    cef_string_clear(&value);
}
void evaluate(Page *page, const char *script) {
    Text t = {0};
    put(&t, "{\"expression\":");
    put_quoted(&t, script);
    put(&t, ",\"awaitPromise\":true,\"returnByValue\":true}");
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    page->evaluation = next_number();
    if (!page->observer || !send_method(host, page->evaluation, "Runtime.evaluate", t.text)) evaluated(page, NULL, 0);
    RELEASE(host);
    free(t.text);
}
static void go_on(void *slot) {
    Page *page = page_in((uint32_t)(uintptr_t)slot);
    cef_frame_t *frame = page && page->browser && page->goes_to ? page->browser->get_main_frame(page->browser) : NULL;
    if (!frame) return;
    cef_string_t address = string_of(page->goes_to, strlen(page->goes_to));
    frame->load_url(frame, &address);
    cef_string_clear(&address);
    RELEASE(frame);
}
static void CEF_CALLBACK answered(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, int number, int is_good, const void *bytes, size_t size) {
    (void)self;
    Page *page = page_of(browser);
    RELEASE(browser);
    if (!page || !number) return;
    hear_here(page, number, is_good ? bytes : NULL, size);
    if (number == page->install) {
        // Chromium allows no other page while it tells of this one.
        page->install = 0;
        later(go_on, (void *)(uintptr_t)page->slot);
    }
    if (number == page->evaluation) evaluated(page, is_good ? bytes : NULL, size);
    if (number == page->check.first) check_answered(page, is_good ? bytes : NULL, size);
    if (number == page->resize.first && !is_good) device_set(page, false);
    if (number == page->resize.last) device_set(page, is_good);
}
// It comes before the one above, which hears only what nobody takes here.
static int CEF_CALLBACK spoke(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, const void *message, size_t size) {
    (void)self;
    Page *page = page_of(browser);
    RELEASE(browser);
    const bool is_taken = page && page->is_driven && is_for_driver(message, size);
    if (is_taken) say(page->slot, SAY_HEARD, NULL, 0, message, size);
    return is_taken;
}
cef_dev_tools_message_observer_t observer = {.base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_message = spoke,
                                             .on_dev_tools_method_result = answered, .on_dev_tools_event = happened};

static void shrink(Json *place, double by) {
    static const char *const names[] = {"x", "y"};
    for (size_t i = 0; i < COUNT_OF(names); i++) {
        cef_string_t key = string_of(names[i], 1);
        if (place->has_key(place, &key)) place->set_double(place, &key, json_number(place, names[i]) * by);
        cef_string_clear(&key);
    }
}
// The same with each place where the smaller picture of the device has it. The caller frees it.
static char *shrunk(const void *bytes, size_t size, double by) {
    cef_string_t text = string_of(bytes, size), params_key = string_of("params", 6), points_key = string_of("touchPoints", 11);
    cef_value_t *value = cef_parse_json(&text, JSON_PARSER_RFC);
    Json *all = value ? value->get_dictionary(value) : NULL, *params = all ? all->get_dictionary(all, &params_key) : NULL;
    cef_list_value_t *points = params ? params->get_list(params, &points_key) : NULL;
    if (params) shrink(params, by);
    for (size_t i = 0; points && i < points->get_size(points); i++) {
        Json *point = points->get_dictionary(points, i);
        if (!point) continue;
        shrink(point, by);
        RELEASE(point);
    }
    if (points) RELEASE(points);
    if (params) RELEASE(params);
    if (all) RELEASE(all);
    char *written = NULL;
    if (value) {
        value->base.add_ref(&value->base);
        written = take_utf8(cef_write_json(value, JSON_WRITER_DEFAULT));
        RELEASE(value);
    }
    cef_string_clear(&points_key);
    cef_string_clear(&params_key);
    cef_string_clear(&text);
    return written;
}
void speak_to(Page *page, const void *bytes, size_t size, bool is_point) {
    const double scale = fit_of(page).device_scale;
    char *other = is_point && scale > 0 && scale < 0.9999 ? shrunk(bytes, size, scale) : NULL;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    page->is_driven = true;
    host->send_dev_tools_message(host, other ? other : bytes, other ? strlen(other) : size);
    RELEASE(host);
    free(other);
}

void publish_zoom(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    news_of(page)->zoom = (int)lround(100 * pow(1.2, host->get_zoom_level(host)));
    RELEASE(host);
}

// ---- Questions of a page. Chromium waits with the page until the client has an answer.

void clear_dialog(Page *page) {
    if (page->dialog) RELEASE(page->dialog);
    page->dialog = NULL;
    page->question = 0;
}
void answer_dialog(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return;
    if (page->dialog && (uint32_t)json_number(json, "id") == page->question) {
        char *text = json_text(json, "text");
        cef_string_t answer = string_of(text, text ? strlen(text) : 0);
        cef_jsdialog_callback_t *dialog = page->dialog;
        page->dialog = NULL;
        page->question = 0;
        dialog->cont(dialog, json_flag(json, "accept"), &answer);
        RELEASE(dialog);
        cef_string_clear(&answer);
        free(text);
    }
    RELEASE(json);
}

// ---- A small file through the proxy of the page, without its cookies, cache or redirects

typedef struct {
    cef_urlrequest_client_t client;
    atomic_int references;
    uint32_t slot;
    uint64_t id;
    size_t size;
    char data[MOST_FETCHED + 1];
} Fetching;
static void CEF_CALLBACK fetching_kept(cef_base_ref_counted_t *self) { atomic_fetch_add(&((Fetching *)self)->references, 1); }
static int CEF_CALLBACK fetching_dropped(cef_base_ref_counted_t *self) {
    if (atomic_fetch_sub(&((Fetching *)self)->references, 1) != 1) return 0;
    free(self);
    return 1;
}
static int CEF_CALLBACK fetching_is_last(cef_base_ref_counted_t *self) { return atomic_load(&((Fetching *)self)->references) == 1; }
static void CEF_CALLBACK more_fetched(cef_urlrequest_client_t *self, cef_urlrequest_t *request, const void *data, size_t size) {
    Fetching *f = (Fetching *)self;
    if (size > MOST_FETCHED - f->size) request->cancel(request);
    else {
        memcpy(f->data + f->size, data, size);
        f->size += size;
    }
    RELEASE(request);
}
static void CEF_CALLBACK all_fetched(cef_urlrequest_client_t *self, cef_urlrequest_t *request) {
    Fetching *f = (Fetching *)self;
    Page *page = page_in(f->slot);
    cef_response_t *response = request->get_response(request);
    if (page && response && request->get_request_status(request) == UR_SUCCESS && response->get_status(response) == 200) {
        Text t = {0};
        put(&t, "{\"id\":");
        put_number(&t, (long long)f->id);
        put(&t, ",\"body\":");
        put_quoted(&t, f->data);
        put(&t, "}");
        set_json(&news_of(page)->response, t.text);
    }
    if (response) RELEASE(response);
    RELEASE(request);
}
void fetch_page(Page *page, const void *bytes, size_t size) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    cef_request_context_t *context = host->get_request_context(host);
    RELEASE(host);
    Json *json = json_of(bytes, size);
    Fetching *f = json && context && !context->is_global(context) ? calloc(1, sizeof *f) : NULL;
    if (f) {
        char *address = json_text(json, "url");
        cef_string_t url = string_of(address, strlen(address));
        cef_request_t *request = cef_request_create();
        request->set_url(request, &url);
        request->set_flags(request, UR_FLAG_DISABLE_CACHE | UR_FLAG_STOP_ON_REDIRECT);
        f->client = (cef_urlrequest_client_t){.base = {sizeof f->client, fetching_kept, fetching_dropped, fetching_is_last, is_alive},
                                              .on_request_complete = all_fetched, .on_download_data = more_fetched};
        atomic_init(&f->references, 1);
        f->slot = page->slot;
        f->id = (uint64_t)json_number(json, "id");
        // It takes the request, the client and the context over.
        cef_urlrequest_t *task = cef_urlrequest_create(request, &f->client, context);
        context = NULL;
        if (task) RELEASE(task);
        cef_string_clear(&url);
        free(address);
    }
    if (context) context->base.base.release(&context->base.base);
    if (json) RELEASE(json);
}

// ---- The icon of a site. Chromium may still have the callback when the page is gone.

typedef struct { cef_download_image_callback_t callback; atomic_int references; uint32_t slot; int number; } IconAsk;
static void CEF_CALLBACK icon_kept(cef_base_ref_counted_t *self) { atomic_fetch_add(&((IconAsk *)self)->references, 1); }
static int CEF_CALLBACK icon_dropped(cef_base_ref_counted_t *self) {
    if (atomic_fetch_sub(&((IconAsk *)self)->references, 1) != 1) return 0;
    free(self);
    return 1;
}
static int CEF_CALLBACK icon_is_last(cef_base_ref_counted_t *self) { return atomic_load(&((IconAsk *)self)->references) == 1; }
static void show_icon(Page *page, cef_image_t *image) {
    int width = 0, height = 0;
    cef_binary_value_t *bitmap = image->get_as_bitmap(image, 1, CEF_COLOR_TYPE_RGBA_8888, CEF_ALPHA_TYPE_PREMULTIPLIED, &width, &height);
    uint8_t pixels[ICON_SIDE * ICON_SIDE * 4];
    if (bitmap && width > 0 && width <= ICON_SIDE && height > 0 && height <= ICON_SIDE) {
        const size_t size = (size_t)width * (size_t)height * 4;
        char *base64 = bitmap->get_data(bitmap, pixels, size, 0) == size ? base64_of(pixels, size) : NULL;
        Text t = {0};
        put(&t, "{\"w\":");
        put_number(&t, width);
        put(&t, ",\"h\":");
        put_number(&t, height);
        put(&t, ",\"rgba\":");
        put_quoted(&t, base64);
        put(&t, "}");
        if (base64) set_json(&news_of(page)->icon, t.text);
        else free(t.text);
        free(base64);
    }
    if (bitmap) RELEASE(bitmap);
}
static void CEF_CALLBACK icon_came(cef_download_image_callback_t *self, const cef_string_t *url, int status, cef_image_t *image) {
    (void)url;
    (void)status;
    const IconAsk *ask = (IconAsk *)self;
    Page *page = page_in(ask->slot);
    if (!image) return;
    if (page && page->icon == ask->number) show_icon(page, image);
    RELEASE(image);
}
// Another page shows from now on, and not every one has an icon. Chromium says nothing of a new start when somebody left
// a page that was still loading, so the client would keep the icon of that one.
void drop_icon(Page *page) {
    page->icon = 0;
    free(page->icon_link);
    page->icon_link = NULL;
    set_json(&news_of(page)->icon, copy_of("{\"w\":0,\"h\":0,\"rgba\":\"\"}"));
}
void fetch_icon(Page *page, cef_string_list_t urls) {
    cef_string_t url = {0};
    char *link = cef_string_list_size(urls) && cef_string_list_value(urls, 0, &url) ? utf8_of(&url) : NULL;
    const bool is_known = link && page->icon_link && !strcmp(link, page->icon_link);
    IconAsk *ask = link && !is_known ? calloc(1, sizeof *ask) : NULL;
    if (ask) {
        free(page->icon_link);
        page->icon_link = link;
        link = NULL;
        ask->callback = (cef_download_image_callback_t){.base = {sizeof ask->callback, icon_kept, icon_dropped, icon_is_last, is_alive}, .on_download_image_finished = icon_came};
        atomic_init(&ask->references, 1);
        ask->slot = page->slot;
        ask->number = page->icon = next_number();
        cef_browser_host_t *host = page->browser->get_host(page->browser);
        host->download_image(host, &url, 1, ICON_SIDE, 0, &ask->callback);
        RELEASE(host);
    }
    free(link);
    cef_string_clear(&url);
}
