// Pages without an address bar. Nobody sees where they are, so they stay where they began, and the client opens what somebody
// clicks. The page of a plugin is as little trusted as any other on the web. Beside that it downloads nothing and asks the
// person nothing, because it looks like a part of the app. mac/page.m has the same rules.
#include "system.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

char *origin_of(const cef_string_t *address) {
    cef_urlparts_t parts = {.size = sizeof parts};
    if (!address || !cef_parse_url(address, &parts)) return NULL;
    char *scheme = utf8_of(&parts.scheme), *host = utf8_of(&parts.host), *port = utf8_of(&parts.port);
    Text t = {0};
    if (host && *host) {
        put(&t, scheme);
        put(&t, "://");
        put(&t, host);
        put(&t, ":");
        put(&t, port && *port ? port : !strcmp(scheme, "https") ? "443" : "80");
        for (char *c = t.text; *c; c++) *c = (char)tolower((unsigned char)*c);
    }
    free(port);
    free(host);
    free(scheme);
    cef_string_t *const all[] = {&parts.spec, &parts.scheme, &parts.username, &parts.password, &parts.host, &parts.port, &parts.origin, &parts.path, &parts.query, &parts.fragment};
    for (size_t i = 0; i < COUNT_OF(all); i++) cef_string_clear(all[i]);
    return t.text;
}
bool is_guest(cef_browser_t *browser) {
    const Page *page = page_of(browser);
    return page && page->home && page->home_kind == AT_ORIGIN;
}
static bool begins_with(const char *address, const char *scheme) {
    while (*scheme && tolower((unsigned char)*address) == *scheme) address++, scheme++;
    return !*scheme;
}
// Apart from the places within it.
static bool is_same_address(const char *home, const char *address) {
    const size_t size = strcspn(home, "#");
    return strcspn(address, "#") == size && !strncmp(home, address, size);
}
static bool may_visit(const Page *page, const cef_string_t *address) {
    char *text = utf8_of(address), *origin = origin_of(address);
    const bool may = page->home_kind == AT_ADDRESS ? is_same_address(page->home, text) : begins_with(text, "about:") || (origin && !strcmp(origin, page->home));
    free(origin);
    free(text);
    return may;
}
// A frame in the page of a plugin can show whatever the web has, and nothing of this computer.
static bool may_frame(const Page *page, const cef_string_t *address) {
    static const char *const inside[] = {"about:", "data:", "blob:", "http:", "https:"};
    char *text = utf8_of(address);
    bool may = page->home_kind == AT_ADDRESS;
    for (size_t i = 0; i < COUNT_OF(inside); i++) may = may || begins_with(text, inside[i]);
    free(text);
    return may;
}
int CEF_CALLBACK before_visit(cef_request_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_request_t *request, int by_person, int is_redirect) {
    (void)self;
    (void)is_redirect;
    Page *page = page_of(browser);
    bool stops = false;
    if (page && page->home) {
        cef_string_userfree_t address = request->get_url(request);
        const bool is_whole_page = frame->is_main(frame);
        stops = is_whole_page ? !may_visit(page, address) : !may_frame(page, address);
        if (stops && is_whole_page && by_person) add_row(&news_of(page)->links, 0, link_json(address, false, 0));
        if (address) cef_string_userfree_free(address);
    }
    RELEASE(request);
    RELEASE(frame);
    RELEASE(browser);
    return stops;
}

// What a page that nobody can leave has no use for: another page, its source, and paper.
void trim_menu(cef_browser_t *browser, cef_menu_model_t *model) {
    static const int useless[] = {MENU_ID_BACK, MENU_ID_FORWARD, MENU_ID_RELOAD, MENU_ID_RELOAD_NOCACHE, MENU_ID_STOPLOAD, MENU_ID_PRINT, MENU_ID_VIEW_SOURCE};
    if (!is_guest(browser)) return;
    for (size_t i = 0; i < COUNT_OF(useless); i++) model->remove(model, useless[i]);
    while (model->get_count(model) && model->get_type_at(model, 0) == MENUITEMTYPE_SEPARATOR) model->remove_at(model, 0);
    for (size_t last; (last = model->get_count(model)) && model->get_type_at(model, last - 1) == MENUITEMTYPE_SEPARATOR;) model->remove_at(model, last - 1);
}
static void CEF_CALLBACK menu_made(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_context_menu_params_t *about, cef_menu_model_t *model) {
    (void)self;
    trim_menu(browser, model);
    RELEASE(model);
    RELEASE(about);
    RELEASE(frame);
    RELEASE(browser);
}
cef_context_menu_handler_t plain_menus = {.base = BASE(cef_context_menu_handler_t), .on_before_context_menu = menu_made};

static int CEF_CALLBACK wants_files(cef_dialog_handler_t *self, cef_browser_t *browser, cef_file_dialog_mode_t mode, const cef_string_t *title, const cef_string_t *path,
                                    cef_string_list_t filters, cef_string_list_t endings, cef_string_list_t names, cef_file_dialog_callback_t *files) {
    (void)self;
    (void)mode;
    (void)title;
    (void)path;
    (void)filters;
    (void)endings;
    (void)names;
    const bool is_refused = is_guest(browser);
    if (is_refused) files->cancel(files);
    RELEASE(files);
    RELEASE(browser);
    return is_refused;
}
cef_dialog_handler_t plain_files = {.base = BASE(cef_dialog_handler_t), .on_file_dialog = wants_files};
