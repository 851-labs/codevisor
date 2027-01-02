// What of a page is a matter of Windows: its window, which lies in one of the client's, its pictures, its keys and its
// files.
#include <windows.h>

#include "../../browser/system.h"
#include "picture.h"

#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { FIRST_WIDTH = 960, FIRST_HEIGHT = 600, WIDEST_PATH = 2048 };
enum { PAGE_STYLE = WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | WS_TABSTOP };

// ---- Windows

static HWND parent_of(const Page *page) { return (HWND)(uintptr_t)page->place.window; }
static HWND window_of(const Page *page) {
    if (!page->browser) return NULL;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    const HWND window = host->get_window_handle(host);
    RELEASE(host);
    return window;
}
cef_window_info_t window_info_of(const Page *page) {
    return (cef_window_info_t){.size = sizeof(cef_window_info_t), .style = PAGE_STYLE, .bounds = {0, 0, page->place.width, page->place.height},
                               .parent_window = parent_of(page), .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
}
void adapt(const Page *page, cef_browser_settings_t *settings) {
    (void)page;
    (void)settings;
}
bool park_page(Page *page) {
    const HWND parent = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, L"Static", L"", WS_POPUP | WS_CLIPCHILDREN, -32000, -32000, FIRST_WIDTH, FIRST_HEIGHT,
                                        NULL, NULL, GetModuleHandleW(NULL), NULL);
    page->place = (Place){.window = (uintptr_t)parent, .width = FIRST_WIDTH, .height = FIRST_HEIGHT};
    return page->is_parked = parent != NULL;
}
void move_page(Page *page, const Place *place) {
    const HWND parked = page->is_parked ? parent_of(page) : NULL;
    page->place = *place;
    SetParent(window_of(page), parent_of(page));
    if (parked) DestroyWindow(parked);
}
void place_page(Page *page) {
    const HWND window = window_of(page);
    const Fit fit = fit_of(page);
    if (window) SetWindowPos(window, NULL, (page->place.width - fit.width) / 2, (page->place.height - fit.height) / 2, fit.width, fit.height, SWP_NOZORDER | SWP_NOACTIVATE);
}
void forget_place(Page *page) { if (page->is_parked && parent_of(page)) DestroyWindow(parent_of(page)); }
static void remove_window(void *window) { DestroyWindow(window); }
// Otherwise Chromium asks the window around the page to close, which is the app.
bool clear_place(Page *page) {
    later(remove_window, window_of(page));
    return true;
}
bool end_here(void) { return true; }
double scale_of(const Page *page) { return GetDpiForWindow(parent_of(page)) / 96.0; }
void turn_tools(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    static cef_client_t tools = {.base = BASE(cef_client_t)};
    cef_window_info_t info = {.size = sizeof info, .style = WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN | WS_VISIBLE, .runtime_style = CEF_RUNTIME_STYLE_ALLOY,
                              .bounds = {CW_USEDEFAULT, CW_USEDEFAULT, 1000, 700}};
    cef_string_from_wide(L"Developer Tools", 15, &info.window_name);
    const cef_browser_settings_t settings = {.size = sizeof settings};
    host->show_dev_tools(host, &info, &tools, &settings, NULL);
    cef_string_clear(&info.window_name);
    RELEASE(host);
}

bool tools_choose_look(const Page *page) { (void)page; return false; }

// ---- Pictures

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

static void take_picture(Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    page->picture = next_number();
    if (!page->observer || !send_method(host, page->picture, "Page.captureScreenshot", "{\"format\":\"png\",\"optimizeForSpeed\":true}")) {
        page->picture = 0;
        news_of(page)->picture = PICTURE_FAILED;
    }
    RELEASE(host);
}
// Something of the app has the keyboard now, which draws that itself. Windows still gives the keys to the page.
static void leave(const Page *page) {
    const HWND focused = GetFocus();
    if (focused && IsChild(parent_of(page), focused)) SetFocus(GetAncestor(parent_of(page), GA_ROOT));
}
void obey_here(Page *page, int32_t kind, const uint8_t *bytes, size_t size) {
    (void)bytes;
    (void)size;
    if (kind == ACTION_CAPTURE) take_picture(page);
    else if (kind == ACTION_LEAVE) leave(page);
}
void hear_here(Page *page, int number, const char *json, size_t size) { if (number == page->picture) picture_came(page, json, size); }

