// What the client wants, and the way of each page to its machine.
#include "system.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { PATH_ROOM = 4096, LONGEST_END_MS = 9000, NO_PROXY_ERROR = -130, NOT_OPENED_ERROR = -2 };

char cache[PATH_ROOM];
static bool is_ending;

// ---- One context of Chromium for each machine, whose pages go through its proxy, and one for each plugin

struct Route {
    struct Route *next;
    // Without a server the pages go straight to where the client found them, as those of a plugin and documents.
    char *name, *server;
    cef_request_context_t *context;
    bool is_ready;
};
static Route *routes;

static bool prefer(cef_request_context_t *context, const char *name, const char *json) {
    cef_string_t key = string_of(name, strlen(name)), text = string_of(json, strlen(json)), error = {0};
    cef_value_t *value = cef_parse_json(&text, JSON_PARSER_RFC);
    const bool is_set = value && context->base.set_preference(&context->base, &key, value, &error);
    cef_string_clear(&error);
    cef_string_clear(&text);
    cef_string_clear(&key);
    return is_set;
}
static void fail_page(Page *page, int error) {
    News *news = news_of(page);
    news->has_error = true;
    news->error = error;
    send_news();
    drop_page(page);
}
void create_page(Page *page, cef_request_context_t *context) {
    const cef_window_info_t info = window_info_of(page);
    cef_browser_settings_t settings = {.size = sizeof settings};
    adapt(page, &settings);
    static const char empty[] = "about:blank";
    if (page->script) page->goes_to = copy_of(page->link);
    cef_string_t address = page->script ? string_of(empty, sizeof empty - 1) : string_of(page->link, strlen(page->link));
    if (context) context->base.base.add_ref(&context->base.base);
    cef_browser_t *browser = cef_browser_host_create_browser_sync(&info, &client, &address, &settings, NULL, context);
    cef_string_clear(&address);
    free(page->link);
    page->link = NULL;
    if (!browser) {
        fail_page(page, NOT_OPENED_ERROR);
        return;
    }
    join_page(page, browser);
    // The client closed it while Chromium began with it.
    if (page->stage == CLOSED) close_page(page, true);
    else page->stage = OPEN;
    place_page(page);
}
static void obey(void *context);
struct Order { Order *next; Head about; uint8_t *bytes; };
// Everything that the page was told while it waited for its way comes after.
static void begin_page(Page *page, cef_request_context_t *context) {
    Order *order = page->kept;
    page->kept = NULL;
    create_page(page, context);
    for (Order *next; order; order = next) {
        next = order->next;
        obey(order);
    }
}
static Page *page_waiting_for(const Route *route) {
    Page *p = pages;
    while (p && p->route != route) p = p->next;
    return p;
}
static bool set_proxy(cef_request_context_t *context, const char *server) {
    Text t = {0};
    put(&t, "{\"mode\":\"fixed_servers\",\"bypass_list\":\"<-loopback>\",\"server\":");
    put_quoted(&t, server);
    put(&t, "}");
    const bool is_set = prefer(context, "proxy", t.text) && prefer(context, "webrtc.ip_handling_policy", "\"disable_non_proxied_udp\"");
    free(t.text);
    return is_set;
}
static void route_ready(void *context) {
    cef_request_context_t *ready = context;
    Route *route = routes;
    for (; route; route = route->next) {
        ready->base.base.add_ref(&ready->base.base);
        if (route->context->is_same(route->context, ready)) break;
    }
    if (route) {
        serve_file_on(ready);
        // Nothing is opened before it is in place: a page must never go around the proxy of its machine.
        route->is_ready = !route->server || set_proxy(ready, route->server);
        for (Page *page; (page = page_waiting_for(route));) {
            page->route = NULL;
            if (route->is_ready) begin_page(page, ready);
            else fail_page(page, NO_PROXY_ERROR);
        }
    }
    ready->base.base.release(&ready->base.base);
}
static void CEF_CALLBACK context_ready(cef_request_context_handler_t *self, cef_request_context_t *context) {
    (void)self;
    // This can come before the function that makes the context is back.
    later(route_ready, context);
}
static cef_request_context_handler_t context_handler = {.base = BASE(cef_request_context_handler_t), .on_request_context_initialized = context_ready};

