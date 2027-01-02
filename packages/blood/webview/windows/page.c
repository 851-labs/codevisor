// The pages of ../native.blood on Windows: the client's side. Chromium is in browser/, a program of its own, which
// starts with the first page. Each page has a window here, a child of the client's. Chromium puts its own into that one.
//
// Everything but `hear` runs on the thread of the windows.
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <windows.h>

#include "../heard.h"
#include "../protocol.h"

extern void blood_windows_wake(void);
extern uint64_t blood_win_surface_view(uint64_t host, uint64_t slot, uint64_t window);

enum { PATH_ROOM = 2048, LONGEST_END_MS = 2000, LOOK_EVERY_MS = 10, FIRST_WIDTH = 960, FIRST_HEIGHT = 600 };
#define PAGE_CLASS L"CodevisorPage"
// Chromium's own.
#define CACHE_SWITCH "--disk-cache-dir="
// `LOST`: the browser ended by itself, and the client still has the page. `GONE`: nobody has it any more.
typedef enum { LIVE, LOST, GONE } Life;
typedef struct Slot {
    struct Slot *next;
    uint32_t slot;
    HWND window;
    Life life;
    char *update;
    uint32_t update_size;
    Heard heard;
    uint8_t *pixels;
    uint32_t pixels_size;
    Picture picture;
    // The session of its proxy, to open it again.
    uint8_t *session;
    size_t session_size;
} Slot;

static SRWLOCK guard = SRWLOCK_INIT;
// Under `guard`.
static Slot *slots;
// `has_ended`: nobody listens at the other end of the pipes any more. The process can still be there for a moment.
static struct { HANDLE process, to, from, listener; bool has_ended; } browser;

static Slot *find(uint32_t slot) {
    Slot *s = slots;
    while (s && s->slot != slot) s = s->next;
    return s;
}
static Slot *find_or_add(uint32_t slot) {
    Slot *s = find(slot);
    if (s) return s;
    if (!(s = calloc(1, sizeof *s))) return NULL;
    s->slot = slot;
    s->next = slots;
    return slots = s;
}

static bool tell(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size) {
    const Head about = {slot, kind, (uint32_t)(head_size + size)};
    DWORD done;
    if (!browser.to) return false;
    return WriteFile(browser.to, &about, sizeof about, &done, NULL) && (!head_size || WriteFile(browser.to, head, (DWORD)head_size, &done, NULL)) &&
           (!size || WriteFile(browser.to, bytes, (DWORD)size, &done, NULL));
}

// ---- What the browser says

static bool read_all(HANDLE from, void *out, size_t size) {
    for (DWORD done; size; size -= done, out = (uint8_t *)out + done)
        if (!ReadFile(from, out, (DWORD)size, &done, NULL) || !done) return false;
    return true;
}
static void keep(Head about, uint8_t *bytes) {
    // A popup speaks before the client has taken it.
    Slot *s = about.kind == SAY_GONE ? find(about.slot) : find_or_add(about.slot);
    if (!s) {
        free(bytes);
    } else if (about.kind == SAY_UPDATE) {
        free(s->update);
        s->update = (char *)bytes;
        s->update_size = about.size;
    } else if (about.kind == SAY_PICTURE && about.size > sizeof s->picture) {
        memcpy(&s->picture, bytes, sizeof s->picture);
        free(s->pixels);
        s->pixels = bytes;
        s->pixels_size = about.size - sizeof s->picture;
    } else {
        if (about.kind == SAY_GONE) s->life = GONE;
        if (about.kind == SAY_HEARD) keep_said(&s->heard, bytes, about.size);
        free(bytes);
    }
}
// Under `guard`. Such a page can't do anything any more, but the person can load it again.
static void lose(Slot *s) {
    char told[64];
    s->update_size = (uint32_t)sprintf_s(told, sizeof told, "{\"error\":%d,\"back\":0,\"forward\":0}", CRASHED_ERROR);
    free(s->update);
    s->update = _strdup(told);
    s->life = LOST;
}
static DWORD WINAPI hear(void *pipe) {
    Head about;
    while (read_all(pipe, &about, sizeof about)) {
        uint8_t *bytes = malloc(about.size ? about.size : 1);
        if (!bytes || !read_all(pipe, bytes, about.size)) {
            free(bytes);
            break;
        }
        AcquireSRWLockExclusive(&guard);
        keep(about, bytes);
        ReleaseSRWLockExclusive(&guard);
        blood_windows_wake();
    }
    AcquireSRWLockExclusive(&guard);
    // Another one can have started since web_stop.
    if (browser.from == pipe) {
        browser.has_ended = true;
        for (Slot *s = slots; s; s = s->next) if (s->life == LIVE) lose(s);
    }
    ReleaseSRWLockExclusive(&guard);
    CloseHandle(pipe);
    blood_windows_wake();
    return 0;
}

