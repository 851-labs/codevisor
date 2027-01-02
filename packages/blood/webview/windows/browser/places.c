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
// The app gives a page the keyboard. Otherwise each new one takes it, also from somebody who types while it opens behind.
cef_window_info_t window_info_of(const Page *page) {
    return (cef_window_info_t){.size = sizeof(cef_window_info_t), .ex_style = WS_EX_NOACTIVATE, .style = PAGE_STYLE,
                               .bounds = {0, 0, page->place.width, page->place.height}, .parent_window = parent_of(page), .runtime_style = CEF_RUNTIME_STYLE_ALLOY};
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

// What it is made of is either a PNG of Chromium or the window around the page.
typedef struct { uint32_t slot; int number; void *png; size_t size; HWND window; uint8_t *pixels; Picture about; } Developing;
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
    else if (d->window) d->pixels = read_window(d->window, &d->about.width, &d->about.height);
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
    repeat_device(page);
    if (!QueueUserWorkItem(develop, d, WT_EXECUTELONGFUNCTION)) picture_ready(d);
}
// Of a window that isn't in sight, Windows gives whatever is on the screen in its place.
static bool is_in_sight(HWND window) { return IsWindowVisible(window) && !IsIconic(GetAncestor(window, GA_ROOT)); }
// Chromium takes each picture of a page that is shown smaller in full size, shows it so meanwhile, and sometimes leaves it so.
// So this one is taken as it lies in sight, in the middle of its pane. While something of the app lies over it, the one before
// is still good.
static bool photograph(Page *page) {
    const HWND pane = parent_of(page);
    if (fit_of(page).device_scale >= 1) return false;
    if (!is_in_sight(window_of(page))) {
        if (!page->is_photographed) return false;
        page->picture = 0;
        news_of(page)->picture = PICTURE_TAKEN;
        return true;
    }
    Developing *d = calloc(1, sizeof *d);
    if (!d) return false;
    *d = (Developing){.slot = page->slot, .number = page->picture, .window = pane};
    if (QueueUserWorkItem(develop, d, WT_EXECUTELONGFUNCTION)) return page->is_photographed = true;
    free(d);
    return false;
}
static void take_picture(Page *page) {
    page->picture = next_number();
    if (photograph(page)) return;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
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
static void print(const Page *page) {
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    host->print(host);
    RELEASE(host);
}
void obey_here(Page *page, int32_t kind, const uint8_t *bytes, size_t size) {
    (void)bytes;
    (void)size;
    if (kind == ACTION_CAPTURE) take_picture(page);
    else if (kind == ACTION_LEAVE) leave(page);
    else if (kind == ACTION_PRINT) print(page);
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
