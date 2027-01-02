#pragma once

#define WIN32_LEAN_AND_MEAN
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <windows.h>

enum { PATH_ROOM = 2048, MANIFEST_ROOM = 4096, NAME_ROOM = 256 };

#define IDENTITY L"dev.codevisor.Codevisor"
#define VERSIONS L"\\versions\\windows-"
#define APP L"\\bin\\Codevisor.exe"

static inline bool join(WCHAR out[static PATH_ROOM], const WCHAR *folder, const WCHAR *name) {
    return swprintf(out, PATH_ROOM, L"%ls%ls", folder, name) > 0;
}

static inline bool leave(WCHAR *path, int levels) {
    for (; levels; levels--) {
        WCHAR *end = wcsrchr(path, L'\\');
        if (!end) return false;
        *end = 0;
    }
    return true;
}

static inline bool is_within(const WCHAR *path, const WCHAR *folder) {
    const size_t length = wcslen(folder);
    return _wcsnicmp(path, folder, length) == 0 && path[length] == L'\\';
}

static inline bool program_of(DWORD process, WCHAR path[static PATH_ROOM]) {
    const HANDLE handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process);
    if (!handle) return false;
    DWORD length = PATH_ROOM;
    const bool is_known = QueryFullProcessImageNameW(handle, 0, path, &length);
    CloseHandle(handle);
    return is_known;
}

static inline bool read_text(const WCHAR *path, char text[static MANIFEST_ROOM]) {
    FILE *file;
    if (_wfopen_s(&file, path, L"rbN")) return false;
    text[fread(text, 1, MANIFEST_ROOM - 1, file)] = 0;
    fclose(file);
    return true;
}

static inline long long number_in(const WCHAR *path, const char *name) {
    char text[MANIFEST_ROOM];
    if (!read_text(path, text)) return 0;
    const char *at = name ? strstr(text, name) : text;
    if (!at) return 0;
    at += name ? strlen(name) : 0;
    at += strspn(at, " \t\r\n\":");
    char *end;
    const long long number = strtoll(at, &end, 10);
    return end > at && number > 0 ? number : 0;
}

static inline long long build_in(const WCHAR *folder) {
    WCHAR path[PATH_ROOM];
    return join(path, folder, L"\\BUILD.json") ? number_in(path, "\"buildNumber\"") : 0;
}
