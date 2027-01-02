// The browser of the client on Windows: a library that the bootstrap of CEF loads, as only that one can start Chromium
// with its sandbox. The same program is every process of Chromium. The first one talks with the client over the two pipes
// of ../../protocol.h, and ends with it.
#include <windows.h>

#include "../../browser/system.h"

#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "include/cef_api_hash.h"
#include "include/cef_sandbox_win.h"

enum { PATH_ROOM = 1024, MOST_ORDER = 1 << 24, MOST_TRIES = 5, RETRY_MS = 100 };
// A browser ends within seconds. Beside builds that use every core it took up to half a minute, and who doesn't wait for
// it is signed out of every page until the next start.
enum { LONGEST_HAND_OVER_MS = 60000 };
#define PROFILES L"codevisor-browser-"

bool is_trial;
char profile[4 * PATH_ROOM];
static WCHAR folder_of_ours[PATH_ROOM];
static HANDLE from_client, to_client, in_use;

void say(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size) {
    const Head about = {slot, kind, (uint32_t)(head_size + size)};
    DWORD done;
    WriteFile(to_client, &about, sizeof about, &done, NULL);
    if (head_size) WriteFile(to_client, head, (DWORD)head_size, &done, NULL);
    if (size) WriteFile(to_client, bytes, (DWORD)size, &done, NULL);
}

static bool read_all(void *out, size_t size) {
    for (DWORD done; size; size -= done, out = (uint8_t *)out + done)
        if (!ReadFile(from_client, out, (DWORD)size, &done, NULL) || !done) return false;
    return true;
}
static DWORD WINAPI hear(void *unused) {
    (void)unused;
    Head about;
    while (read_all(&about, sizeof about) && about.size <= MOST_ORDER) {
        uint8_t *bytes = malloc(about.size ? about.size : 1);
        if (!bytes || !read_all(bytes, about.size)) { free(bytes); break; }
        take_order(about, bytes);
    }
    client_gone();
    return 0;
}

// ---- A page that somebody scrolls or types in looks different afterwards

static LRESULT CALLBACK watch_input(int code, WPARAM is_taken, LPARAM context) {
    const MSG *message = (const MSG *)context;
    const UINT m = code == HC_ACTION && is_taken == PM_REMOVE ? message->message : 0;
    if (m == WM_MOUSEWHEEL || m == WM_MOUSEHWHEEL || m == WM_LBUTTONUP || m == WM_KEYUP || m == WM_POINTERUP || m == WM_POINTERWHEEL)
        for (HWND window = message->hwnd; window; window = GetAncestor(window, GA_PARENT))
            for (Page *p = pages; p; p = p->next) if (p->browser && (HWND)(uintptr_t)p->place.window == window) touch_page(p);
    return CallNextHookEx(NULL, code, is_taken, context);
}

// ---- The profile: one that stays, or one that goes with the program

