#include "page.h"

#include <math.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

enum { MOST_NEWS = 16384, MOST_FETCHED = 4096, ICON_SIDE = 32, PATH_ROOM = 2048 };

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
Page *add_page(uint32_t slot, HWND parent, int width, int height) {
    Page *p = calloc(1, sizeof *p);
    if (!p) return NULL;
    *p = (Page){.next = pages, .slot = slot, .parent = parent, .width = width, .height = height,
                .news = {.matches = -1, .match_index = -1, .zoom = -1}};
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
    char *const texts[] = {n->title, n->address, n->icon, n->dialog, n->activity, n->resize, n->response};
    for (size_t i = 0; i < ARRAYSIZE(texts); i++) free(texts[i]);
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
    put_json(&t, "title", n->title);
    put_json(&t, "address", n->address);
    put_json(&t, "icon", n->icon);
    put_json(&t, "dialog", n->dialog);
    put_json(&t, "activity", n->activity);
    put_json(&t, "resize", n->resize);
    put_json(&t, "response", n->response);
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
    // Its last news has to come first. The client may not have asked for more yet, but nothing follows.
    page->is_waiting = false;
    Text t = page->news.is_new ? written(&page->news) : (Text){0};
    if (t.size) say(page->slot, SAY_UPDATE, NULL, 0, t.text, t.size);
    free(t.text);
    say(page->slot, SAY_GONE, NULL, 0, NULL, 0);
    clear_dialog(page);
    for (Transfer *one; (one = page->transfers);) {
        page->transfers = one->next;
        if (one->callback) RELEASE(one->callback);
        free(one->path);
        free(one);
    }
    if (page->observer) RELEASE(page->observer);
    if (page->browser) RELEASE(page->browser);
    if (page->is_parked && page->parent) DestroyWindow(page->parent);
    clear_news(&page->news, true);
    drop_session(page->session);
    free(page->link);
    free(page);
}
HWND window_of(Page *page) {
    if (!page->browser) return NULL;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    const HWND window = host->get_window_handle(host);
    RELEASE(host);
    return window;
}
static double scale_of(Page *page) { return GetDpiForWindow(page->parent) / 96.0; }

// How much smaller a made-up device is drawn, so that all of it is in the pane.
static double device_scale(Page *page) {
    const double scale = scale_of(page);
    const double wide = page->width / scale / page->device.width, high = page->height / scale / page->device.height;
    return fmin(1, fmin(wide, high));
}
void place_page(Page *page) {
    const HWND window = window_of(page);
    if (!window) return;
    int width = page->width, height = page->height;
    if (page->has_device) {
        const double scale = device_scale(page) * scale_of(page);
        width = (int)lround(page->device.width * scale);
        height = (int)lround(page->device.height * scale);
    }
    SetWindowPos(window, NULL, (page->width - width) / 2, (page->height - height) / 2, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
}
void close_page(Page *page, bool at_once) {
    if (at_once) page->stage = page->browser ? CLOSING : CLOSED;
    if (!page->browser) return;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->close_browser(host, at_once);
    RELEASE(host);
}

// ---- The tools for developers, which the client asks with too

bool send_method(cef_browser_host_t *host, int number, const char *method, const char *params) {
    Text t = {0};
    put(&t, "{\"id\":");
    put_number(&t, number);
    put(&t, ",\"method\":");
    put_quoted(&t, method);
    put(&t, ",\"params\":");
    put(&t, params);
    put(&t, "}");
    const bool is_sent = t.text && host->send_dev_tools_message(host, t.text, t.size);
    free(t.text);
    return is_sent;
}
void take_picture(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    page->picture = next_number();
    if (!page->observer || !send_method(host, page->picture, "Page.captureScreenshot", "{\"format\":\"png\",\"optimizeForSpeed\":true}")) {
        page->picture = 0;
        news_of(page)->picture = PICTURE_FAILED;
    }
    RELEASE(host);
}

typedef struct { uint32_t slot; int number; void *png; size_t size; uint8_t *pixels; Picture about; } Developing;
static void picture_ready(void *context) {
    Developing *d = context;
    Page *page = page_in(d->slot);
    if (page && page->picture == d->number) {
        page->picture = 0;
        if (d->pixels) say(d->slot, SAY_PICTURE, &d->about, sizeof d->about, d->pixels, (size_t)d->about.width * d->about.height * 4);
        news_of(page)->picture = d->pixels ? PICTURE_TAKEN : PICTURE_FAILED;
    }
    free(d->pixels);
    free(d->png);
    free(d);
}
static DWORD WINAPI develop(void *context) {
    Developing *d = context;
    if (d->png) d->pixels = read_png(d->png, d->size, &d->about.width, &d->about.height);
    later(picture_ready, d);
    return 0;
}
static void picture_came(Page *page, const char *json, size_t size) {
    static const char name[] = "\"data\":\"";
    Developing *d = calloc(1, sizeof *d);
    if (!d) return;
    *d = (Developing){.slot = page->slot, .number = page->picture};
    for (size_t i = 0; json && i + sizeof name <= size; i++) {
        if (memcmp(json + i, name, sizeof name - 1)) continue;
        const char *data = json + i + sizeof name - 1, *end = memchr(data, '"', size - (size_t)(data - json));
        if (end) d->png = bytes_of(data, (size_t)(end - data), &d->size);
        break;
    }
    if (!QueueUserWorkItem(develop, d, WT_EXECUTELONGFUNCTION)) picture_ready(d);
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
             d->height, page->has_device ? device_scale(page) : 1, d->ratio, d->is_mobile ? "true" : "false");
    const bool is_sent = page->observer &&
        (page->has_device ? send_method(host, first, "Emulation.setDeviceMetricsOverride", size) : send_method(host, first, "Emulation.clearDeviceMetricsOverride", "{}")) &&
        send_method(host, last, "Emulation.setTouchEmulationEnabled", d->has_touch ? "{\"enabled\":true}" : "{\"enabled\":false}");
    RELEASE(host);
    return is_sent;
}
void set_device(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return;
    page->device = (Device){.width = (uint32_t)json_number(json, "width"), .height = (uint32_t)json_number(json, "height"),
                            .ratio = json_number(json, "ratio"), .is_mobile = json_flag(json, "mobile"), .has_touch = json_flag(json, "touch")};
    page->resize = (Ask){(uint64_t)json_number(json, "id"), next_number(), next_number()};
    RELEASE(json);
    page->has_device = page->device.width && page->device.height;
    if (send_device(page, page->resize.first, page->resize.last)) place_page(page);
    else device_set(page, false);
}