// How many letters name the folder of a machine or a plugin. Windows gives a whole path 260, and what pages keep lies up to 140 deeper.
// Chromium says nothing when it has no room, and then forgets it all.
#ifdef _WIN32
enum { FOLDER_LETTERS = 16 };
#else
enum { FOLDER_LETTERS = DIGEST_LETTERS - 1 };
#endif
// The name of a machine or a plugin never becomes a part of a path.
static bool folder_of(const char *name, char out[static PATH_ROOM]) {
    char digest[DIGEST_LETTERS];
    digest_of(name, strlen(name), digest);
    const int size = snprintf(out, PATH_ROOM, "%s%c%.*s", cache, path_separator, FOLDER_LETTERS, digest);
    return size > 0 && size < PATH_ROOM && make_folder(out);
}
static bool leads_to(const Route *route, const char *name, const char *server) {
    return !strcmp(route->name, name) && !route->server == !server && (!server || !strcmp(route->server, server));
}
// Without a name it is for documents and apps, and remembers nothing.
static Route *route_to(const char *name, const char *server) {
    Route *route = routes;
    while (route && !leads_to(route, name, server)) route = route->next;
    char folder[PATH_ROOM] = "";
    if (route || (*name && !folder_of(name, folder)) || !(route = calloc(1, sizeof *route))) return route;
    cef_request_context_settings_t settings = {.size = sizeof settings, .persist_session_cookies = server != NULL, .cache_path = string_of(folder, strlen(folder))};
    *route = (Route){.next = routes, .name = copy_of(name), .server = server ? copy_of(server) : NULL};
    routes = route;
    route->context = cef_request_context_create_context(&settings, &context_handler);
    cef_string_clear(&settings.cache_path);
    return route->context ? route : NULL;
}
// `{"document":true}`, `{"guest"}` for a plugin, `{"app":true,"script"}` for what a tool showed, or `{"machine","endpoint","username","password"}` for a tab of the browser.
static Route *begin_session(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return NULL;
    if (json_flag(json, "document")) {
        RELEASE(json);
        page->home = copy_of(page->link);
        return route_to("", NULL);
    }
    if (json_flag(json, "file")) {
        cef_string_t address = string_of(page->link, strlen(page->link));
        page->home = origin_of(&address);
        page->home_kind = AT_ORIGIN;
        cef_string_clear(&address);
        char *host = json_text(json, "host"), *root = json_text(json, "root");
        if (host && root) remember_file_host(host, root);
        Route *route = host && page->home ? route_to(host, NULL) : NULL;
        free(root);
        free(host);
        RELEASE(json);
        return route;
    }
    Route *route = NULL;
    const bool is_app = json_flag(json, "app");
    char *guest = json_text(json, "guest");
    if (is_app || (guest && *guest)) {
        cef_string_t address = string_of(page->link, strlen(page->link));
        page->home = origin_of(&address);
        page->home_kind = AT_ORIGIN;
        cef_string_clear(&address);
        if (is_app) page->script = json_text(json, "script");
        if (page->home) route = route_to(is_app ? "" : guest, NULL);
        free(guest);
        RELEASE(json);
        return route;
    }
    free(guest);
    char *machine = json_text(json, "machine"), *endpoint = json_text(json, "endpoint");
    cef_string_t address = string_of(endpoint, strlen(endpoint));
    cef_urlparts_t parts = {.size = sizeof parts};
    if (*machine && cef_parse_url(&address, &parts)) {
        char *scheme = utf8_of(&parts.scheme), *host = utf8_of(&parts.host), *port = utf8_of(&parts.port), server[512];
        const bool is_secure = !strcmp(scheme, "https");
        const int number = *port ? atoi(port) : is_secure ? 443 : 80;
        if (*host && (is_secure || !strcmp(scheme, "http")) && snprintf(server, sizeof server, "%s://%s:%d", scheme, host, number) < (int)sizeof server &&
            (page->session = calloc(1, sizeof *page->session))) {
            *page->session = (Session){.user = json_text(json, "username"), .password = json_text(json, "password"), .host = copy_of(host), .port = number};
            route = route_to(machine, server);
        }
        free(port);
        free(host);
        free(scheme);
    }
    cef_string_t *const all[] = {&parts.spec, &parts.scheme, &parts.username, &parts.password, &parts.host, &parts.port, &parts.origin, &parts.path, &parts.query, &parts.fragment};
    for (size_t i = 0; i < COUNT_OF(all); i++) cef_string_clear(all[i]);
    cef_string_clear(&address);
    free(endpoint);
    free(machine);
    RELEASE(json);
    return route;
}

// ---- What the client wants

