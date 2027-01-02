// What Chromium tells about its pages.
#include "system.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

// They live as long as the program, so nobody counts.
void CEF_CALLBACK stay(cef_base_ref_counted_t *self) { (void)self; }
int CEF_CALLBACK keep(cef_base_ref_counted_t *self) { (void)self; return 0; }
int CEF_CALLBACK is_alive(cef_base_ref_counted_t *self) { (void)self; return 1; }

static char *quoted(const cef_string_t *s) {
    char *utf8 = utf8_of(s);
    Text t = {0};
    put_quoted(&t, utf8);
    free(utf8);
    return t.text;
}

// ---- What a page shows

static void CEF_CALLBACK title_changed(cef_display_handler_t *self, cef_browser_t *browser, const cef_string_t *title) {
    Page *page = begun_page(browser);
    if (page) set_json(&news_of(page)->title, quoted(title));
    RELEASE(browser);
}
static void CEF_CALLBACK address_changed(cef_display_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, const cef_string_t *address) {
    Page *page = begun_page(browser);
    if (page && frame->is_main(frame)) set_json(&news_of(page)->address, quoted(address));
    RELEASE(frame);
    RELEASE(browser);
}
static void CEF_CALLBACK icon_changed(cef_display_handler_t *self, cef_browser_t *browser, cef_string_list_t urls) {
    Page *page = begun_page(browser);
    if (page) fetch_icon(page, urls);
    RELEASE(browser);
}
cef_display_handler_t display = {.base = BASE(cef_display_handler_t), .on_title_change = title_changed, .on_address_change = address_changed,
                                        .on_favicon_urlchange = icon_changed};

// Chromium writes cookies to the disk only every 30 seconds. Somebody who signed in and then loses power would have to
// do it again.
static void write_cookies(cef_browser_t *browser) {
    cef_browser_host_t *host = browser->get_host(browser);
    cef_request_context_t *context = host->get_request_context(host);
    cef_cookie_manager_t *cookies = context->get_cookie_manager(context, NULL);
    if (cookies) {
        cookies->flush_store(cookies, NULL);
        RELEASE(cookies);
    }
    context->base.base.release(&context->base.base);
    RELEASE(host);
}
static void CEF_CALLBACK loading_changed(cef_load_handler_t *self, cef_browser_t *browser, int is_loading, int can_go_back, int can_go_forward) {
    Page *page = begun_page(browser);
    if (page) {
        if (is_loading) begin_news(page);
        else {
            news_of(page)->finished = true;
            publish_zoom(page);
            write_cookies(browser);
        }
        News *news = news_of(page);
        news->has_history = true;
        news->back = can_go_back;
        news->forward = can_go_forward;
    }
    RELEASE(browser);
}
// It is where it was to go, or couldn't get there.
static void leave_empty(Page *page, const cef_string_t *now) {
    char *address = now ? utf8_of(now) : NULL;
    if (address && strcmp(address, "about:blank")) {
        free(page->goes_to);
        page->goes_to = NULL;
    }
    free(address);
}
static void CEF_CALLBACK loading_failed(cef_load_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_errorcode_t code, const cef_string_t *reason,
                                        const cef_string_t *address) {
    Page *page = page_of(browser);
    if (page && frame->is_main(frame) && code != ERR_ABORTED) {
        leave_empty(page, address);
        if (page->goes_to) page = NULL;
    }
    if (page && frame->is_main(frame) && code != ERR_ABORTED) {
        News *news = news_of(page);
        news->has_error = true;
        news->error = code;
        set_json(&news->address, quoted(address));
    }
    RELEASE(frame);
    RELEASE(browser);
}
// Chromium would go on searching in every page that comes after the one somebody searched. Once such a page is loaded, that
// takes the keyboard from the field that somebody already writes in.
static void end_search(Page *page, cef_browser_t *browser) {
    if (!page->is_searched) return;
    cef_browser_host_t *host = browser->get_host(browser);
    page->is_searched = false;
    news_of(page)->matches = news_of(page)->match_index = -1;
    host->stop_finding(host, 0);
    RELEASE(host);
}
static void CEF_CALLBACK page_changed(cef_load_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, cef_transition_type_t how) {
    Page *page = page_of(browser);
    if (page && frame->is_main(frame)) {
        cef_string_userfree_t now = frame->get_url(frame);
        leave_empty(page, now);
        if (now) cef_string_userfree_free(now);
        drop_icon(page);
        end_search(page, browser);
    }
    RELEASE(frame);
    RELEASE(browser);
}
// Nobody sees the address of a plugin's page, so what the server says instead of it must not look like one.
static void CEF_CALLBACK loading_ended(cef_load_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, int status) {
    if (status >= 400 && frame->is_main(frame) && is_guest(browser)) {
        News *news = news_of(page_of(browser));
        news->has_error = true;
        news->error = status;
    }
    RELEASE(frame);
    RELEASE(browser);
}
static cef_load_handler_t load = {.base = BASE(cef_load_handler_t), .on_loading_state_change = loading_changed, .on_load_start = page_changed, .on_load_end = loading_ended,
                                  .on_load_error = loading_failed};

