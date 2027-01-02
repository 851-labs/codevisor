#include "text.h"

#ifdef _WIN32
#include <windows.h>
#include <tlhelp32.h>

static int64_t own_process(void) { return (int64_t)GetCurrentProcessId(); }

int32_t codevisor_is_running(int64_t process) {
    HANDLE handle = OpenProcess(SYNCHRONIZE, FALSE, (DWORD)process);
    if (!handle) return GetLastError() == ERROR_ACCESS_DENIED;
    DWORD state = WaitForSingleObject(handle, 0);
    CloseHandle(handle);
    return state == WAIT_TIMEOUT;
}

int32_t codevisor_end_process(int64_t process, int32_t at_once) {
    (void)at_once;
    HANDLE handle = OpenProcess(PROCESS_TERMINATE, FALSE, (DWORD)process);
    if (!handle) return -1;
    BOOL ended = TerminateProcess(handle, 1);
    CloseHandle(handle);
    return ended ? 0 : -1;
}

static int program_of(int64_t process, char *path, size_t room) {
    wchar_t wide[TEXT_ROOM];
    DWORD length = TEXT_ROOM;
    HANDLE handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, (DWORD)process);
    if (!handle) return -1;
    BOOL found = QueryFullProcessImageNameW(handle, 0, wide, &length);
    CloseHandle(handle);
    if (!found) return -1;
    return WideCharToMultiByte(CP_UTF8, 0, wide, -1, path, (int)room, NULL, NULL) > 0 ? 0 : -1;
}

static int same_start(const char *path, const char *folder, size_t length) {
    return _strnicmp(path, folder, length) == 0 && (path[length] == '\\' || path[length] == '/');
}

static int64_t next_process(int64_t after, const char *folder, size_t length) {
    int64_t next = 0;
    PROCESSENTRY32W entry = {.dwSize = sizeof entry};
    HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (all == INVALID_HANDLE_VALUE) return 0;
    for (BOOL more = Process32FirstW(all, &entry); more; more = Process32NextW(all, &entry)) {
        char path[TEXT_ROOM];
        int64_t process = entry.th32ProcessID;
        if (process <= after || process == own_process() || (next && process > next)) continue;
        if (program_of(process, path, sizeof path) == 0 && same_start(path, folder, length)) next = process;
    }
    CloseHandle(all);
    return next;
}

enum { LONGEST_WAIT_FOR_WINDOW_MS = 8000, LOOK_EVERY_MS = 50 };
struct search {
    const char *folder;
    size_t length;
    HWND window;
};

static BOOL CALLBACK is_window_of(HWND window, LPARAM given) {
    struct search *search = (struct search *)given;
    char path[TEXT_ROOM];
    DWORD process = 0;
    GetWindowThreadProcessId(window, &process);
    if (!IsWindowVisible(window) || GetWindow(window, GW_OWNER)) return TRUE;
    if (program_of(process, path, sizeof path) || !same_start(path, search->folder, search->length)) return TRUE;
    search->window = window;
    return FALSE;
}

static int did_somebody_do_something_since(DWORD start) {
    LASTINPUTINFO last = {.cbSize = sizeof last};
    return !GetLastInputInfo(&last) || (LONG)(last.dwTime - start) > 0;
}

void codevisor_bring_forward(const uint8_t *folder, size_t length) {
    char text[TEXT_ROOM];
    if (text_from(folder, length, text)) return;
    struct search search = {text, length, NULL};
    const DWORD start = GetTickCount();
    while (GetTickCount() - start < LONGEST_WAIT_FOR_WINDOW_MS) {
        EnumWindows(is_window_of, (LPARAM)&search);
        if (search.window) break;
        Sleep(LOOK_EVERY_MS);
    }
    if (!search.window || did_somebody_do_something_since(start)) return;
    INPUT right_to_choose_the_front = {.type = INPUT_MOUSE};
    SendInput(1, &right_to_choose_the_front, sizeof right_to_choose_the_front);
    SetForegroundWindow(search.window);
}
#else
#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <unistd.h>

static int64_t own_process(void) { return getpid(); }
void codevisor_bring_forward(const uint8_t *folder, size_t length) { (void)folder; (void)length; }

int32_t codevisor_end_process(int64_t process, int32_t at_once) {
    return kill((pid_t)process, at_once ? SIGKILL : SIGTERM);
}