static void drop_order(Order *order) {
    free(order->bytes);
    free(order);
}
void drop_orders(Order *first) {
    for (Order *next; first; first = next) {
        next = first->next;
        drop_order(first);
    }
}
static void keep_order(Page *page, Order *order) {
    Order **at = &page->kept;
    while (*at) at = &(*at)->next;
    order->next = NULL;
    *at = order;
}
static char *text_of(const void *bytes, size_t size) {
    char *text = calloc(1, size + 1);
    if (text && size) memcpy(text, bytes, size);
    return text;
}
static void open_page(const Order *order) {
    Opening opening;
    if (order->about.size < sizeof opening) return;
    memcpy(&opening, order->bytes, sizeof opening);
    const size_t rest = order->about.size - sizeof opening;
    if (opening.address_size > rest) return;
    const uint8_t *address = order->bytes + sizeof opening;
    Page *page = add_page(order->about.slot, &opening.place);
    if (!page) return;
    page->link = text_of(address, opening.address_size);
    if (rest == opening.address_size) { create_page(page, NULL); return; }
    Route *route = begin_session(page, address + opening.address_size, rest - opening.address_size);
    if (!route) fail_page(page, NO_PROXY_ERROR);
    else if (route->is_ready) create_page(page, route->context);
    else page->route = route;
}
static void adopt_page(uint32_t slot, const Place *place) {
    Page *page = page_in(slot);
    if (!page || !page->opener || !page->browser) {
        static const char gone[] = "{\"closed\":true}";
        say(slot, SAY_UPDATE, NULL, 0, gone, sizeof gone - 1);
        say(slot, SAY_GONE, NULL, 0, NULL, 0);
        return;
    }
    Page *opener = page_in(page->opener);
    if (opener && opener->offer == slot) opener->offer = 0;
    page->opener = 0;
    move_page(page, place);
    page->is_parked = false;
    place_page(page);
}
static void visit(Page *page, const Order *order) {
    cef_frame_t *frame = page->browser->get_main_frame(page->browser);
    if (!frame) return;
    cef_string_t address = string_of((const char *)order->bytes, order->about.size);
    frame->load_url(frame, &address);
    cef_string_clear(&address);
    RELEASE(frame);
}
static void run_script(Page *page, const Order *order) {
    cef_frame_t *frame = page->browser->get_main_frame(page->browser);
    if (!frame) return;
    cef_string_t script = string_of((const char *)order->bytes, order->about.size), address = {0};
    frame->execute_java_script(frame, &script, &address, 0);
    cef_string_clear(&script);
    RELEASE(frame);
}
static void evaluate_script(Page *page, const Order *order) {
    char *script = text_of(order->bytes, order->about.size);
    evaluate(page, script);
    free(script);
}
static void search(Page *page, const Order *order) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    const int action = order->about.kind;
    page->is_searched = action != ACTION_END_FIND;
    if (!page->is_searched) host->stop_finding(host, 1);
    else {
        cef_string_t text = string_of((const char *)order->bytes, order->about.size);
        host->find(host, &text, action != ACTION_FIND_BEFORE, 0, action != ACTION_FIND);
        cef_string_clear(&text);
    }
    RELEASE(host);
}
static void zoom(Page *page, int action) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->zoom(host, action == ACTION_ZOOM_IN ? CEF_ZOOM_COMMAND_IN : action == ACTION_ZOOM_OUT ? CEF_ZOOM_COMMAND_OUT : CEF_ZOOM_COMMAND_RESET);
    RELEASE(host);
    // All pages of a site have the same.
    for (Page *p = pages; p; p = p->next) if (p->browser) publish_zoom(p);
}
static void set_state(Page *page, bool is_frozen) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    send_method(host, next_number(), "Page.setWebLifecycleState", is_frozen ? "{\"state\":\"frozen\"}" : "{\"state\":\"active\"}");
    RELEASE(host);
}
// What an agent does in the page. `bytes` are the parameters, text or the name of a domain.
static void drive(Page *page, int action, const char *bytes, size_t size) {
    char *given = text_of(bytes, size), name[64];
    Text params = {0};
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    if (action == ACTION_INSERT) {
        put(&params, "{\"text\":");
        put_quoted(&params, given);
        put(&params, "}");
    } else put(&params, action == ACTION_MOUSE ? given : "{}");
    snprintf(name, sizeof name, "%s.enable", given);
    send_method(host, next_number(), action == ACTION_MOUSE ? "Input.dispatchMouseEvent" : action == ACTION_INSERT ? "Input.insertText" : name, params.text);
    RELEASE(host);
    free(params.text);
    free(given);
}
static void give_focus(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->set_focus(host, 1);
    RELEASE(host);
}
static void resize_page(Page *page, const Place *place) {
    page->place = *place;
    if (!page->browser) return;
    place_page(page);
    touch_page(page);
}