static void CEF_CALLBACK found(cef_find_handler_t *self, cef_browser_t *browser, int number, int count, const cef_rect_t *place, int index, int is_last) {
    Page *page = page_of(browser);
    if (page && page->is_searched && count >= 0) news_of(page)->matches = count;
    if (page && page->is_searched && index >= 0) news_of(page)->match_index = index;
    RELEASE(browser);
}
static cef_find_handler_t finding = {.base = BASE(cef_find_handler_t), .on_find_result = found};

// ---- Requests

// A proxy asks on a thread of its own, and the pages belong to that of the windows.
typedef struct { int id, port; char *host; cef_auth_callback_t *callback; } Knock;
static bool is_same_host(const char *a, const char *b) {
    for (; *a && tolower((unsigned char)*a) == tolower((unsigned char)*b); a++, b++) {}
    return !*a && !*b;
}
static void answer_proxy(void *context) {
    Knock *k = context;
    Page *page = pages;
    while (page && page->id != k->id) page = page->next;
    Session *s = page ? page->session : NULL;
    if (s && is_same_host(s->host, k->host) && s->port == k->port) {
        // Each page gets one answer. A wrong one would otherwise be asked for again and again.
        page->session = NULL;
        cef_string_t user = string_of(s->user, strlen(s->user)), password = string_of(s->password, strlen(s->password));
        k->callback->cont(k->callback, &user, &password);
        cef_string_clear(&user);
        cef_string_clear(&password);
        free(s->user);
        free(s->password);
        free(s->host);
        free(s);
    } else k->callback->cancel(k->callback);
    RELEASE(k->callback);
    free(k->host);
    free(k);
}
static int CEF_CALLBACK asked_for_password(cef_request_handler_t *self, cef_browser_t *browser, const cef_string_t *origin, int is_proxy, const cef_string_t *host,
                                           int port, const cef_string_t *realm, const cef_string_t *scheme, cef_auth_callback_t *callback) {
    Knock *k = is_proxy ? calloc(1, sizeof *k) : NULL;
    if (k) {
        *k = (Knock){browser->get_identifier(browser), port, utf8_of(host), callback};
        later(answer_proxy, k);
    } else RELEASE(callback);
    RELEASE(browser);
    return k != NULL;
}
char *link_json(const cef_string_t *address, bool is_behind, uint32_t popup) {
    char *url = quoted(address);
    Text t = {0};
    put(&t, "{\"url\":");
    put(&t, url);
    put(&t, is_behind ? ",\"background\":true" : ",\"background\":false");
    if (popup) {
        put(&t, ",\"popup\":");
        put_number(&t, popup);
    }
    put(&t, "}");
    free(url);
    return t.text;
}
static int CEF_CALLBACK opened_from_tab(cef_request_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, const cef_string_t *address,
                                        cef_window_open_disposition_t where, int by_person) {
    const bool is_tab = where == CEF_WOD_NEW_FOREGROUND_TAB || where == CEF_WOD_NEW_BACKGROUND_TAB;
    Page *page = page_of(browser);
    if (is_tab && by_person && page) add_row(&news_of(page)->links, 0, link_json(address, where == CEF_WOD_NEW_BACKGROUND_TAB, 0));
    RELEASE(frame);
    RELEASE(browser);
    return is_tab;
}
// The page is gone, but not its tab. Loading it again starts a new program for it.
static void CEF_CALLBACK renderer_ended(cef_request_handler_t *self, cef_browser_t *browser, cef_termination_status_t how, int code, const cef_string_t *reason) {
    Page *page = page_of(browser);
    if (page) {
        News *news = news_of(page);
        news->has_error = true;
        news->error = CRASHED_ERROR;
    }
    RELEASE(browser);
}
static cef_request_handler_t requests = {.base = BASE(cef_request_handler_t), .get_auth_credentials = asked_for_password, .on_open_urlfrom_tab = opened_from_tab,
                                         .on_before_browse = before_visit, .on_render_process_terminated = renderer_ended};

// ---- Questions

