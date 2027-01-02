// What Chromium would open a window for. The client asks the person instead, and its answer comes back with a number.
#include "linux.h"

#include <stdlib.h>
#include <string.h>

typedef struct Asked {
    struct Asked *next;
    const Page *page;
    int id;
    // One of the two.
    cef_run_context_menu_callback_t *menu;
    cef_file_dialog_callback_t *files;
} Asked;
static Asked *asked;

static int remember(const Page *page, cef_run_context_menu_callback_t *menu, cef_file_dialog_callback_t *files) {
    Asked *a = calloc(1, sizeof *a);
    if (!a) return 0;
    *a = (Asked){asked, page, next_number(), menu, files};
    asked = a;
    return a->id;
}
static Asked *take(int id) {
    for (Asked **at = &asked; *at; at = &(*at)->next) {
        if ((*at)->id != id) continue;
        Asked *one = *at;
        *at = one->next;
        return one;
    }
    return NULL;
}
static void let_go(Asked *a) {
    if (a->menu) {
        a->menu->cancel(a->menu);
        RELEASE(a->menu);
    }
    if (a->files) {
        a->files->cancel(a->files);
        RELEASE(a->files);
    }
    free(a);
}
void drop_asks(const Page *page) {
    for (Asked **at = &asked; *at;) {
        Asked *one = *at;
        if (one->page != page) { at = &one->next; continue; }
        *at = one->next;
        let_go(one);
    }
}

// ---- The menu of the page

enum { ITEM_PLAIN, ITEM_LINE, ITEM_CHECKED };
// The letter after an & would be underlined.
static void put_label(Text *t, char *label) {
    char *to = label;
    for (const char *from = label; *from; from++) if (*from != '&' || from[1] == '&') *to++ = *from == '&' ? *from++ : *from;
    *to = 0;
    put_quoted(t, label);
}
static void put_item(Text *t, cef_menu_model_t *model, size_t i) {
    const cef_menu_item_type_t type = model->get_type_at(model, i);
    char *label = take_utf8(model->get_label_at(model, i));
    put(t, "{\"id\":");
    put_number(t, model->get_command_id_at(model, i));
    put(t, ",\"kind\":");
    put_number(t, type == MENUITEMTYPE_SEPARATOR ? ITEM_LINE : model->is_checked_at(model, i) ? ITEM_CHECKED : ITEM_PLAIN);
    put(t, model->is_enabled_at(model, i) ? ",\"enabled\":true" : ",\"enabled\":false");
    put(t, ",\"label\":");
    if (label) put_label(t, label);
    else put(t, "\"\"");
    put(t, "}");
    free(label);
}
static void CEF_CALLBACK menu_made(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_context_menu_params_t *about, cef_menu_model_t *model) {
    (void)self;
    // Neither works without a window.
    model->remove(model, MENU_ID_PRINT);
    model->remove(model, MENU_ID_VIEW_SOURCE);
    while (model->get_count(model) && model->get_type_at(model, model->get_count(model) - 1) == MENUITEMTYPE_SEPARATOR) model->remove_at(model, model->get_count(model) - 1);
    RELEASE(model);
    RELEASE(about);
    RELEASE(frame);
    RELEASE(browser);
}
static int CEF_CALLBACK menu_opens(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_context_menu_params_t *about, cef_menu_model_t *model,
                                   cef_run_context_menu_callback_t *callback) {
    (void)self;
    Page *page = page_of(browser);
    const size_t count = model->get_count(model);
    const int id = page && count ? remember(page, callback, NULL) : 0;
    if (id) {
        Text t = {0};
        put(&t, "{\"id\":");
        put_number(&t, id);
        put(&t, ",\"items\":[");
        bool any = false;
        for (size_t i = 0; i < count; i++) {
            if (!model->is_visible_at(model, i)) continue;
            if (any) put(&t, ",");
            put_item(&t, model, i);
            any = true;
        }
        put(&t, "]}");
        set_json(&news_of(page)->menu, t.text);
    } else {
        callback->cancel(callback);
        RELEASE(callback);
    }
    RELEASE(model);
    RELEASE(about);
    RELEASE(frame);
    RELEASE(browser);
    return 1;
}
cef_context_menu_handler_t menus = {.base = BASE(cef_context_menu_handler_t), .on_before_context_menu = menu_made, .run_context_menu = menu_opens};

// `{"id","command"}`, with -1 for none.
void choose(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return;
    Asked *a = take((int)json_number(json, "id"));
    const int command = (int)json_number(json, "command");
    RELEASE(json);
    if (!a) return;
    if (a->menu && command >= 0) {
        a->menu->cont(a->menu, command, EVENTFLAG_NONE);
        RELEASE(a->menu);
        a->menu = NULL;
        touch_page(page);
    }
    let_go(a);
}

// ---- Files

static int CEF_CALLBACK wants_files(cef_dialog_handler_t *self, cef_browser_t *browser, cef_file_dialog_mode_t mode, const cef_string_t *title, const cef_string_t *path,
                                    cef_string_list_t filters, cef_string_list_t endings, cef_string_list_t names, cef_file_dialog_callback_t *callback) {
    (void)self;
    (void)title;
    (void)filters;
    (void)endings;
    (void)names;
    Page *page = page_of(browser);
    const int id = page ? remember(page, NULL, callback) : 0;
    if (id) {
        char *name = path ? utf8_of(path) : NULL;
        Text t = {0};
        put(&t, "{\"id\":");
        put_number(&t, id);
        put(&t, mode == FILE_DIALOG_OPEN_MULTIPLE ? ",\"many\":true" : ",\"many\":false");
        put(&t, mode == FILE_DIALOG_OPEN_FOLDER ? ",\"folder\":true" : ",\"folder\":false");
        put(&t, mode == FILE_DIALOG_SAVE ? ",\"save\":true,\"name\":" : ",\"save\":false,\"name\":");
        put_quoted(&t, name ? name : "");
        put(&t, "}");
        free(name);
        set_json(&news_of(page)->files, t.text);
    } else {
        callback->cancel(callback);
        RELEASE(callback);
    }
    RELEASE(browser);
    return 1;
}
cef_dialog_handler_t choosers = {.base = BASE(cef_dialog_handler_t), .on_file_dialog = wants_files};

// `{"id","paths"}`, with no path if the person wants none.
void choose_files(Page *page, const void *bytes, size_t size) {
    (void)page;
    Json *json = json_of(bytes, size);
    if (!json) return;
    Asked *a = take((int)json_number(json, "id"));
    cef_string_t name = string_of("paths", 5);
    cef_list_value_t *paths = json->get_list(json, &name);
    const size_t count = paths ? paths->get_size(paths) : 0;
    if (a && a->files && count) {
        cef_string_list_t all = cef_string_list_alloc();
        for (size_t i = 0; i < count; i++) {
            cef_string_userfree_t one = paths->get_string(paths, i);
            if (one) cef_string_list_append(all, one);
            if (one) cef_string_userfree_free(one);
        }
        a->files->cont(a->files, all);
        cef_string_list_free(all);
        RELEASE(a->files);
        a->files = NULL;
    }
    if (a) let_go(a);
    if (paths) RELEASE(paths);
    cef_string_clear(&name);
    RELEASE(json);
}