static void end_all(void) {
    if (is_ending) return;
    is_ending = true;
    for (Page *p = pages, *next; p; p = next) {
        next = p->next;
        if (p->browser) close_page(p, true);
        else if (!p->opener) drop_page(p);
    }
    // A page that doesn't let go, or a Chromium that gets stuck on its way out, must not keep the profile from the next
    // browser.
    end_within(LONGEST_END_MS);
    end_if_done();
}
void end_if_done(void) {
    const Page *p = pages;
    while (p && !p->browser) p = p->next;
    if (is_ending && !p && end_here()) cef_quit_message_loop();
}

static void act(Page *page, const Order *order) {
    cef_browser_t *b = page->browser;
    const void *bytes = order->bytes;
    const size_t size = order->about.size;
    switch (order->about.kind) {
    case ACTION_VISIT: visit(page, order); break;
    case ACTION_RUN: run_script(page, order); break;
    case ACTION_EVALUATE: evaluate_script(page, order); break;
    case ACTION_BACK: b->go_back(b); break;
    case ACTION_FORWARD: b->go_forward(b); break;
    case ACTION_RELOAD: b->reload(b); break;
    case ACTION_LOAD_ANEW: b->reload_ignore_cache(b); break;
    case ACTION_STOP: b->stop_load(b); break;
    case ACTION_FOCUS: give_focus(page); break;
    case ACTION_CLOSE: close_page(page, true); break;
    case ACTION_ASK_CLOSE: close_page(page, false); break;
    case ACTION_END_FIND: case ACTION_FIND: case ACTION_FIND_NEXT: case ACTION_FIND_BEFORE: search(page, order); break;
    case ACTION_ZOOM_IN: case ACTION_ZOOM_OUT: case ACTION_ZOOM_RESET: zoom(page, order->about.kind); break;
    case ACTION_ANSWER: answer_dialog(page, bytes, size); break;
    case ACTION_CANCEL_FILE: case ACTION_OPEN_FILE: case ACTION_REVEAL_FILE: case ACTION_CLEAR_FILE: act_on_file(page, order->about.kind, bytes, size); break;
    case ACTION_TOOLS: turn_tools(page); break;
    case ACTION_CHECK: check_page(page, bytes, size); break;
    case ACTION_FREEZE: case ACTION_THAW: set_state(page, order->about.kind == ACTION_FREEZE); break;
    case ACTION_DEVICE: set_device(page, bytes, size); break;
    case ACTION_FETCH: fetch_page(page, bytes, size); break;
    case ACTION_MOUSE: case ACTION_INSERT: case ACTION_ENABLE: drive(page, order->about.kind, bytes, size); break;
    case ASK_TOUCHED: touch_page(page); break;
    default: obey_here(page, order->about.kind, order->bytes, size); break;
    }
}
static void obey(void *context) {
    Order *order = context;
    const uint32_t slot = order->about.slot;
    Page *page = page_in(slot);
    Place place = {0};
    if (order->about.size >= sizeof place) memcpy(&place, order->bytes, sizeof place);
    if (is_ending && order->about.kind != ASK_MORE) { drop_order(order); return; }
    switch (order->about.kind) {
    case ASK_OPEN: open_page(order); break;
    case ASK_ADOPT: adopt_page(slot, &place); break;
    case ASK_END: end_all(); break;
    case ASK_DARK: dress_pages(order->about.size && *order->bytes); break;
    case ASK_SIZE: if (page) resize_page(page, &place); break;
    case ASK_MORE:
        if (page) page->is_waiting = false;
        send_news();
        break;
    case ACTION_OFFER:
        if (page) {
            char *number = text_of(order->bytes, order->about.size);
            page->offer = (uint32_t)strtoul(number, NULL, 10);
            free(number);
        }
        break;
    default:
        if (page && page->browser) act(page, order);
        // Chromium hasn't begun with it. It ends as soon as it has.
        else if (page && order->about.kind == ACTION_CLOSE) page->route ? drop_page(page) : (void)(page->stage = CLOSED);
        else if (page && page->route) { keep_order(page, order); return; }
    }
    drop_order(order);
}
static void end_alone(void *unused) { (void)unused; end_all(); }
void client_gone(void) { later(end_alone, NULL); }
void take_order(Head about, uint8_t *bytes) {
    Order *order = malloc(sizeof *order);
    if (!order) { free(bytes); return; }
    *order = (Order){.about = about, .bytes = bytes};
    later(obey, order);
}
void drop_routes(void) {
    for (Route *route; (route = routes);) {
        routes = route->next;
        if (route->context) route->context->base.base.release(&route->context->base.base);
        free(route->name);
        free(route->server);
        free(route);
    }
}
