// Files that pages give, in the person's folder for them.
#include "system.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "include/capi/cef_trace_capi.h"

enum { NAME_ROOM = 180, MOST_ALIKE = 10000 };
enum { RUNS, COMPLETE, CANCELED, INTERRUPTED };

void drop_transfers(Page *page) {
    for (Transfer *one; (one = page->transfers);) {
        page->transfers = one->next;
        if (one->callback) RELEASE(one->callback);
        free(one->path);
        free(one);
    }
}
static bool is_same_path(const char *a, const char *b) {
    for (; *a && tolower((unsigned char)*a) == tolower((unsigned char)*b); a++, b++) {}
    return tolower((unsigned char)*a) == tolower((unsigned char)*b);
}
static bool is_promised(const char *path) {
    for (const Page *p = pages; p; p = p->next)
        for (const Transfer *one = p->transfers; one; one = one->next)
            if (one->callback && is_same_path(one->path, path)) return true;
    return false;
}
// What a site calls a file is never a path, nor a hidden file, nor a name that a system can't have.
static void clean_name(const char *given, char out[static NAME_ROOM]) {
    const char *ending = strrchr(given, '.');
    const size_t kept = ending && strlen(ending) < 20 ? strlen(ending) : 0, most = NAME_ROOM - 20 - kept;
    size_t n = 0;
    const size_t body = strlen(given) - kept;
    if (!body) n = (size_t)snprintf(out, NAME_ROOM, "download");
    for (size_t i = 0; i < body && n < most; i++) out[n++] = given[i];
    // Not in the middle of a letter.
    while (body > most && n && ((unsigned char)given[n] & 0xC0) == 0x80) n--;
    memcpy(out + n, kept ? ending : "", kept + 1);
    for (char *c = out; *c; c++) if ((unsigned char)*c < 0x20 || strchr("<>:\"/\\|?*", *c)) *c = '_';
    for (size_t i = strlen(out); i && (out[i - 1] == '.' || out[i - 1] == ' ');) out[--i] = 0;
    if (!*out || *out == '.') snprintf(out, NAME_ROOM, "download");
}
// Chromium suggests a name without a folder. Two downloads at once must not get the same one.
static char *destination(const cef_string_t *suggestion) {
    char name[NAME_ROOM], *given = utf8_of(suggestion), *folder = is_trial ? copy_of(profile) : downloads_folder();
    clean_name(given ? given : "", name);
    const char *dot = strrchr(name, '.'), *ending = dot && dot != name ? dot : name + strlen(name);
    const size_t room = (folder ? strlen(folder) : 0) + NAME_ROOM + 16;
    char *path = folder && *folder ? malloc(room) : NULL, *found = NULL;
    for (int n = 0; path && !found && n < MOST_ALIKE; n++) {
        if (n) snprintf(path, room, "%s%c%.*s (%d)%s", folder, path_separator, (int)(ending - name), name, n, ending);
        else snprintf(path, room, "%s%c%s", folder, path_separator, name);
        if (!is_promised(path) && !is_there(path)) found = path;
    }
    if (!found) free(path);
    free(folder);
    free(given);
    return found;
}
static const char *name_in(const char *path) {
    const char *last = strrchr(path, path_separator);
    return last ? last + 1 : path;
}
static Transfer *transfer_in(Page *page, uint32_t id) {
    Transfer *one = page ? page->transfers : NULL;
    while (one && one->id != id) one = one->next;
    return one;
}
static long long not_below_zero(long long n) { return n > 0 ? n : 0; }

// ---- What whoever drives the page hears of its files

