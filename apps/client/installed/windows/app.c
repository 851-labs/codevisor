#include "place.h"

#include <shellapi.h>

enum { ANSWER_MS = 1000 };

static UINT g_errors;

static bool own_version(WCHAR folder[static PATH_ROOM]) {
    const DWORD length = GetModuleFileNameW(nullptr, folder, PATH_ROOM);
    return length && length < PATH_ROOM && leave(folder, 2);
}

int64_t installed_build(void) {
    WCHAR folder[PATH_ROOM];
    return own_version(folder) ? build_in(folder) : 0;
}

size_t installed_info(const uint8_t *name, size_t length, uint8_t *out, size_t room) {
    WCHAR folder[PATH_ROOM], path[PATH_ROOM];
    char text[MANIFEST_ROOM], quoted[64];
    if (length > sizeof quoted - 3 || !own_version(folder) || !join(path, folder, L"\\BUILD.json") || !read_text(path, text)) return 0;
    snprintf(quoted, sizeof quoted, "\"%.*s\"", (int)length, (const char *)name);
    const char *at = strstr(text, quoted);
    if (!at) return 0;
    at += strlen(quoted);
    at += strspn(at, " \t\r\n:");
    if (*at++ != '"') return 0;
    const size_t size = strcspn(at, "\"\\");
    if (at[size] != '"' || size > room) return 0;
    memcpy(out, at, size);
    return size;
}

int64_t installed_is_own(int64_t process) {
    WCHAR folder[PATH_ROOM], program[PATH_ROOM];
    return process > 0 && process <= UINT32_MAX && own_version(folder) && program_of((DWORD)process, program) && is_within(program, folder);
}

static BOOL CALLBACK look_at_window(HWND window, LPARAM shows) {
    DWORD process;
    GetWindowThreadProcessId(window, &process);
    const NOTIFYICONIDENTIFIER icon = {.cbSize = sizeof icon, .hWnd = window, .uID = 1};
    RECT place;
    if (process != GetCurrentProcessId() || (!IsWindowVisible(window) && FAILED(Shell_NotifyIconGetRect(&icon, &place)))) return TRUE;
    DWORD_PTR answer;
    *(bool *)shows = SendMessageTimeoutW(window, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, ANSWER_MS, &answer) != 0;
    return !*(bool *)shows;
}

int64_t installed_lacks_mark(const uint8_t *path, size_t length) { (void)path; (void)length; return 0; }
int64_t installed_server_work(void) { return 0; }

int64_t installed_has_window(void) {
    bool shows = false;
    EnumWindows(look_at_window, (LPARAM)&shows);
    return shows;
}

void installed_crash_quietly(const uint8_t *path, size_t length) {
    (void)path;
    (void)length;
    g_errors = SetErrorMode(SEM_NOGPFAULTERRORBOX | SEM_FAILCRITICALERRORS);
}
void installed_crash_as_usual(void) { SetErrorMode(g_errors); }

int64_t installed_claim(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_can_replace(const uint8_t *path, size_t length) { (void)path; (void)length; return 1; }
int64_t installed_run_as_admin(const uint8_t *command, size_t length, const uint8_t *words, size_t count, uint8_t *out, size_t room) {
    (void)command; (void)length; (void)words; (void)count; (void)out; (void)room;
    return 2;
}
int64_t installed_runs_in(const uint8_t *unit, size_t length) { (void)unit; (void)length; return 0; }
void installed_quit_without_asking(void) {}