static int ask(cef_browser_t *browser, int kind, const cef_string_t *origin, const cef_string_t *message, const cef_string_t *answer,
               cef_jsdialog_callback_t *callback) {
    Page *page = page_of(browser);
    if (!page) {
        cef_string_t empty = {0};
        callback->cont(callback, 0, &empty);
        RELEASE(callback);
    } else {
        clear_dialog(page);
        page->dialog = callback;
        page->question = (uint32_t)next_number();
        char *texts[] = {quoted(origin), quoted(message), quoted(answer)};
        static const char *const names[] = {",\"origin\":", ",\"message\":", ",\"answer\":"};
        Text t = {0};
        put(&t, "{\"id\":");
        put_number(&t, page->question);
        put(&t, ",\"kind\":");
        put_number(&t, kind);
        for (size_t i = 0; i < COUNT_OF(texts); i++) {
            put(&t, names[i]);
            put(&t, texts[i]);
            free(texts[i]);
        }
        put(&t, "}");
        set_json(&news_of(page)->dialog, t.text);
    }
    RELEASE(browser);
    return 1;
}
static int CEF_CALLBACK page_asks(cef_jsdialog_handler_t *self, cef_browser_t *browser, const cef_string_t *origin, cef_jsdialog_type_t kind, const cef_string_t *message,
                                  const cef_string_t *answer, cef_jsdialog_callback_t *callback, int *is_hidden) {
    if (is_guest(browser)) {
        *is_hidden = 1;
        RELEASE(callback);
        RELEASE(browser);
        return 0;
    }
    return ask(browser, kind, origin, message, answer, callback);
}
static int CEF_CALLBACK page_keeps_hold(cef_jsdialog_handler_t *self, cef_browser_t *browser, const cef_string_t *message, int is_reload,
                                        cef_jsdialog_callback_t *callback) {
    enum { LEAVE = 3, RELOAD = 4 };
    Page *page = page_of(browser);
    if (!page || (page->stage != CLOSING && !is_guest(browser))) return ask(browser, is_reload ? RELOAD : LEAVE, NULL, message, NULL, callback);
    cef_string_t empty = {0};
    callback->cont(callback, 1, &empty);
    RELEASE(callback);
    RELEASE(browser);
    return 1;
}
static void CEF_CALLBACK questions_over(cef_jsdialog_handler_t *self, cef_browser_t *browser) {
    Page *page = page_of(browser);
    if (page && page->dialog) {
        News *news = news_of(page);
        news->has_dismissed = true;
        news->dismissed = page->question;
        clear_dialog(page);
    }
    RELEASE(browser);
}
static cef_jsdialog_handler_t dialogs = {.base = BASE(cef_jsdialog_handler_t), .on_jsdialog = page_asks, .on_before_unload_dialog = page_keeps_hold,
                                         .on_reset_dialog_state = questions_over};

// Nobody is asked what a site may do, and it may nothing but what every page can. Whoever drives the page hears of it, and can
// say so.
static int CEF_CALLBACK wants_permission(cef_permission_handler_t *self, cef_browser_t *browser, uint64_t number, const cef_string_t *origin, uint32_t wanted,
                                         cef_permission_prompt_callback_t *callback) {
    static const struct { uint32_t kind; const char *name; } known[] = {
        {CEF_PERMISSION_TYPE_GEOLOCATION, "location"}, {CEF_PERMISSION_TYPE_NOTIFICATIONS, "notifications"}, {CEF_PERMISSION_TYPE_CAMERA_STREAM, "camera"},
        {CEF_PERMISSION_TYPE_MIC_STREAM, "microphone"}, {CEF_PERMISSION_TYPE_CLIPBOARD, "clipboard"}, {CEF_PERMISSION_TYPE_MIDI_SYSEX, "MIDI devices"},
    };
    callback->cont(callback, CEF_PERMISSION_RESULT_DISMISS);
    RELEASE(callback);
    const Page *page = page_of(browser);
    RELEASE(browser);
    if (!page || !page->is_driven) return 1;
    char *site = quoted(origin);
    Text t = {0};
    put(&t, "{\"method\":\"Codevisor.permissionRequested\",\"params\":{\"origin\":");
    put(&t, site);
    put(&t, ",\"permissions\":[");
    bool is_first = true;
    for (size_t i = 0; i < COUNT_OF(known); i++) {
        if (!(wanted & known[i].kind)) continue;
        wanted &= ~known[i].kind;
        if (!is_first) put(&t, ",");
        put_quoted(&t, known[i].name);
        is_first = false;
    }
    if (wanted || is_first) put(&t, is_first ? "\"another permission\"" : ",\"another permission\"");
    put(&t, "]}}");
    say(page->slot, SAY_HEARD, NULL, 0, t.text, t.size);
    free(t.text);
    free(site);
    return 1;
}
static cef_permission_handler_t permissions = {.base = BASE(cef_permission_handler_t), .on_show_permission_prompt = wants_permission};