// ---- The program

static bool is_running(void) {
    AcquireSRWLockShared(&guard);
    const bool is = browser.process && !browser.has_ended;
    ReleaseSRWLockShared(&guard);
    return is;
}

// The switches for the folders of web_keep, or nothing.
static WCHAR kept[2 * PATH_ROOM + 64];

static uint8_t is_dark;
static bool is_windows_dark(void) {
    DWORD is_light = 1, size = sizeof is_light;
    // Without the value Windows is light.
    RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"AppsUseLightTheme",
                 RRF_RT_REG_DWORD, NULL, &is_light, &size);
    return !is_light;
}
static bool launch(HANDLE theirs[static 2]) {
    WCHAR folder[PATH_ROOM], program[PATH_ROOM], command[PATH_ROOM + 512 + ARRAYSIZE(kept)];
    const DWORD length = GetModuleFileNameW(NULL, folder, PATH_ROOM);
    WCHAR *end = length && length < PATH_ROOM ? wcsrchr(folder, L'\\') : NULL;
    if (!end) return false;
    *end = 0;
    if (swprintf_s(program, PATH_ROOM, L"%ls\\" BROWSER_FOLDER "\\" BROWSER_PROGRAM ".exe", folder) < 0) return false;
    const WCHAR *trial = wcsstr(GetCommandLineW(), L"--headless") ? L" " TRIAL_SWITCH : L"";
    // A page hears only once it is there what the app looks like. Before that, and with the tools for developers, it is as
    // Chromium itself. So that one starts with the look of the app if somebody chose something else there.
    const WCHAR *look = is_dark == is_windows_dark() ? L"" : is_dark ? L" --force-dark-mode" : L" --force-light-mode";
    // The switches of mac/page.m. Chromium would also stop drawing a page that it takes for covered, and then no
    // picture of it could be made.
    swprintf_s(command, ARRAYSIZE(command),
               L"\"%ls\" " PIPES_SWITCH L"%llu,%llu%ls%ls%ls --disable-background-networking --disable-component-update --no-first-run "
               L"--disable-auto-reload --disable-chrome-login-prompt --disable-quic --disable-features=CalculateNativeWinOcclusion",
               program, (unsigned long long)(uintptr_t)theirs[0], (unsigned long long)(uintptr_t)theirs[1], trial, look, kept);
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(NULL, 1, 0, &size);
    STARTUPINFOEXW how = {.StartupInfo = {.cb = sizeof how}, .lpAttributeList = calloc(1, size)};
    PROCESS_INFORMATION made = {0};
    const bool has_list = how.lpAttributeList && InitializeProcThreadAttributeList(how.lpAttributeList, 1, 0, &size);
    const bool is_started = has_list &&
        UpdateProcThreadAttribute(how.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, theirs, 2 * sizeof *theirs, NULL, NULL) &&
        CreateProcessW(program, command, NULL, NULL, TRUE, EXTENDED_STARTUPINFO_PRESENT, NULL, NULL, &how.StartupInfo, &made);
    if (has_list) DeleteProcThreadAttributeList(how.lpAttributeList);
    free(how.lpAttributeList);
    if (!is_started) return false;
    CloseHandle(made.hThread);
    browser.process = made.hProcess;
    return true;
}
static void forget_browser(void) {
    if (browser.to) CloseHandle(browser.to);
    if (browser.listener) {
        WaitForSingleObject(browser.listener, INFINITE);
        CloseHandle(browser.listener);
    }
    if (browser.process) CloseHandle(browser.process);
    browser.process = browser.to = browser.from = browser.listener = NULL;
    browser.has_ended = false;
}
static bool start_browser(void) {
    SECURITY_ATTRIBUTES inherited = {.nLength = sizeof inherited, .bInheritHandle = TRUE};
    HANDLE theirs[2] = {0}, from = NULL;
    if (is_running()) return true;
    forget_browser();
    const bool has_pipes = CreatePipe(&theirs[0], &browser.to, &inherited, 1 << 16) && CreatePipe(&from, &theirs[1], &inherited, 1 << 20);
    const bool is_started = has_pipes && SetHandleInformation(browser.to, HANDLE_FLAG_INHERIT, 0) &&
                            SetHandleInformation(from, HANDLE_FLAG_INHERIT, 0) && launch(theirs);
    for (int i = 0; i < 2; i++) if (theirs[i]) CloseHandle(theirs[i]);
    if (is_started) browser.listener = CreateThread(NULL, 0, hear, browser.from = from, 0, NULL);
    if (browser.listener) {
        tell(0, ASK_DARK, &is_dark, 1, NULL, 0);
        return true;
    }
    if (from) CloseHandle(from);
    forget_browser();
    return false;
}