void refresh_device(Page *page) {
    send_device(page, next_number(), next_number());
    place_page(page);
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
    const bool is_inspected = host->has_dev_tools(host) && !json_flag(json, "inspected");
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
static void CEF_CALLBACK answered(cef_dev_tools_message_observer_t *self, cef_browser_t *browser, int number, int is_good, const void *bytes, size_t size) {
    (void)self;
    Page *page = page_of(browser);
    RELEASE(browser);
    if (!page || !number) return;
    if (number == page->picture) picture_came(page, is_good ? bytes : NULL, size);
    if (number == page->check.first) check_answered(page, is_good ? bytes : NULL, size);
    if (number == page->resize.first && !is_good) device_set(page, false);
    if (number == page->resize.last) device_set(page, is_good);
}
cef_dev_tools_message_observer_t observer = {.base = BASE(cef_dev_tools_message_observer_t), .on_dev_tools_method_result = answered};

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
void fetch_icon(Page *page, cef_string_list_t urls) {
    cef_string_t url = {0};
    IconAsk *ask = cef_string_list_size(urls) && cef_string_list_value(urls, 0, &url) ? calloc(1, sizeof *ask) : NULL;
    if (ask) {
        ask->callback = (cef_download_image_callback_t){.base = {sizeof ask->callback, icon_kept, icon_dropped, icon_is_last, is_alive}, .on_download_image_finished = icon_came};
        atomic_init(&ask->references, 1);
        ask->slot = page->slot;
        ask->number = page->icon = next_number();
        cef_browser_host_t *host = page->browser->get_host(page->browser);
        host->download_image(host, &url, 1, ICON_SIDE, 0, &ask->callback);
        RELEASE(host);
    }
    cef_string_clear(&url);
}

// ---- Downloads

static bool is_promised(const WCHAR *path) {
    for (const Page *p = pages; p; p = p->next)
        for (const Transfer *one = p->transfers; one; one = one->next)
            if (one->callback && !_wcsicmp(one->path, path)) return true;
    return false;
}
// Chromium suggests a name without a folder. Two downloads at once must not get the same one.
static WCHAR *destination(const cef_string_t *suggestion) {
    WCHAR name[MAX_PATH / 2] = L"", folder[PATH_ROOM], *known = NULL;
    if (suggestion && suggestion->length) wcsncpy_s(name, ARRAYSIZE(name), (const WCHAR *)suggestion->str, _TRUNCATE);
    PathCleanupSpec(NULL, name);
    if (!*name || *name == L'.') {
        WCHAR rest[ARRAYSIZE(name)];
        wcscpy_s(rest, ARRAYSIZE(rest), name);
        swprintf_s(name, ARRAYSIZE(name), L"download%.*ls", (int)ARRAYSIZE(name) - 10, rest);
    }
    if (is_trial) wcscpy_s(folder, PATH_ROOM, profile);
    else if (SUCCEEDED(SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_CREATE, NULL, &known))) wcscpy_s(folder, PATH_ROOM, known);
    else return NULL;
    CoTaskMemFree(known);
    const WCHAR *ending = PathFindExtensionW(name);
    WCHAR *path = calloc(PATH_ROOM, sizeof *path);
    for (int n = 0; path && n < 10000; n++) {
        if (n) swprintf_s(path, PATH_ROOM, L"%ls\\%.*ls (%d)%ls", folder, (int)(ending - name), name, n, ending);
        else swprintf_s(path, PATH_ROOM, L"%ls\\%ls", folder, name);
        if (!is_promised(path) && GetFileAttributesW(path) == INVALID_FILE_ATTRIBUTES) return path;
    }
    free(path);
    return NULL;
}
static Transfer *transfer_in(Page *page, uint32_t id) {
    Transfer *one = page ? page->transfers : NULL;
    while (one && one->id != id) one = one->next;
    return one;
}
static int CEF_CALLBACK may_download(cef_download_handler_t *self, cef_browser_t *browser, const cef_string_t *url, const cef_string_t *method) {
    (void)self;
    (void)url;
    (void)method;
    const bool is_ours = page_of(browser) != NULL;
    RELEASE(browser);
    return is_ours;
}
static int CEF_CALLBACK begin_download(cef_download_handler_t *self, cef_browser_t *browser, cef_download_item_t *item, const cef_string_t *name,
                                       cef_before_download_callback_t *callback) {
    (void)self;
    Page *page = page_of(browser);
    Transfer *one = page ? calloc(1, sizeof *one) : NULL;
    if (one && (one->path = destination(name))) {
        one->id = item->get_id(item);
        one->next = page->transfers;
        page->transfers = one;
        cef_string_t path = {0};
        cef_string_from_wide(one->path, wcslen(one->path), &path);
        callback->cont(callback, &path, 0);
        cef_string_clear(&path);
    } else free(one);
    RELEASE(callback);
    RELEASE(item);
    RELEASE(browser);
    return 1;
}
static void CEF_CALLBACK download_moved(cef_download_handler_t *self, cef_browser_t *browser, cef_download_item_t *item, cef_download_item_callback_t *callback) {
    (void)self;
    enum { RUNS, COMPLETE, CANCELED, INTERRUPTED };
    Page *page = page_of(browser);
    Transfer *one = transfer_in(page, item->get_id(item));
    if (one) {
        const int state = item->is_complete(item) ? COMPLETE : item->is_canceled(item) ? CANCELED : item->is_interrupted(item) ? INTERRUPTED : RUNS;
        cef_download_item_callback_t *before = one->callback;
        one->callback = state == RUNS ? callback : NULL;
        if (state == RUNS) callback = NULL;
        if (before) RELEASE(before);
        cef_string_t leaf = {0};
        const WCHAR *name = PathFindFileNameW(one->path);
        cef_string_from_wide(name, wcslen(name), &leaf);
        char *utf8 = utf8_of(&leaf);
        Text t = {0};
        put(&t, "{\"id\":");
        put_number(&t, one->id);
        put(&t, ",\"name\":");
        put_quoted(&t, utf8);
        put(&t, ",\"state\":");
        put_number(&t, state);
        put(&t, ",\"received\":");
        put_number(&t, max(0, item->get_received_bytes(item)));
        put(&t, ",\"total\":");
        put_number(&t, max(0, item->get_total_bytes(item)));
        put(&t, "}");
        add_row(&news_of(page)->downloads, one->id, t.text);
        free(utf8);
        cef_string_clear(&leaf);
    }
    if (callback) RELEASE(callback);
    RELEASE(item);
    RELEASE(browser);
}
cef_download_handler_t downloads = {.base = BASE(cef_download_handler_t), .can_download = may_download, .on_before_download = begin_download,
                                    .on_download_updated = download_moved};

static void reveal(const WCHAR *path) {
    PIDLIST_ABSOLUTE item = NULL;
    if (FAILED(SHParseDisplayName(path, NULL, &item, 0, NULL))) return;
    SHOpenFolderAndSelectItems(item, 0, NULL, 0);
    CoTaskMemFree((void *)item);
}
void act_on_file(Page *page, int action, const void *text, size_t size) {
    char number[24] = "";
    memcpy(number, text, min(size, sizeof number - 1));
    Transfer *one = transfer_in(page, (uint32_t)strtoul(number, NULL, 10));
    if (!one) return;
    if (one->callback) {
        if (action == ACTION_CANCEL_FILE) one->callback->cancel(one->callback);
        return;
    }
    if (action == ACTION_OPEN_FILE) ShellExecuteW(NULL, NULL, one->path, NULL, NULL, SW_SHOWNORMAL);
    if (action == ACTION_REVEAL_FILE) reveal(one->path);
    if (action != ACTION_CLEAR_FILE) return;
    for (Transfer **at = &page->transfers; *at; at = &(*at)->next) {
        if (*at != one) continue;
        *at = one->next;
        free(one->path);
        free(one);
        return;
    }
}