// ---- The keyboard. A page would otherwise take it as soon as it is loaded, also from somebody who types an address.

static int CEF_CALLBACK wants_focus(cef_focus_handler_t *self, cef_browser_t *browser, cef_focus_source_t source) {
    RELEASE(browser);
    return source == FOCUS_SOURCE_NAVIGATION;
}
cef_focus_handler_t focus = {.base = BASE(cef_focus_handler_t), .on_set_focus = wants_focus, .on_take_focus = keyboard_left};

// As Chromium counts keys on every system.
enum { KEY_ESCAPE = 0x1B, KEY_F1 = 0x70, KEY_F12 = 0x7B, CHORD = EVENTFLAG_CONTROL_DOWN | EVENTFLAG_ALT_DOWN };
// The app has these even if the page would take them, as in every browser: nobody must be caught in a page.
static bool is_reserved(const cef_key_event_t *key) {
    return (key->modifiers & CHORD) == EVENTFLAG_CONTROL_DOWN && key->windows_key_code && strchr("\tTWN", key->windows_key_code);
}
// What a page leaves over can be a shortcut of the app. Chromium itself has those for text.
static bool is_shortcut(const cef_key_event_t *key) {
    const int code = key->windows_key_code;
    if (code >= KEY_F1 && code <= KEY_F12) return true;
    // AltGr is both, and makes a letter.
    if (!(key->modifiers & CHORD) || (key->modifiers & EVENTFLAG_ALTGR_DOWN)) return false;
    return (key->modifiers & (CHORD | EVENTFLAG_SHIFT_DOWN)) != EVENTFLAG_CONTROL_DOWN || !code || !strchr("ACVXYZ", code);
}
static int CEF_CALLBACK key_before_page(cef_keyboard_handler_t *self, cef_browser_t *browser, const cef_key_event_t *key, cef_event_handle_t event, int *is_shortcut_of_ours) {
    const bool is_taken = is_reserved(key) && key->type != KEYEVENT_CHAR;
    Page *page = is_taken ? page_of(browser) : NULL;
    if (page) hand_over(page, key, event);
    RELEASE(browser);
    return is_taken;
}
// An app is a part of a chat, and Escape leads back to it. A page in a tab keeps that for itself.
static int CEF_CALLBACK key_after_page(cef_keyboard_handler_t *self, cef_browser_t *browser, const cef_key_event_t *key, cef_event_handle_t event) {
    Page *page = page_of(browser);
    const bool leaves = key->windows_key_code == KEY_ESCAPE && page && page->script;
    const bool is_taken = (leaves || is_shortcut(key)) && key->type != KEYEVENT_CHAR;
    if (is_taken && page) hand_over(page, key, event);
    RELEASE(browser);
    return is_taken;
}
static cef_keyboard_handler_t keyboard = {.base = BASE(cef_keyboard_handler_t), .on_pre_key_event = key_before_page, .on_key_event = key_after_page};

// ---- From the beginning to the end of a page