// ---- The keyboard

// Together with its modifiers: a page can take its time, and nobody may hold them down any more then.
static void give_key(const Page *page, const MSG *key, uint64_t modifiers) {
    static UINT kind;
    if (!kind) kind = RegisterWindowMessageW(KEY_MESSAGE);
    PostMessageW(GetAncestor(parent_of(page), GA_ROOT), kind, (key->wParam & 0xFFFF) | (uint64_t)key->message << 16 | modifiers << 32, key->lParam);
}
void hand_over(Page *page, const cef_key_event_t *key, MSG *message) {
    if (message) give_key(page, message, (key->modifiers & EVENTFLAG_SHIFT_DOWN ? KEY_SHIFT : 0) | (key->modifiers & EVENTFLAG_CONTROL_DOWN ? KEY_CONTROL : 0) |
                                             (key->modifiers & EVENTFLAG_ALT_DOWN ? KEY_ALT : 0));
}
void CEF_CALLBACK keyboard_left(cef_focus_handler_t *self, cef_browser_t *browser, int next) {
    (void)self;
    const Page *page = page_of(browser);
    const MSG tab = {.message = WM_KEYDOWN, .wParam = VK_TAB, .lParam = 1 | (LPARAM)MapVirtualKeyW(VK_TAB, MAPVK_VK_TO_VSC) << 16};
    if (page) give_key(page, &tab, next ? 0 : KEY_SHIFT);
    RELEASE(browser);
}

// ---- Files

const char path_separator = '\\';
static WCHAR *wide_of(const char *path) {
    WCHAR *wide = calloc(WIDEST_PATH, sizeof *wide);
    if (wide && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, WIDEST_PATH)) return wide;
    free(wide);
    return NULL;
}
bool make_folder(const char *path) {
    WCHAR *wide = wide_of(path);
    const bool is_made = wide && (CreateDirectoryW(wide, NULL) || GetLastError() == ERROR_ALREADY_EXISTS);
    free(wide);
    return is_made;
}
bool is_there(const char *path) {
    WCHAR *wide = wide_of(path);
    const bool is = !wide || GetFileAttributesW(wide) != INVALID_FILE_ATTRIBUTES;
    free(wide);
    return is;
}
FILE *open_to_read(const char *path) {
    WCHAR *wide = wide_of(path);
    FILE *file = wide ? _wfopen(wide, L"rb") : NULL;
    free(wide);
    return file;
}
char *downloads_folder(void) {
    WCHAR *known = NULL;
    char *folder = calloc(4, WIDEST_PATH);
    if (folder && SUCCEEDED(SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_CREATE, NULL, &known)))
        WideCharToMultiByte(CP_UTF8, 0, known, -1, folder, 4 * WIDEST_PATH, NULL, NULL);
    CoTaskMemFree(known);
    return folder;
}
void open_file(const char *path) {
    WCHAR *wide = wide_of(path);
    if (wide) ShellExecuteW(NULL, NULL, wide, NULL, NULL, SW_SHOWNORMAL);
    free(wide);
}
void show_file(const char *path) {
    PIDLIST_ABSOLUTE item = NULL;
    WCHAR *wide = wide_of(path);
    if (wide && SUCCEEDED(SHParseDisplayName(wide, NULL, &item, 0, NULL))) {
        SHOpenFolderAndSelectItems(item, 0, NULL, 0);
        CoTaskMemFree((void *)item);
    }
    free(wide);
}