// ---- The windows of the pages

static LRESULT CALLBACK page_proc(HWND window, UINT message, WPARAM wp, LPARAM lp) {
    if (message == WM_ERASEBKGND) return 1;
    // The app covers the page with something of its own, and shows its picture meanwhile.
    if (message == WM_SHOWWINDOW && !wp) tell((uint32_t)GetWindowLongPtrW(window, GWLP_USERDATA), ASK_TOUCHED, NULL, 0, NULL, 0);
    if (message == WM_SIZE) {
        const Place place = {(uintptr_t)window, LOWORD(lp), HIWORD(lp)};
        tell((uint32_t)GetWindowLongPtrW(window, GWLP_USERDATA), ASK_SIZE, &place, sizeof place, NULL, 0);
    }
    return DefWindowProcW(window, message, wp, lp);
}
// Pages that no window of the client has are in this one, which nobody sees.
static HWND shelf(void) {
    static HWND window;
    if (window) return window;
    const WNDCLASSW kind = {.lpfnWndProc = page_proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = PAGE_CLASS, .hCursor = LoadCursorW(NULL, MAKEINTRESOURCEW(32512))};
    RegisterClassW(&kind);
    return window = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, PAGE_CLASS, L"", WS_POPUP, -32000, -32000, FIRST_WIDTH, FIRST_HEIGHT, NULL, NULL, kind.hInstance, NULL);
}
// An empty region: the page is laid out and drawn at its size, but its first white frame stays out of sight.
static HWND make_window(uint32_t slot) {
    const HWND window = CreateWindowExW(0, PAGE_CLASS, L"", WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, FIRST_WIDTH, FIRST_HEIGHT,
                                        shelf(), NULL, GetModuleHandleW(NULL), NULL);
    if (!window) return NULL;
    SetWindowLongPtrW(window, GWLP_USERDATA, slot);
    SetWindowRgn(window, CreateRectRgn(0, 0, 0, 0), FALSE);
    return window;
}
// Chromium is done with them.
static void drop_gone(void) {
    AcquireSRWLockExclusive(&guard);
    for (Slot **at = &slots; *at;) {
        Slot *s = *at;
        if (s->life != GONE || (s->update && s->window)) {
            at = &s->next;
            continue;
        }
        *at = s->next;
        if (s->window) DestroyWindow(s->window);
        free(s->update);
        forget_said(&s->heard);
        free(s->pixels);
        free(s->session);
        free(s);
    }
    ReleaseSRWLockExclusive(&guard);
}

