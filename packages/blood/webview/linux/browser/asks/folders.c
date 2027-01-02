// A whole folder for a page. Once Chromium has one, it asks in a window of its own whether the page may have so many files,
// and ends where there can be none. So it gets the files in it, and then the page doesn't hear how the folders are called.
// folders.js tells the page that, in every frame, since nobody says which one has asked.
#include "asks.h"

#include <ftw.h>
#include <stdlib.h>
#include <string.h>

// ---- In the process of the page

static const char script[] = {
#embed "folders.js"
    , 0};
void hear_folder(cef_frame_t *frame, const cef_string_t *paths) {
    cef_v8_context_t *context = frame->get_v8_context(frame);
    if (!context) return;
    if (context->enter(context)) {
        call_in(context, "text", cef_v8_value_create_string(paths), script);
        context->exit(context);
    }
    RELEASE(context);
}

// ---- In ours

enum { MOST_OPEN = 32, MOST_IN_FOLDER = 50000, PATIENCE_MS = 1000 };
static struct { cef_string_list_t files; Text paths; size_t before; } found;
static int add_file(const char *path, const struct stat *is, int kind, struct FTW *where) {
    (void)where;
    if (kind != FTW_F || !S_ISREG(is->st_mode)) return 0;
    cef_string_t one = string_of(path, strlen(path));
    cef_string_list_append(found.files, &one);
    cef_string_clear(&one);
    put(&found.paths, found.paths.size ? "," : "[");
    put_quoted(&found.paths, path + found.before);
    return cef_string_list_size(found.files) >= MOST_IN_FOLDER;
}
// What begins with the name of the folder itself.
static size_t before_name(char *folder) {
    size_t size = strlen(folder);
    while (size > 1 && folder[size - 1] == '/') folder[--size] = 0;
    const char *last = strrchr(folder, '/');
    return last ? (size_t)(last - folder) + 1 : 0;
}

// The frames that haven't got the names yet. The page may not have the files before that.
typedef struct Giving { struct Giving *next; const Page *page; cef_file_dialog_callback_t *files; cef_string_list_t all; size_t waiting; int id; } Giving;
static Giving *givings;
static void give(Giving **at) {
    Giving *one = *at;
    *at = one->next;
    if (one->page) one->files->cont(one->files, one->all);
    else one->files->cancel(one->files);
    RELEASE(one->files);
    cef_string_list_free(one->all);
    free(one);
}
static Giving **giving_of(int id) {
    Giving **at = &givings;
    while (*at && (*at)->id != id) at = &(*at)->next;
    return at;
}
static void give_anyway(void *context) {
    Giving **at = giving_of((int)(intptr_t)context);
    if (*at) give(at);
}
void folder_heard(int id) {
    Giving **at = giving_of(id);
    if (*at && !--(*at)->waiting) give(at);
}
void drop_folders(const Page *page) {
    for (Giving **at = &givings; *at;) {
        if ((*at)->page != page) { at = &(*at)->next; continue; }
        (*at)->page = NULL;
        give(at);
    }
}
static size_t tell_frames(const Page *page, int id, const char *paths) {
    size_t told = 0;
    cef_string_list_t names = cef_string_list_alloc();
    cef_string_t text = string_of(paths, strlen(paths));
    page->browser->get_frame_identifiers(page->browser, names);
    for (size_t i = 0; i < cef_string_list_size(names); i++) {
        cef_string_t name = {0};
        cef_string_list_value(names, i, &name);
        cef_frame_t *frame = page->browser->get_frame_by_identifier(page->browser, &name);
        cef_string_clear(&name);
        if (!frame) continue;
        cef_process_message_t *message = message_named(PAGE_FOLDER);
        cef_list_value_t *parts = message->get_argument_list(message);
        parts->set_int(parts, 0, id);
        parts->set_string(parts, 1, &text);
        RELEASE(parts);
        frame->send_process_message(frame, PID_RENDERER, message);
        RELEASE(frame);
        told++;
    }
    cef_string_clear(&text);
    cef_string_list_free(names);
    return told;
}
void give_folder(const Page *page, cef_file_dialog_callback_t *files, const cef_string_t *folder) {
    char *path = utf8_of(folder);
    found = (typeof(found)){.files = cef_string_list_alloc(), .before = path ? before_name(path) : 0};
    if (path) (void)nftw(path, add_file, MOST_OPEN, FTW_PHYS);
    free(path);
    const size_t count = cef_string_list_size(found.files);
    Giving *one = count ? calloc(1, sizeof *one) : NULL;
    if (one) {
        // It takes a single one for the folder itself. So it gets that twice, and folders.js takes one away.
        if (count == 1) {
            cef_string_t only = {0};
            cef_string_list_value(found.files, 0, &only);
            cef_string_list_append(found.files, &only);
            cef_string_clear(&only);
        }
        put(&found.paths, "]");
        *one = (Giving){.next = givings, .page = page, .files = files, .all = found.files, .id = next_number()};
        givings = one;
        one->waiting = tell_frames(page, one->id, found.paths.text);
        later_by(PATIENCE_MS, give_anyway, (void *)(intptr_t)one->id);
    } else {
        files->cancel(files);
        RELEASE(files);
        cef_string_list_free(found.files);
    }
    free(found.paths.text);
}