// A name that no other download of any run has.
static void file_key(uint32_t slot, uint32_t id, char out[static 64]) {
    static long long first;
    if (!first) first = (long long)cef_now_from_system_trace_time();
    snprintf(out, 64, "file-%llx-%u-%u", first, slot, id);
}
static void say_event(uint32_t slot, const char *method, Text *params) {
    Text t = {0};
    put(&t, "{\"method\":");
    put_quoted(&t, method);
    put(&t, ",\"params\":{");
    put(&t, params->text);
    put(&t, "}}");
    say(slot, SAY_HEARD, NULL, 0, t.text, t.size);
    free(t.text);
    free(params->text);
    *params = (Text){0};
}
static Text about_file(const char *key) {
    Text t = {0};
    put(&t, "\"guid\":");
    put_quoted(&t, key);
    return t;
}
static void say_progress(uint32_t slot, const char *key, long long received, long long total, const char *state) {
    Text t = about_file(key);
    put(&t, ",\"receivedBytes\":");
    put_number(&t, received);
    put(&t, ",\"totalBytes\":");
    put_number(&t, total);
    put(&t, ",\"state\":");
    put_quoted(&t, state);
    say_event(slot, "Browser.downloadProgress", &t);
}
typedef struct { uint32_t slot; char key[64]; FILE *file; long long size; } Handing;
enum { PIECE = 512 * 1024 };
// One piece at a time, so that the pages go on meanwhile.
static void hand_on(void *context) {
    Handing *h = context;
    char *piece = page_in(h->slot) ? malloc(PIECE) : NULL;
    const size_t size = piece ? fread(piece, 1, PIECE, h->file) : 0;
    if (size) {
        char *data = base64_of(piece, size);
        Text t = about_file(h->key);
        put(&t, ",\"data\":");
        put_quoted(&t, data);
        say_event(h->slot, "Codevisor.downloadData", &t);
        free(data);
        free(piece);
        later(hand_on, h);
        return;
    }
    if (piece) say_progress(h->slot, h->key, h->size, h->size, !ferror(h->file) ? "completed" : "canceled");
    free(piece);
    (void)fclose(h->file);
    free(h);
}
void tell_of_file(Page *page, Transfer *one, cef_download_item_t *item, int state) {
    char key[64];
    file_key(page->slot, one->id, key);
    const long long received = not_below_zero(item->get_received_bytes(item)), total = not_below_zero(item->get_total_bytes(item));
    if (!one->is_announced) {
        char *url = take_utf8(item->get_url(item));
        Text t = about_file(key);
        put(&t, ",\"frameId\":\"\",\"url\":");
        put_quoted(&t, url);
        put(&t, ",\"suggestedFilename\":");
        put_quoted(&t, name_in(one->path));
        say_event(page->slot, "Browser.downloadWillBegin", &t);
        free(url);
        one->is_announced = true;
    }
    Handing *h = state == COMPLETE ? calloc(1, sizeof *h) : NULL;
    if (h && (h->file = open_to_read(one->path))) {
        h->slot = page->slot;
        h->size = received;
        memcpy(h->key, key, sizeof key);
        later(hand_on, h);
        return;
    }
    free(h);
    say_progress(page->slot, key, received, total, state == RUNS ? "inProgress" : "canceled");
}
static int CEF_CALLBACK may_download(cef_download_handler_t *self, cef_browser_t *browser, const cef_string_t *url, const cef_string_t *method) {
    (void)self;
    (void)url;
    (void)method;
    const bool is_ours = page_of(browser) && !is_guest(browser);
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
        cef_string_t path = string_of(one->path, strlen(one->path));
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
    Page *page = page_of(browser);
    Transfer *one = transfer_in(page, item->get_id(item));
    if (one) {
        const int state = item->is_complete(item) ? COMPLETE : item->is_canceled(item) ? CANCELED : item->is_interrupted(item) ? INTERRUPTED : RUNS;
        cef_download_item_callback_t *before = one->callback;
        one->callback = state == RUNS ? callback : NULL;
        if (state == RUNS) callback = NULL;
        if (before) RELEASE(before);
        Text t = {0};
        put(&t, "{\"id\":");
        put_number(&t, one->id);
        put(&t, ",\"name\":");
        put_quoted(&t, name_in(one->path));
        put(&t, ",\"state\":");
        put_number(&t, state);
        put(&t, ",\"received\":");
        put_number(&t, not_below_zero(item->get_received_bytes(item)));
        put(&t, ",\"total\":");
        put_number(&t, not_below_zero(item->get_total_bytes(item)));
        put(&t, "}");
        add_row(&news_of(page)->downloads, one->id, t.text);
        if (page->is_driven) tell_of_file(page, one, item, state);
    }
    if (callback) RELEASE(callback);
    RELEASE(item);
    RELEASE(browser);
}
cef_download_handler_t downloads = {.base = BASE(cef_download_handler_t), .can_download = may_download, .on_before_download = begin_download,
                                    .on_download_updated = download_moved};

void act_on_file(Page *page, int action, const void *text, size_t size) {
    char number[24] = "";
    memcpy(number, text, size < sizeof number ? size : sizeof number - 1);
    Transfer *one = transfer_in(page, (uint32_t)strtoul(number, NULL, 10));
    if (!one) return;
    if (one->callback) {
        if (action == ACTION_CANCEL_FILE) one->callback->cancel(one->callback);
        return;
    }
    if (action == ACTION_OPEN_FILE) open_file(one->path);
    if (action == ACTION_REVEAL_FILE) show_file(one->path);
    if (action != ACTION_CLEAR_FILE) return;
    for (Transfer **at = &page->transfers; *at; at = &(*at)->next) {
        if (*at != one) continue;
        *at = one->next;
        free(one->path);
        free(one);
        return;
    }
}
