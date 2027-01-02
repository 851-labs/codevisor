// What Chromium would open a window for. The client asks the person instead, and its answer comes back with a number.
#include "asks.h"

#include <ftw.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

enum { MOST_OPEN = 32, MOST_IN_FOLDER = 50000, MOST_IN_HINT = 600, SMALL_MENU_BELOW = GUEST_GRIP_SIZE + 8 };

// What the page says about the place under the pointer, or nothing. The client waits a moment and shows it there.
static void hint(Page *page, const char *text) {
    Text t = {0};
    put_quoted(&t, text);
    set_json(&news_of(page)->hint, t.text);
    page->has_hint = *text;
}
void hide_hint(Page *page) {
    if (page->has_hint) hint(page, "");
}
int CEF_CALLBACK hint_changed(cef_display_handler_t *self, cef_browser_t *browser, cef_string_t *text) {
    (void)self;
    Page *page = page_of(browser);
    size_t length = text && text->str ? text->length : 0;
    if (length > MOST_IN_HINT) length = MOST_IN_HINT;
    // Not half of a letter.
    if (length && (text->str[length - 1] & 0xfc00) == 0xd800) length--;
    const cef_string_t some = {.str = length ? text->str : NULL, .length = length};
    char *utf8 = utf8_of(&some);
    if (page) hint(page, utf8 ? utf8 : "");
    free(utf8);
    RELEASE(browser);
    return 1;
}

static Asked *asked;
static bool is_menu(const Asked *a) { return a->menu || a->small_menu; }