// Chromium has to make a popup itself, or it loses its opener and what it was sent. So the client keeps a slot ready.
static int CEF_CALLBACK before_popup(cef_life_span_handler_t *self, cef_browser_t *browser, cef_frame_t *frame, int number, const cef_string_t *address,
                                     const cef_string_t *name, cef_window_open_disposition_t where, int by_person, const cef_popup_features_t *features,
                                     cef_window_info_t *info, cef_client_t **its_client, cef_browser_settings_t *settings, cef_dictionary_value_t **extra, int *no_script) {
    Page *opener = page_of(browser), *page = NULL;
    if (by_person && opener && opener->home) add_row(&news_of(opener)->links, 0, link_json(address, where == CEF_WOD_NEW_BACKGROUND_TAB, 0));
    else if (by_person && opener && opener->offer && opener->stage == OPEN && !page_in(opener->offer)) page = add_page(opener->offer, &(Place){0});
    if (page) {
        page->opener = opener->slot;
        page->opener_id = opener->id;
        page->popup_id = number;
        page->link = link_json(address, where == CEF_WOD_NEW_BACKGROUND_TAB, page->slot);
        if (!park_page(page)) {
            drop_page(page);
            page = NULL;
        }
    }
    if (page) {
        *info = window_info_of(page);
        adapt(page, settings);
    }
    RELEASE(frame);
    RELEASE(browser);
    return page == NULL;
}
static void CEF_CALLBACK popup_aborted(cef_life_span_handler_t *self, cef_browser_t *browser, int number) {
    const Page *opener = page_of(browser);
    Page *page = pages;
    while (page && !(opener && page->opener == opener->slot && page->popup_id == number && !page->browser)) page = page->next;
    if (page) drop_page(page);
    RELEASE(browser);
}
static void CEF_CALLBACK after_created(cef_life_span_handler_t *self, cef_browser_t *browser) {
    if (!browser->is_popup(browser)) { RELEASE(browser); return; }
    cef_browser_host_t *host = browser->get_host(browser);
    cef_client_t *its_client = host->get_client(host);
    // The tools for developers are a popup too, in a window of their own, if the client doesn't show them itself.
    const bool is_page = its_client == &client;
    if (its_client) RELEASE(its_client);
    const int from = host->get_opener_identifier(host);
    Page *page = is_page ? pages : NULL;
    while (page && !(page->opener && page->opener_id == from && !page->browser)) page = page->next;
    Page *opener = page ? page_in(page->opener) : NULL;
    if (page && opener && opener->stage == OPEN && opener->offer == page->slot) {
        join_page(page, browser);
        page->stage = OPEN;
        add_row(&news_of(opener)->links, 0, page->link);
        page->link = NULL;
    } else if (!page) {
        RELEASE(browser);
    } else {
        drop_page(page);
        host->close_browser(host, 1);
        RELEASE(browser);
    }
    RELEASE(host);
}
static int CEF_CALLBACK closing(cef_life_span_handler_t *self, cef_browser_t *browser) {
    Page *page = page_of(browser);
    const bool waits = page && clear_place(page);
    RELEASE(browser);
    return waits;
}
static void CEF_CALLBACK before_close(cef_life_span_handler_t *self, cef_browser_t *browser) {
    Page *page = page_of(browser);
    if (page) {
        // A popup that the client never took goes with its opener.
        Page *popup = page->offer ? page_in(page->offer) : NULL;
        if (popup && popup->opener == page->slot && popup->browser) close_page(popup, true);
        Page *tools = page->tools ? page_in(page->tools) : NULL;
        if (tools && tools->browser) close_page(tools, true);
        page->stage = CLOSED;
        news_of(page)->closed = true;
        drop_page(page);
    }
    RELEASE(browser);
    end_if_done();
}
static cef_life_span_handler_t life = {.base = BASE(cef_life_span_handler_t), .on_before_popup = before_popup, .on_before_popup_aborted = popup_aborted,
                                       .on_after_created = after_created, .do_close = closing, .on_before_close = before_close};

static cef_display_handler_t *CEF_CALLBACK get_display(cef_client_t *self) { return &display; }
static cef_load_handler_t *CEF_CALLBACK get_load(cef_client_t *self) { return &load; }
static cef_find_handler_t *CEF_CALLBACK get_find(cef_client_t *self) { return &finding; }
static cef_request_handler_t *CEF_CALLBACK get_request(cef_client_t *self) { return &requests; }
static cef_jsdialog_handler_t *CEF_CALLBACK get_dialogs(cef_client_t *self) { return &dialogs; }
static cef_permission_handler_t *CEF_CALLBACK get_permissions(cef_client_t *self) { return &permissions; }
static cef_focus_handler_t *CEF_CALLBACK get_focus(cef_client_t *self) { return &focus; }
static cef_keyboard_handler_t *CEF_CALLBACK get_keyboard(cef_client_t *self) { return &keyboard; }
static cef_life_span_handler_t *CEF_CALLBACK get_life(cef_client_t *self) { return &life; }
static cef_context_menu_handler_t *CEF_CALLBACK get_menus(cef_client_t *self) { return &plain_menus; }
static cef_dialog_handler_t *CEF_CALLBACK get_files(cef_client_t *self) { return &plain_files; }
static cef_download_handler_t *CEF_CALLBACK get_downloads(cef_client_t *self) { return &downloads; }
cef_client_t client = {.base = BASE(cef_client_t), .get_display_handler = get_display, .get_load_handler = get_load, .get_find_handler = get_find,
                       .get_request_handler = get_request, .get_jsdialog_handler = get_dialogs, .get_permission_handler = get_permissions, .get_focus_handler = get_focus,
                       .get_keyboard_handler = get_keyboard, .get_life_span_handler = get_life, .get_download_handler = get_downloads,
                       .get_context_menu_handler = get_menus, .get_dialog_handler = get_files};