void web_prepare(void) {}
static bool take_path(const uint8_t *path, size_t size, WCHAR out[static PATH_ROOM]) {
    const int length = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path, (int)size, out, PATH_ROOM - 1);
    out[length] = 0;
    for (WCHAR *at = out; (at = wcschr(at, L'/'));) *at = L'\\';
    return length;
}
void web_keep(const uint8_t *folder, size_t length, const uint8_t *cache, size_t size) {
    WCHAR own[PATH_ROOM], again[PATH_ROOM];
    if (!take_path(folder, length, own) || !take_path(cache, size, again)) return;
    swprintf_s(kept, ARRAYSIZE(kept), L" \"" PROFILE_SWITCH "%ls\" \"" CACHE_SWITCH "%ls\"", own, again);
}
int32_t web_start(void) { return start_browser(); }
void web_dark(int32_t is) {
    is_dark = is != 0;
    tell(0, ASK_DARK, &is_dark, 1, NULL, 0);
}

static Slot *new_slot(uint32_t slot) {
    AcquireSRWLockExclusive(&guard);
    Slot *s = find_or_add(slot);
    ReleaseSRWLockExclusive(&guard);
    if (s && !s->window) s->window = make_window(slot);
    return s && s->window ? s : NULL;
}
static Place place_of(HWND window) {
    RECT r = {0};
    GetClientRect(window, &r);
    return (Place){(uintptr_t)window, r.right, r.bottom};
}
static bool ask_open(const Slot *s, const uint8_t *url, size_t length) {
    const Opening opening = {place_of(s->window), (uint32_t)length};
    const size_t whole = sizeof opening + length + s->session_size;
    uint8_t *bytes = malloc(whole);
    if (!bytes) return false;
    memcpy(bytes, &opening, sizeof opening);
    memcpy(bytes + sizeof opening, url, length);
    if (s->session_size) memcpy(bytes + sizeof opening + length, s->session, s->session_size);
    const bool is_sent = tell(s->slot, ASK_OPEN, NULL, 0, bytes, whole);
    free(bytes);
    return is_sent;
}
uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *proxy, size_t size) {
    drop_gone();
    if (!start_browser()) return 0;
    // The first page of Chromium comes to the front with its dialogs and its tools only if the app lets it.
    AllowSetForegroundWindow(GetProcessId(browser.process));
    Slot *s = new_slot(slot);
    if (!s) return 0;
    const Place place = place_of(s->window);
    if (!length) return tell(slot, ASK_ADOPT, &place, sizeof place, NULL, 0) ? (uintptr_t)s->window : 0;
    if (size && !s->session && (s->session = malloc(size))) memcpy(s->session, proxy, s->session_size = size);
    return ask_open(s, url, length) ? (uintptr_t)s->window : 0;
}
void web_release(uint64_t view) { (void)view; }