static int same_start(const char *path, const char *folder, size_t length) {
    return strncmp(path, folder, length) == 0 && path[length] == '/';
}

#ifdef __APPLE__
#include <libproc.h>
#include <sys/proc.h>

static int is_leftover(int64_t process) {
    struct proc_bsdinfo info;
    int size = proc_pidinfo((int)process, PROC_PIDTBSDINFO, 0, &info, sizeof info);
    return size != sizeof info ? errno == ESRCH : info.pbi_status == SZOMB;
}

static int program_of(int64_t process, char *path, size_t room) {
    return proc_pidpath((int)process, path, (uint32_t)room) > 0 ? 0 : -1;
}

static int64_t next_process(int64_t after, const char *folder, size_t length) {
    int64_t next = 0;
    int room = proc_listallpids(NULL, 0) + 256;
    pid_t *all = calloc((size_t)room, sizeof *all);
    if (!all) return 0;
    int count = proc_listallpids(all, room * (int)sizeof *all);
    for (int i = 0; i < count; i++) {
        char path[PROC_PIDPATHINFO_MAXSIZE];
        if (all[i] <= after || all[i] == own_process() || (next && all[i] > next)) continue;
        if (program_of(all[i], path, sizeof path) == 0 && same_start(path, folder, length)) next = all[i];
    }
    free(all);
    return next;
}
#else
#include <dirent.h>
#include <stdio.h>

static int is_leftover(int64_t process) {
    char path[64], line[512];
    snprintf(path, sizeof path, "/proc/%lld/stat", (long long)process);
    FILE *file = fopen(path, "r");
    if (!file) return errno == ENOENT;
    size_t size = fread(line, 1, sizeof line - 1, file);
    fclose(file);
    line[size] = 0;
    const char *name_end = strrchr(line, ')');
    return name_end && name_end[1] == ' ' && (name_end[2] == 'Z' || name_end[2] == 'X');
}

static int program_of(int64_t process, char *path, size_t room) {
    char link[64];
    snprintf(link, sizeof link, "/proc/%lld/exe", (long long)process);
    ssize_t size = readlink(link, path, room - 1);
    if (size < 0) return -1;
    path[size] = 0;
    return 0;
}

static int64_t next_process(int64_t after, const char *folder, size_t length) {
    int64_t next = 0;
    DIR *all = opendir("/proc");
    if (!all) return 0;
    for (struct dirent *entry; (entry = readdir(all));) {
        char path[TEXT_ROOM];
        int64_t process = strtoll(entry->d_name, NULL, 10);
        if (process <= after || process == own_process() || (next && process > next)) continue;
        if (program_of(process, path, sizeof path) == 0 && same_start(path, folder, length)) next = process;
    }
    closedir(all);
    return next;
}
#endif

int32_t codevisor_is_running(int64_t process) {
    if (process <= 0) return 0;
    if (kill((pid_t)process, 0) != 0 && errno != EPERM) return 0;
    return !is_leftover(process);
}
#endif

int64_t codevisor_next_process_in(const uint8_t *folder, size_t length, int64_t after) {
    char path[TEXT_ROOM];
    if (text_from(folder, length, path)) return 0;
    return next_process(after, path, length);
}

#ifdef _WIN32
int32_t codevisor_can_replace(const uint8_t *folder, size_t length) { (void)folder; (void)length; return 1; }
#else
int32_t codevisor_can_replace(const uint8_t *folder, size_t length) {
    char path[TEXT_ROOM], parent[TEXT_ROOM];
    if (text_from(folder, length, path) != 0) return 0;
    memcpy(parent, path, length + 1);
    char *end = strrchr(parent, '/');
    if (!end || end == parent) return 0;
    *end = 0;
    if (access(parent, W_OK) == 0 && (access(path, W_OK) == 0 || errno == ENOENT)) return 1;
    return errno == EROFS ? -1 : 0;
}
#endif

#ifndef __APPLE__
int64_t codevisor_show_page(
    const uint8_t *frame, size_t frame_length, const uint8_t *app, size_t app_length, int64_t old,
    const uint8_t *icon, size_t icon_length, const uint8_t *look, size_t look_length
) {
    (void)frame; (void)frame_length; (void)app; (void)app_length; (void)old;
    (void)icon; (void)icon_length; (void)look; (void)look_length;
    return -1;
}
#endif