// Leaves only what somebody still holds.
static void delete_folder(const WCHAR *folder) {
    WCHAR path[PATH_ROOM];
    WIN32_FIND_DATAW found;
    if (swprintf_s(path, PATH_ROOM, L"%ls\\*", folder) < 0) return;
    const HANDLE search = FindFirstFileW(path, &found);
    if (search == INVALID_HANDLE_VALUE) return;
    do {
        if (!wcscmp(found.cFileName, L".") || !wcscmp(found.cFileName, L"..")) continue;
        if (_snwprintf_s(path, PATH_ROOM, _TRUNCATE, L"%ls\\%ls", folder, found.cFileName) < 0) continue;
        const bool is_folder = (found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && !(found.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT);
        if (is_folder) delete_folder(path);
        else DeleteFileW(path);
    } while (FindNextFileW(search, &found));
    FindClose(search);
    RemoveDirectoryW(folder);
}
// A browser that couldn't tidy up left its folder behind. Nobody holds the file in it any more.
static void delete_old(const WCHAR *temporary) {
    WCHAR path[PATH_ROOM];
    WIN32_FIND_DATAW found;
    swprintf_s(path, PATH_ROOM, L"%ls" PROFILES L"*", temporary);
    const HANDLE search = FindFirstFileW(path, &found);
    if (search == INVALID_HANDLE_VALUE) return;
    do {
        swprintf_s(path, PATH_ROOM, L"%ls%ls\\in-use", temporary, found.cFileName);
        if (!DeleteFileW(path) && GetLastError() != ERROR_FILE_NOT_FOUND) continue;
        swprintf_s(path, PATH_ROOM, L"%ls%ls", temporary, found.cFileName);
        delete_folder(path);
    } while (FindNextFileW(search, &found));
    FindClose(search);
}
// In `folder_of_ours`, which another browser can still have.
static bool open_profile(DWORD longest_ms) {
    WCHAR file[PATH_ROOM];
    if (!WideCharToMultiByte(CP_UTF8, 0, folder_of_ours, -1, profile, sizeof profile, NULL, NULL)) return false;
    snprintf(cache, sizeof profile, "%s\\Chromium-v2", profile);
    if (!make_folder(profile) || !make_folder(cache) || swprintf_s(file, PATH_ROOM, L"%ls\\in-use", folder_of_ours) < 0) return false;
    for (DWORD waited = 0;; waited += RETRY_MS) {
        in_use = CreateFileW(file, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, NULL);
        if (in_use != INVALID_HANDLE_VALUE) return true;
        // Denied while the file of the other one goes.
        const DWORD why = GetLastError();
        if ((why != ERROR_SHARING_VIOLATION && why != ERROR_ACCESS_DENIED) || waited >= longest_ms) return false;
        Sleep(RETRY_MS);
    }
}
static bool make_profile(void) {
    WCHAR temporary[MAX_PATH + 1];
    if (!GetTempPathW(ARRAYSIZE(temporary), temporary)) return false;
    delete_old(temporary);
    swprintf_s(folder_of_ours, PATH_ROOM, L"%ls" PROFILES L"%lu-%llu", temporary, GetCurrentProcessId(), GetTickCount64());
    return open_profile(0);
}
// The processes of a browser that ended at once have the cookies and the cache a moment longer than it had `in-use`, and a
// page would wait for those for ever. Windows moves a folder only when nobody has anything in it open.
static bool is_profile_free(void) {
    WCHAR store[PATH_ROOM], aside[PATH_ROOM];
    if (swprintf_s(store, PATH_ROOM, L"%ls\\Chromium-v2", folder_of_ours) < 0 || swprintf_s(aside, PATH_ROOM, L"%ls.aside", store) < 0) return false;
    for (DWORD waited = 0; waited < LONGEST_HAND_OVER_MS; waited += RETRY_MS) {
        // Aside there is only one that could not go back. The one in its place is new then, and empty.
        if (GetFileAttributesW(aside) != INVALID_FILE_ATTRIBUTES) RemoveDirectoryW(store);
        else if (!MoveFileExW(store, aside, 0)) { Sleep(RETRY_MS); continue; }
        if (MoveFileExW(aside, store, 0)) return true;
        Sleep(RETRY_MS);
    }
    return false;
}
// The one of the switch, if there is one. The browser of the run before can still have it.
static bool keep_profile(const WCHAR *line) {
    static const WCHAR name[] = L"" PROFILE_SWITCH;
    const size_t length = ARRAYSIZE(name) - 1;
    int count = 0;
    bool is_named = false;
    WCHAR **words = CommandLineToArgvW(line, &count), log[PATH_ROOM];
    for (int i = 1; words && i < count; i++)
        if (!wcsncmp(words[i], name, length)) is_named = swprintf_s(folder_of_ours, PATH_ROOM, L"%.*ls", PATH_ROOM - 1, words[i] + length) > 0;
    LocalFree(words);
    if (!is_named || !open_profile(LONGEST_HAND_OVER_MS)) return false;
    if (!is_profile_free()) {
        CloseHandle(in_use);
        return false;
    }
    if (swprintf_s(log, PATH_ROOM, L"%ls\\chromium.log", folder_of_ours) > 0) DeleteFileW(log);
    return true;
}

static bool take_pipes(const WCHAR *line) {
    const WCHAR *at = wcsstr(line, PIPES_SWITCH);
    unsigned long long from, to;
    if (!at || swscanf_s(at + wcslen(PIPES_SWITCH), L"%llu,%llu", &from, &to) != 2) return false;
    from_client = (HANDLE)(uintptr_t)from;
    to_client = (HANDLE)(uintptr_t)to;
    // The other processes of Chromium must not hold them, or the client would never notice an end.
    return SetHandleInformation(from_client, HANDLE_FLAG_INHERIT, 0) && SetHandleInformation(to_client, HANDLE_FLAG_INHERIT, 0);
}
static DWORD WINAPI end_then(void *ms) {
    Sleep((DWORD)(uintptr_t)ms);
    return !TerminateProcess(GetCurrentProcess(), 1);
}
void end_within(int ms) {
    const HANDLE thread = CreateThread(NULL, 0, end_then, (void *)(uintptr_t)ms, 0, NULL);
    if (thread) CloseHandle(thread);
}
static void CEF_CALLBACK on_schemes(cef_app_t *self, cef_scheme_registrar_t *registrar) { (void)self; register_file_scheme(registrar); }
static cef_app_t app = {.base = BASE(cef_app_t), .on_register_custom_schemes = on_schemes};

static int run(const cef_main_args_t *args, void *sandbox) {
    const WCHAR *line = GetCommandLineW();
    if (!take_pipes(line)) return 1;
    const bool stays = keep_profile(line);
    // Pages work without it too, only without the sign-ins.
    if (!stays && !make_profile()) return 1;
    is_trial = wcsstr(line, L"" TRIAL_SWITCH) != NULL;
    // Its own windows, such as the tools for developers, belong to the button of the app in the taskbar.
    SetCurrentProcessExplicitAppUserModelID(L"dev.codevisor.Codevisor");
    cef_settings_t settings = {.size = sizeof settings, .log_severity = LOGSEVERITY_WARNING};
    char log[sizeof profile + 16];
    snprintf(log, sizeof log, "%s\\chromium.log", profile);
    settings.root_cache_path = string_of(cache, strlen(cache));
    settings.log_file = string_of(log, strlen(log));
    const bool is_started = cef_initialize(args, &settings, &app, sandbox);
    cef_string_clear(&settings.root_cache_path);
    cef_string_clear(&settings.log_file);
    if (!is_started) return 1;
    serve_file_scheme();
    SetWindowsHookExW(WH_GETMESSAGE, watch_input, NULL, GetCurrentThreadId());
    const HANDLE ear = CreateThread(NULL, 0, hear, NULL, 0, NULL);
    if (ear) CloseHandle(ear);
    cef_run_message_loop();
    drop_routes();
    cef_shutdown();
    CloseHandle(in_use);
    // The other processes of Chromium take a moment to let go. It holds a file with its statistics itself until the very
    // end. The next start deletes that one.
    for (int i = 0; i < MOST_TRIES && !stays && GetFileAttributesW(folder_of_ours) != INVALID_FILE_ATTRIBUTES; i++) {
        if (i) Sleep(RETRY_MS);
        delete_folder(folder_of_ours);
    }
    return 0;
}

CEF_BOOTSTRAP_EXPORT int RunWinMain(HINSTANCE instance, LPWSTR line, int show, void *sandbox, cef_version_info_t *version) {
    (void)line;
    (void)show;
    (void)version;
    const char *hash = cef_api_hash(CEF_API_VERSION, 0);
    if (!hash || strcmp(hash, CEF_API_HASH_PLATFORM)) return 1;
    const cef_main_args_t args = {instance};
    const int code = cef_execute_process(&args, &app, sandbox);
    return code >= 0 ? code : run(&args, sandbox);
}