static HWND window_of(uint32_t slot) {
    AcquireSRWLockShared(&guard);
    const Slot *s = find(slot);
    const HWND window = s ? s->window : NULL;
    ReleaseSRWLockShared(&guard);
    return window;
}
int32_t web_attach(uint64_t host, uint32_t slot, uint64_t view) {
    const HWND window = window_of(slot);
    if (!view) {
        blood_win_surface_view(host, slot, 0);
        if (window) SetParent(window, shelf());
        return 0;
    }
    if (blood_win_surface_view(host, slot, view)) return 1;
    // A scripted run has no window to put the page into. It stays on the shelf, and its pictures show it.
    return wcsstr(GetCommandLineW(), L"--headless") != NULL;
}
int32_t web_transfer(uint32_t slot, uint64_t from, uint64_t to) {
    const HWND window = window_of(slot);
    if (!window || !blood_win_surface_view(to, slot, (uintptr_t)window)) return 0;
    blood_win_surface_view(from, slot, 0);
    return 1;
}
// A page that lost its browser. Only going somewhere brings it back.
static void act_on_lost(Slot *s, int32_t action, const uint8_t *text, size_t length) {
    if (action == ACTION_CLOSE) s->life = GONE;
    if (action != ACTION_VISIT) return;
    const bool is_asked = start_browser() && ask_open(s, text, length);
    AcquireSRWLockExclusive(&guard);
    s->life = LIVE;
    // Also if it ended again before the page counted as one of its own.
    if (!is_asked || browser.has_ended) lose(s);
    ReleaseSRWLockExclusive(&guard);
    blood_windows_wake();
}
void web_action(uint32_t slot, int32_t action, const uint8_t *text, size_t length) {
    AcquireSRWLockShared(&guard);
    Slot *s = find(slot);
    const bool is_lost = s && s->life == LOST;
    ReleaseSRWLockShared(&guard);
    if (is_lost) { act_on_lost(s, action, text, length); return; }
    if (action == ACTION_SHOW) {
        const HWND window = window_of(slot);
        if (window) SetWindowRgn(window, NULL, TRUE);
        return;
    }
    if (browser.process && (action == ACTION_FOCUS || action == ACTION_TOOLS)) AllowSetForegroundWindow(GetProcessId(browser.process));
    tell(slot, action, NULL, 0, text, length);
}
uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity) {
    AcquireSRWLockExclusive(&guard);
    Slot *s = find(slot);
    const uint32_t size = s && s->update ? s->update_size : 0;
    if (size && size <= capacity) memcpy(out, s->update, size);
    if (size) {
        free(s->update);
        s->update = NULL;
    }
    ReleaseSRWLockExclusive(&guard);
    if (size) tell(slot, ASK_MORE, NULL, 0, NULL, 0);
    return size;
}
uint64_t web_heard(uint32_t slot, uint8_t *out, size_t capacity) {
    AcquireSRWLockExclusive(&guard);
    Slot *s = find(slot);
    const uint64_t size = s ? take_said(&s->heard, out, capacity) : 0;
    ReleaseSRWLockExclusive(&guard);
    return size;
}
uint64_t web_pixels(uint32_t slot, uint8_t *out, size_t capacity, uint32_t *width, uint32_t *height, double *scale) {
    AcquireSRWLockExclusive(&guard);
    Slot *s = find(slot);
    const uint32_t size = s && s->pixels ? s->pixels_size : 0;
    if (size && capacity >= size) {
        *width = s->picture.width;
        *height = s->picture.height;
        *scale = GetDpiForWindow(s->window) / 96.0;
        memcpy(out, s->pixels + sizeof s->picture, size);
        free(s->pixels);
        s->pixels = NULL;
    }
    ReleaseSRWLockExclusive(&guard);
    return size;
}
// The page is a window of its own, which the client can't draw.
uint32_t web_live(uint32_t slot, uint32_t *width, uint32_t *height, double *scale, uint32_t *background) {
    (void)slot; (void)width; (void)height; (void)scale; (void)background;
    return 0;
}
static bool has_live_page(void) {
    AcquireSRWLockShared(&guard);
    const Slot *s = slots;
    while (s && s->life != LIVE) s = s->next;
    ReleaseSRWLockShared(&guard);
    return s != NULL;
}
void web_stop(void) {
    if (!browser.process) return;
    tell(0, ASK_END, NULL, 0, NULL, 0);
    // The windows of the pages belong to this thread, and Chromium asks them something while it closes. The rest takes
    // it a few seconds, which nobody has to wait for. It ends itself if it can't.
    const ULONGLONG until = GetTickCount64() + LONGEST_END_MS;
    while (has_live_page() && is_running() && GetTickCount64() < until) {
        MsgWaitForMultipleObjects(1, &browser.process, FALSE, LOOK_EVERY_MS, QS_ALLINPUT);
        for (MSG message; PeekMessageW(&message, NULL, 0, 0, PM_REMOVE);) DispatchMessageW(&message);
    }
    CloseHandle(browser.to);
    CloseHandle(browser.process);
    CloseHandle(browser.listener);
    AcquireSRWLockExclusive(&guard);
    browser.process = browser.to = browser.from = browser.listener = NULL;
    ReleaseSRWLockExclusive(&guard);
}