int remember(const Page *page, Asked what) {
    Asked *a = calloc(1, sizeof *a);
    if (!a) return 0;
    *a = what;
    a->next = asked;
    a->page = page;
    a->id = next_number();
    asked = a;
    return a->id;
}
static Asked *take_out(Asked **at) {
    Asked *one = *at;
    if (one) *at = one->next;
    return one;
}
Asked *take(int id) {
    Asked **at = &asked;
    while (*at && (*at)->id != id) at = &(*at)->next;
    return take_out(at);
}
static Asked **print_of(const Page *page) {
    Asked **at = &asked;
    while (*at && !((*at)->page == page && (*at)->print)) at = &(*at)->next;
    return at;
}
bool asks_print(const Page *page) { return *print_of(page); }
Asked *take_print(const Page *page) { return take_out(print_of(page)); }
void let_go(Asked *a) {
    if (a->menu) {
        a->menu->cancel(a->menu);
        RELEASE(a->menu);
    }
    if (a->small_menu) {
        a->small_menu->cancel(a->small_menu);
        RELEASE(a->small_menu);
    }
    if (a->files) {
        a->files->cancel(a->files);
        RELEASE(a->files);
    }
    if (a->print) {
        a->print->cancel(a->print);
        RELEASE(a->print);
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

enum { OPEN_LINK = MENU_ID_USER_FIRST, COPY_LINK, INSPECT };
// The letter after an & would be underlined.
static void put_label(Text *t, char *label) {
    char *to = label;
    for (const char *from = label; *from; from++) if (*from != '&' || from[1] == '&') *to++ = *from == '&' ? *from++ : *from;
    *to = 0;
    put_quoted(t, label);
}
static void put_items(Text *t, cef_menu_model_t *model, bool is_inside);
static void put_item(Text *t, cef_menu_model_t *model, size_t i, bool is_inside) {
    const cef_menu_item_type_t type = model->get_type_at(model, i);
    char *label = take_utf8(model->get_label_at(model, i));
    put(t, "{\"id\":");
    // In a submenu CEF leaves out where the numbers of a page begin.
    put_number(t, model->get_command_id_at(model, i) + (is_inside ? MENU_ID_CUSTOM_FIRST : 0));
    put(t, type == MENUITEMTYPE_SEPARATOR ? ",\"kind\":\"Line\"" : model->is_checked_at(model, i) ? ",\"kind\":\"Checked\"" : ",\"kind\":\"Plain\"");
    put(t, model->is_enabled_at(model, i) ? ",\"enabled\":true" : ",\"enabled\":false");
    put(t, ",\"label\":");
    if (label) put_label(t, label);
    else put(t, "\"\"");
    cef_menu_model_t *inside = type == MENUITEMTYPE_SUBMENU ? model->get_sub_menu_at(model, i) : NULL;
    if (inside) {
        put(t, ",\"items\":");
        put_items(t, inside, true);
        RELEASE(inside);
    }
    put(t, "}");
    free(label);
}
static void put_items(Text *t, cef_menu_model_t *model, bool is_inside) {
    const size_t count = model->get_count(model);
    const char *before = "[";
    for (size_t i = 0; i < count; i++) {
        if (!model->is_visible_at(model, i)) continue;
        put(t, before);
        put_item(t, model, i, is_inside);
        before = ",";
    }
    put(t, *before == '[' ? "[]" : "]");
}
static bool is_web(const cef_string_t *address) {
    char *url = address ? utf8_of(address) : NULL;
    const bool is = url && (!strncmp(url, "https://", 8) || !strncmp(url, "http://", 7));
    free(url);
    return is;
}
static void add_item(cef_menu_model_t *model, size_t at, int command, const char *label) {
    cef_string_t text = string_of(label, strlen(label));
    model->insert_item_at(model, at, command, &text);
    cef_string_clear(&text);
}
static void add_link(cef_menu_model_t *model, cef_context_menu_params_t *about, bool is_guest) {
    cef_string_userfree_t link = about->get_link_url(about);
    size_t at = 0;
    if (is_web(link)) add_item(model, at++, OPEN_LINK, is_guest ? "Open Link" : "Open Link in New Tab");
    if (link && link->length) add_item(model, at++, COPY_LINK, "Copy Link Address");
    if (at && model->get_count(model) > at) model->insert_separator_at(model, at);
    if (link) cef_string_userfree_free(link);
}
static void CEF_CALLBACK menu_made(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_context_menu_params_t *about, cef_menu_model_t *model) {
    (void)self;
    trim_menu(browser, model);
    // It needs a window.
    model->remove(model, MENU_ID_VIEW_SOURCE);
    while (model->get_count(model) && model->get_type_at(model, model->get_count(model) - 1) == MENUITEMTYPE_SEPARATOR) model->remove_at(model, model->get_count(model) - 1);
    add_link(model, about, is_guest(browser));
    const Page *page = page_of(browser);
    if (page && !page->is_tools && !is_guest(browser)) {
        if (model->get_count(model)) model->add_separator(model);
        add_item(model, model->get_count(model), INSPECT, "Inspect");
    }
    RELEASE(model);
    RELEASE(about);
    RELEASE(frame);
    RELEASE(browser);
}
static Text menu_at(const Page *page, int id, int x, int y) {
    const Corner corner = corner_of(page);
    Text t = {0};
    put(&t, "{\"id\":");
    put_number(&t, id);
    put(&t, ",\"x\":");
    put_number(&t, (int64_t)lround(x * scale_of(page)) + corner.x);
    put(&t, ",\"y\":");
    put_number(&t, (int64_t)lround(y * scale_of(page)) + corner.y);
    put(&t, ",\"items\":");
    return t;
}
static int CEF_CALLBACK menu_opens(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_context_menu_params_t *about, cef_menu_model_t *model,
                                   cef_run_context_menu_callback_t *callback) {
    (void)self;
    Page *page = page_of(browser);
    const int id = page && model->get_count(model) ? remember(page, (Asked){.menu = callback}) : 0;
    if (id) {
        Text t = menu_at(page, id, about->get_xcoord(about), about->get_ycoord(about));
        put_items(&t, model, false);
        put(&t, "}");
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
// Under the text that somebody selected with a finger, or where they hold it in a field.
static int CEF_CALLBACK small_menu_opens(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, const cef_point_t *at, const cef_size_t *size,
                                         cef_quick_menu_edit_state_flags_t can, cef_run_quick_menu_callback_t *callback) {
    (void)self;
    static const struct { uint32_t flag; int command; const char *label; } all[] = {
        {QM_EDITFLAG_CAN_CUT, MENU_ID_CUT, "Cut"}, {QM_EDITFLAG_CAN_COPY, MENU_ID_COPY, "Copy"}, {QM_EDITFLAG_CAN_PASTE, MENU_ID_PASTE, "Paste"},
    };
    Page *page = page_of(browser);
    const bool has_any = can & (QM_EDITFLAG_CAN_CUT | QM_EDITFLAG_CAN_COPY | QM_EDITFLAG_CAN_PASTE);
    const int id = page && has_any ? remember(page, (Asked){.small_menu = callback}) : 0;
    if (id) {
        Text t = menu_at(page, id, at->x, at->y + size->height + SMALL_MENU_BELOW);
        const char *before = "[";
        for (size_t i = 0; i < COUNT_OF(all); i++) {
            if (!(can & all[i].flag)) continue;
            put(&t, before);
            put(&t, "{\"id\":");
            put_number(&t, all[i].command);
            put(&t, ",\"kind\":\"Plain\",\"enabled\":true,\"label\":");
            put_quoted(&t, all[i].label);
            put(&t, "}");
            before = ",";
        }
        put(&t, "]}");
        set_json(&news_of(page)->menu, t.text);
        grips_changed(page);
    } else RELEASE(callback);
    RELEASE(frame);
    RELEASE(browser);
    return id != 0;
}
// Both the system and the pages get it.
static void copy_text(const cef_string_t *given) {
    char *text = utf8_of(given);
    if (!text) return;
    const Copied about = {.text = (uint32_t)strlen(text)};
    Text all = {0};
    put_bytes(&all, &about, sizeof about);
    put_bytes(&all, text, about.text);
    say(0, SAY_CLIPBOARD, NULL, 0, all.text, all.size);
    give_clipboard(all.text, all.size);
    free(all.text);
    free(text);
}
static int CEF_CALLBACK menu_chosen(cef_context_menu_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_context_menu_params_t *about, int command, cef_event_flags_t held) {
    (void)self;
    (void)held;
    const bool is_link = command == OPEN_LINK || command == COPY_LINK;
    cef_string_userfree_t link = is_link ? about->get_link_url(about) : NULL;
    Page *page = page_of(browser);
    if (command == INSPECT && page) inspect(page, about->get_xcoord(about), about->get_ycoord(about));
    if (link && command == COPY_LINK) copy_text(link);
    else if (link && page) add_row(&news_of(page)->links, 0, link_json(link, true, 0));
    if (link) cef_string_userfree_free(link);
    RELEASE(about);
    RELEASE(frame);
    RELEASE(browser);
    return is_link || command == INSPECT;
}
cef_context_menu_handler_t menus = {
    .base = BASE(cef_context_menu_handler_t), .on_before_context_menu = menu_made, .run_context_menu = menu_opens, .run_quick_menu = small_menu_opens, .on_context_menu_command = menu_chosen,
};
bool menu_takes_keyboard(const Page *page) {
    Asked *a = asked;
    while (a && !(a->page == page && is_menu(a))) a = a->next;
    return a && !a->has_keyboard && (a->has_keyboard = true);
}
bool has_menu(const Page *page) {
    const Asked *a = asked;
    while (a && !(a->page == page && is_menu(a))) a = a->next;
    return a;
}
// The client doesn't say that its menu is gone, and it is once somebody does something in the page.
void drop_menus(const Page *page) {
    for (Asked **at = &asked; *at;) {
        Asked *one = *at;
        if (one->page != page || !is_menu(one)) { at = &one->next; continue; }
        *at = one->next;
        let_go(one);
        grips_changed(page);
    }
}

// Chromium leaves the commands of the small menu to us.
static void edit(const Page *page, int command) {
    cef_frame_t *frame = page->browser->get_focused_frame(page->browser);
    if (!frame) return;
    if (command == MENU_ID_CUT) frame->cut(frame);
    else if (command == MENU_ID_COPY) frame->copy(frame);
    else if (command == MENU_ID_PASTE) frame->paste(frame);
    RELEASE(frame);
}
// `{"id","command"}`
void choose(Page *page, const void *bytes, size_t size) {
    Json *json = json_of(bytes, size);
    if (!json) return;
    Asked *a = take((int)json_number(json, "id"));
    const int command = (int)json_number(json, "command");
    RELEASE(json);
    if (!a) return;
    if (a->menu) {
        const bool is_of_tools = page->is_tools && command >= MENU_ID_CUSTOM_FIRST && command < MENU_ID_USER_FIRST;
        if (is_of_tools) choose_in_tools(page, command - MENU_ID_CUSTOM_FIRST);
        if (is_of_tools) a->menu->cancel(a->menu);
        else a->menu->cont(a->menu, command, EVENTFLAG_NONE);
        RELEASE(a->menu);
        a->menu = NULL;
        touch_page(page);
    }
    if (a->small_menu) {
        edit(page, command);
        grips_changed(page);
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
    const int id = page && !is_guest(browser) ? remember(page, (Asked){.files = callback, .mode = mode}) : 0;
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

// For a whole folder Chromium would open a window of its own, which asks whether it may have so many files, and it ends where
// there can be none. It takes the files in the folder as well, but the page doesn't hear then how the folders are called.
static cef_string_list_t in_folder;
static int add_file(const char *path, const struct stat *is, int kind, struct FTW *where) {
    (void)where;
    if (kind != FTW_F || !S_ISREG(is->st_mode)) return 0;
    cef_string_t one = string_of(path, strlen(path));
    cef_string_list_append(in_folder, &one);
    cef_string_clear(&one);
    return cef_string_list_size(in_folder) >= MOST_IN_FOLDER;
}
static cef_string_list_t files_in(const cef_string_t *folder) {
    char *path = utf8_of(folder);
    in_folder = cef_string_list_alloc();
    if (path) (void)nftw(path, add_file, MOST_OPEN, FTW_PHYS);
    free(path);
    // It takes a single one for the folder itself.
    if (cef_string_list_size(in_folder) == 1) cef_string_list_clear(in_folder);
    return in_folder;
}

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
        cef_string_list_t all = a->mode == FILE_DIALOG_OPEN_FOLDER ? NULL : cef_string_list_alloc();
        for (size_t i = 0; i < count; i++) {
            cef_string_userfree_t one = paths->get_string(paths, i);
            if (one && all) cef_string_list_append(all, one);
            if (one && !all) all = files_in(one);
            if (one) cef_string_userfree_free(one);
        }
        if (!all) all = cef_string_list_alloc();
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
